/** Running projects: overview (progress, health, lifecycle, dates, members) and milestones. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useId, useState, type FormEvent } from "react";
import { Plus, X } from "../../components/icons";
import { Avatar, ErrorNote, Spinner, useConfirm, useToast } from "../../components/ui";
import { FeaturePanels } from "../Panels";
import { useLive, usePeople } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { HEALTH, useLoggedMinutes, useMilestones, type Health, type Milestone, type Overview, type ProjectLite, type WorkProjectStatus } from "./data";
import { Diamond, Pencil, Trash, Users } from "./icons";
import { todayIso } from "./lib";
import { Bar, HealthPill, shortDate } from "./ui";

export interface ProjectMember { user_id: string; role: "owner" | "member" }

export function useProjectMembers(projectId: string) {
  const key = ["project-members", projectId];
  useLive("project_members", [key], `project_id=eq.${projectId}`);
  return useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data, error } = await supabase.from("project_members").select("user_id, role").eq("project_id", projectId).order("added_at");
      if (error) throw error;
      return data as ProjectMember[];
    },
  });
}

/** Owner, project co-owners and managers steer a project (mirrors public.can_manage_project). */
export function useCanManage(project: { id: string; owner_id: string }) {
  const me = useMe();
  const { data: members = [] } = useProjectMembers(project.id);
  return me.isLead || project.owner_id === me.id || members.some((m) => m.user_id === me.id && m.role === "owner");
}

const NEXT: Partial<Record<WorkProjectStatus, { to: WorkProjectStatus; label: () => string; quiet?: boolean }[]>> = {
  approved: [{ to: "in_progress", label: () => t("Start work") }, { to: "cancelled", label: () => t("Cancel project"), quiet: true }],
  in_progress: [{ to: "done", label: () => t("Mark as done") }, { to: "on_hold", label: () => t("Put on hold") }, { to: "cancelled", label: () => t("Cancel project"), quiet: true }],
  on_hold: [{ to: "in_progress", label: () => t("Resume") }, { to: "done", label: () => t("Mark as done") }, { to: "cancelled", label: () => t("Cancel project"), quiet: true }],
  done: [{ to: "in_progress", label: () => t("Reopen") }],
};

export function ProjectOverview({ project, overview, onOpenTab }: { project: ProjectLite & { description: string }; overview?: Overview; onOpenTab: (tab: string) => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const canManage = useCanManage(project);
  const { data: logged } = useLoggedMinutes(me.orgId);
  const today = todayIso();
  const refresh = () => { for (const k of [["project", project.id], ["projects-lite", me.orgId], ["overview", me.orgId], ["projects", me.orgId]]) qc.invalidateQueries({ queryKey: k }); };

  const status = useMutation({
    mutationFn: async (to: WorkProjectStatus) => {
      const { error } = await supabase.rpc("set_project_status", { p_project: project.id, p_status: to });
      if (error) throw new Error(errorText(error));
    },
    onSuccess: () => { toast(t("Project status updated")); refresh(); },
    onError: (e) => toast(e.message, "bad"),
  });

  const [confirm, dialog] = useConfirm();
  const o = overview;
  const ratio = o?.total_tasks ? o.done_tasks / o.total_tasks : 0;
  const stats = [
    { label: t("Progress"), value: `${Math.round(ratio * 100)}%`, sub: o ? t("{done}/{n} tasks", { done: o.done_tasks, n: o.total_tasks }) : "", bar: ratio },
    { label: t("Overdue tasks"), value: String(o?.overdue_tasks ?? "—"), sub: o?.overdue_tasks ? t("Open the list to triage") : t("Nothing late"), alert: !!o?.overdue_tasks, tab: "tasks" },
    { label: t("Milestones"), value: o ? `${o.milestones_done}/${o.milestones}` : "—", sub: o?.slipped_milestones ? t("{n} late", { n: o.slipped_milestones }) : o?.next_milestone ? t("Next: {name}", { name: o.next_milestone }) : t("None planned"), alert: !!o?.slipped_milestones, tab: "milestones" },
    { label: t("Hours logged"), value: `${Math.round((logged?.get(project.id) ?? 0) / 6) / 10} h`,
      sub: o ? (o.estimate_hours ? t("{p} h planned · {e} h in the plan", { p: Math.round(o.planned_hours), e: Math.round(o.estimate_hours) }) : t("{p} h planned in tasks", { p: Math.round(o.planned_hours) })) : "",
      alert: !!o?.planned_hours && (logged?.get(project.id) ?? 0) / 60 > o.planned_hours },
  ];
  const actions = canManage ? NEXT[project.status] ?? [] : [];

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-2 xl:grid-cols-4">
        {stats.map((s) => {
          const body = <><dt className="text-[12.5px] text-mute">{s.label}</dt><dd className={clsx("mt-1 text-[26px] font-medium tabular tracking-[-0.03em]", s.alert && "text-rose-ink")}>{s.value}</dd>
            {s.bar != null && <Bar ratio={s.bar} className="mt-2" label={t("Progress")} />}<dd className="mt-1 line-clamp-2 text-[12px] text-mute">{s.sub}</dd></>;
          return s.tab ? <div key={s.label}><button type="button" onClick={() => onOpenTab(s.tab!)} className="card block w-full px-4 py-3 text-left hover:border-line-strong">{body}</button></div>
            : <div key={s.label} className="card px-4 py-3">{body}</div>;
        })}
      </dl>

      <div className="grid gap-4 xl:grid-cols-2">
        <section className="card p-5" aria-labelledby="pw-health">
          <div className="mb-3 flex items-center gap-3">
            <h2 id="pw-health" className="text-[15px] font-medium">{t("Health")}</h2>
            <HealthPill health={o?.health} overridden={!!project.health_override} />
          </div>
          {project.health_override && o?.health_auto && o.health_auto !== project.health_override && (
            <p className="mb-2 text-[12.5px] text-mute">{t("Set manually. The numbers alone say: {h}.", { h: HEALTH[o.health_auto].label() })}</p>
          )}
          {project.health_note && <p className="mb-3 rounded-xl bg-fg/[.04] px-3 py-2 text-[13.5px]">{project.health_note}</p>}
          {canManage ? <PlanForm project={project} onSaved={refresh} /> : (
            <p className="text-[13px] text-mute">{project.start_date || project.target_date ? t("From {start} to {end}", { start: project.start_date ? shortDate(project.start_date, true) : "—", end: project.target_date ? shortDate(project.target_date, true) : "—" }) : t("No dates set yet.")}</p>
          )}
          {project.target_date && project.target_date < today && project.status !== "done" && project.status !== "cancelled" && <p className="mt-2 text-[12.5px] font-medium text-rose-ink">{t("The target date has passed.")}</p>}
        </section>

        <section className="card p-5" aria-labelledby="pw-members">
          <h2 id="pw-members" className="mb-3 flex items-center gap-2 text-[15px] font-medium"><Users size={15} /> {t("People")}</h2>
          <Members project={project} canManage={canManage} />
        </section>
        <FeaturePanels where="rail" entity="project" id={project.id} orgId={me.orgId} className="card p-5" />
      </div>

      {actions.length > 0 && (
        <section className="card flex flex-wrap items-center gap-2 p-5" aria-label={t("Project lifecycle")}>
          <p className="mr-auto text-[13.5px] text-mute">{project.status === "on_hold" ? t("This project is on hold.") : project.status === "done" ? t("This project is done.") : t("Move the project along when the team does.")}</p>
          {actions.map((a) => (
            <button key={a.to} className={clsx("btn btn-sm", a.quiet ? "btn-quiet" : a.to === "done" ? "btn-solid" : "btn-ghost")} disabled={status.isPending}
              onClick={async () => { if (a.to !== "cancelled" || await confirm({ title: t("Cancel “{title}”?", { title: project.title }), body: t("Its tasks stay on the board. Repeating ones stop."), action: t("Cancel project"), danger: true })) status.mutate(a.to); }}>
              {a.label()}
            </button>
          ))}
        </section>
      )}
      <FeaturePanels where="main" entity="project" id={project.id} orgId={me.orgId} />
      {dialog}
    </div>
  );
}

function PlanForm({ project, onSaved }: { project: ProjectLite; onSaved: () => void }) {
  const toast = useToast();
  const id = useId();
  const [start, setStart] = useState(project.start_date ?? "");
  const [target, setTarget] = useState(project.target_date ?? "");
  const [health, setHealth] = useState<Health | "">(project.health_override ?? "");
  const [note, setNote] = useState(project.health_note ?? "");
  const dirty = start !== (project.start_date ?? "") || target !== (project.target_date ?? "") || health !== (project.health_override ?? "") || note !== (project.health_note ?? "");
  const invalid = !!start && !!target && target < start;
  const save = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("update_project_plan", { p_project: project.id, p_start: start || null, p_target: target || null, p_health: health || null, p_health_note: note.trim() || null });
      if (error) throw new Error(errorText(error));
    },
    onSuccess: () => { toast(t("Plan updated")); onSaved(); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (!invalid) save.mutate(); };
  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <div><label htmlFor={`${id}-s`} className="label">{t("Start date")}</label><input id={`${id}-s`} type="date" className="field !py-2 text-[13.5px]" value={start} onChange={(e) => setStart(e.target.value)} /></div>
        <div>
          <label htmlFor={`${id}-t`} className="label">{t("Target date")}</label>
          <input id={`${id}-t`} type="date" className="field !py-2 text-[13.5px]" value={target} min={start || undefined} onChange={(e) => setTarget(e.target.value)} aria-invalid={invalid} aria-describedby={invalid ? `${id}-err` : undefined} />
        </div>
      </div>
      {invalid && <p id={`${id}-err`} className="text-[12.5px] text-bad">{t("The target date must be on or after the start date.")}</p>}
      <div>
        <label htmlFor={`${id}-h`} className="label">{t("Health")}</label>
        <select id={`${id}-h`} className="field !py-2 text-[13.5px]" value={health} onChange={(e) => setHealth(e.target.value as Health | "")}>
          <option value="">{t("Automatic (from overdue tasks and milestones)")}</option>
          {(["on_track", "at_risk", "off_track"] as Health[]).map((h) => <option key={h} value={h}>{HEALTH[h].label()}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor={`${id}-n`} className="label">{t("Status note")}</label>
        <textarea id={`${id}-n`} className="field min-h-[64px] text-[13.5px]" maxLength={500} placeholder={t("What's going on, in a sentence")} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <ErrorNote error={save.error} />
      <div className="flex justify-end"><button className="btn btn-solid btn-sm" disabled={!dirty || invalid || save.isPending}>{save.isPending ? <Spinner /> : t("Save plan")}</button></div>
    </form>
  );
}

function Members({ project, canManage }: { project: ProjectLite; canManage: boolean }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: people } = usePeople(me.orgId);
  const { data: members = [], isPending } = useProjectMembers(project.id);
  const key = ["project-members", project.id];
  const run = useMutation({
    mutationFn: async (op: { kind: "add"; user: string } | { kind: "role"; user: string; role: "owner" | "member" } | { kind: "remove"; user: string }) => {
      const q = supabase.from("project_members");
      const { error } = op.kind === "add" ? await q.insert({ project_id: project.id, org_id: me.orgId, user_id: op.user })
        : op.kind === "role" ? await q.update({ role: op.role }).eq("project_id", project.id).eq("user_id", op.user)
        : await q.delete().eq("project_id", project.id).eq("user_id", op.user);
      if (error) throw new Error(errorText(error));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
    onError: (e) => toast(e.message, "bad"),
  });
  const owner = people?.get(project.owner_id);
  const candidates = [...(people?.values() ?? [])].filter((p) => p.id !== project.owner_id && !members.some((m) => m.user_id === p.id)).sort((a, b) => a.full_name.localeCompare(b.full_name));
  const id = useId();
  return (
    <div>
      <ul className="divide-y divide-line">
        <li className="flex items-center gap-3 py-2"><Avatar name={owner?.full_name} color={owner?.avatar_color} size={26} /><span className="min-w-0 flex-1 truncate text-[13.5px]">{owner?.full_name ?? "—"}</span><span className="text-[12px] text-mute">{t("Owner")}</span></li>
        {isPending && <li className="py-2"><div className="skeleton h-6" /></li>}
        {members.map((m) => {
          const p = people?.get(m.user_id);
          return (
            <li key={m.user_id} className="flex items-center gap-3 py-2">
              <Avatar name={p?.full_name} color={p?.avatar_color} size={26} />
              <span className="min-w-0 flex-1 truncate text-[13.5px]">{p?.full_name ?? "—"}</span>
              {canManage ? (
                <>
                  <label className="sr-only" htmlFor={`${id}-${m.user_id}`}>{t("{name}: project role", { name: p?.full_name ?? "" })}</label>
                  <select id={`${id}-${m.user_id}`} className="rounded-lg border border-line bg-surface px-2 py-1 text-[12.5px]" value={m.role} onChange={(e) => run.mutate({ kind: "role", user: m.user_id, role: e.target.value as "owner" | "member" })}>
                    <option value="member">{t("Member")}</option>
                    <option value="owner">{t("Co-owner")}</option>
                  </select>
                  <button className="rounded-md p-1 text-mute hover:bg-fg/[.06] hover:text-fg" onClick={() => run.mutate({ kind: "remove", user: m.user_id })} aria-label={t("Remove {name} from the project", { name: p?.full_name ?? "" })}><X size={13} /></button>
                </>
              ) : <span className="text-[12px] text-mute">{m.role === "owner" ? t("Co-owner") : t("Member")}</span>}
            </li>
          );
        })}
      </ul>
      {canManage && candidates.length > 0 && (
        <div className="mt-2">
          <label htmlFor={`${id}-add`} className="sr-only">{t("Add a member")}</label>
          <select id={`${id}-add`} className="field !py-1.5 text-[13px]" value="" onChange={(e) => e.target.value && run.mutate({ kind: "add", user: e.target.value })}>
            <option value="">{t("+ Add a member…")}</option>
            {candidates.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
          </select>
        </div>
      )}
      {!members.length && !isPending && !canManage && <p className="mt-1 text-[12.5px] text-mute">{t("No other members yet.")}</p>}
    </div>
  );
}

export function MilestonesTab({ project }: { project: ProjectLite }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const canManage = useCanManage(project);
  const { data: all = [], isPending } = useMilestones(me.orgId);
  const list = all.filter((m) => m.project_id === project.id);
  const today = todayIso();
  const id = useId();
  const [name, setName] = useState("");
  const [date, setDate] = useState(project.target_date ?? "");
  const [editing, setEditing] = useState<string | null>(null);
  const done = () => { qc.invalidateQueries({ queryKey: ["milestones", me.orgId] }); qc.invalidateQueries({ queryKey: ["overview", me.orgId] }); };
  const run = useMutation({
    mutationFn: async (op: { kind: "add"; name: string; due_date: string } | { kind: "update"; id: string; values: Partial<Milestone> } | { kind: "delete"; id: string }) => {
      const q = supabase.from("milestones");
      const { error } = op.kind === "add" ? await q.insert({ org_id: me.orgId, project_id: project.id, name: op.name, due_date: op.due_date })
        : op.kind === "update" ? await q.update(op.values).eq("id", op.id)
        : await q.delete().eq("id", op.id);
      if (error) throw new Error(errorText(error));
    },
    onMutate: (op) => { if (op.kind === "update") qc.setQueryData<Milestone[]>(["milestones", me.orgId], (old) => old?.map((m) => (m.id === op.id ? { ...m, ...op.values } : m))); },
    onSettled: done,
    onError: (e) => toast(e.message, "bad"),
  });
  const [confirm, dialog] = useConfirm();
  const add = (e: FormEvent) => { e.preventDefault(); if (name.trim() && date) { run.mutate({ kind: "add", name: name.trim(), due_date: date }); setName(""); } };

  return (
    <section className="card p-5" aria-labelledby={`${id}-h`}>
      {dialog}
      <h2 id={`${id}-h`} className="mb-1 text-[15px] font-medium">{t("Milestones")}</h2>
      <p className="mb-4 text-[13px] text-mute">{t("Key dates the project commits to. A milestone past its date and not done puts the project at risk.")}</p>
      {isPending ? <div className="space-y-2"><div className="skeleton h-10" /><div className="skeleton h-10" /></div> : (
        <ol className="divide-y divide-line">
          {list.map((m) => {
            const late = !m.done && m.due_date < today;
            return (
              <li key={m.id} className="flex flex-wrap items-center gap-3 py-2.5">
                <input type="checkbox" className="size-4 accent-[var(--color-ink)]" checked={m.done} disabled={!canManage} aria-label={t("Done: {title}", { title: m.name })}
                  onChange={(e) => run.mutate({ kind: "update", id: m.id, values: { done: e.target.checked } })} />
                <Diamond size={13} className={clsx(m.done ? "text-ok" : late ? "text-rose-ink" : "text-mute")} />
                {editing === m.id ? (
                  <form className="flex flex-1 flex-wrap gap-2" onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    const n = String(f.get("name") ?? "").trim(), d = String(f.get("date") ?? "");
                    if (n && d) run.mutate({ kind: "update", id: m.id, values: { name: n, due_date: d } });
                    setEditing(null);
                  }}>
                    <input autoFocus name="name" className="field !py-1 min-w-40 flex-1 text-[13.5px]" defaultValue={m.name} maxLength={120} aria-label={t("Milestone name")} />
                    <input name="date" type="date" required className="field !py-1 w-40 text-[13.5px]" defaultValue={m.due_date} aria-label={t("Milestone date")} />
                    <button className="btn btn-solid btn-sm">{t("Save")}</button>
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => setEditing(null)}>{t("Cancel")}</button>
                  </form>
                ) : (
                  <>
                    <span className={clsx("min-w-0 flex-1 text-[14px]", m.done && "text-mute line-through")}>{m.name}</span>
                    <span className={clsx("text-[12.5px] tabular", late ? "font-semibold text-rose-ink" : "text-mute")}>{shortDate(m.due_date, true)}{late && ` · ${t("late")}`}</span>
                    {canManage && (
                      <span className="flex">
                        <button className="rounded-md p-1.5 text-mute hover:bg-fg/[.06] hover:text-fg" onClick={() => setEditing(m.id)} aria-label={t("Edit milestone {name}", { name: m.name })}><Pencil size={13} /></button>
                        <button className="rounded-md p-1.5 text-mute hover:bg-fg/[.06] hover:text-rose-ink" onClick={async () => { if (await confirm({ title: t("Delete the milestone “{name}”?", { name: m.name }), body: t("Its date disappears from the timeline. The tasks are not touched."), action: t("Delete milestone"), danger: true })) run.mutate({ kind: "delete", id: m.id }); }} aria-label={t("Delete milestone {name}", { name: m.name })}><Trash size={13} /></button>
                      </span>
                    )}
                  </>
                )}
              </li>
            );
          })}
          {!list.length && <li className="py-6 text-center text-[13px] text-mute">{canManage ? t("No milestones yet. Add the first key date below.") : t("No milestones yet.")}</li>}
        </ol>
      )}
      {canManage && (
        <form onSubmit={add} className="mt-4 flex flex-wrap items-end gap-2 border-t border-line pt-4">
          <div className="min-w-48 flex-1"><label htmlFor={`${id}-n`} className="label">{t("Milestone")}</label><input id={`${id}-n`} className="field !py-2 text-[13.5px]" placeholder={t("e.g. Pilot live")} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></div>
          <div className="w-44"><label htmlFor={`${id}-d`} className="label">{t("Date")}</label><input id={`${id}-d`} type="date" className="field !py-2 text-[13.5px]" value={date} onChange={(e) => setDate(e.target.value)} /></div>
          <button className="btn btn-ghost h-[42px]" disabled={!name.trim() || !date || run.isPending}><Plus size={14} /> {t("Add milestone")}</button>
        </form>
      )}
    </section>
  );
}
