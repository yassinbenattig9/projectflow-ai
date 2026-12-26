import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useId, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Arrow, Plus, Sparkle } from "../../components/icons";
import { Avatar, Button, DataState, Empty, ErrorNote, Page, PageHeader, Skeleton, Spinner, useConfirm, useToast } from "../../components/ui";
import { allRows, useLive, usePeople } from "../../lib/data";
import { t, usePrefs } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import type { Project } from "../../lib/types";
import { useOverview, type WorkProjectStatus } from "../../features/work/data";
import { todayIso } from "../../features/work/lib";
import { ProjectsNav } from "../../features/work/ProjectsNav";
import { usePhone } from "../../features/work/states";
import { builtIns, rolesOf, type TemplateBody } from "../../features/work/templates";
import { Bar, HealthPill, shortDate } from "../../features/work/ui";
import { hasModule } from "../../features/modules";

export const PROJECT_STATUS: Record<WorkProjectStatus, { label: string; tone: string }> = {
  draft: { get label() { return t("Draft"); }, tone: "var(--color-dot-todo)" },
  in_review: { get label() { return t("In review"); }, tone: "var(--color-dot-queued)" },
  changes_requested: { get label() { return t("Changes requested"); }, tone: "var(--color-dot-waiting)" },
  approved: { get label() { return t("Approved"); }, tone: "var(--color-dot-active)" },
  rejected: { get label() { return t("Rejected"); }, tone: "var(--color-dot-blocked)" },
  in_progress: { get label() { return t("In progress"); }, tone: "var(--color-dot-active)" },
  done: { get label() { return t("Done"); }, tone: "var(--color-dot-done)" },
  on_hold: { get label() { return t("On hold"); }, tone: "var(--color-dot-todo)" },
  cancelled: { get label() { return t("Cancelled"); }, tone: "var(--color-dot-todo)" },
};

export function ProjectStatusPill({ status }: { status: WorkProjectStatus }) {
  const s = PROJECT_STATUS[status] ?? PROJECT_STATUS.draft;
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-fg/[.06] px-2.5 py-0.5 text-[12px] font-medium"><span className="size-1.5 rounded-full" style={{ background: s.tone }} />{s.label}</span>;
}

type Row = Omit<Project, "status"> & { status: WorkProjectStatus; target_date: string | null };

export default function Projects() {
  const me = useMe();
  const { data: people } = usePeople(me.orgId);
  const { data: overview } = useOverview(me.orgId);
  const phone = usePhone();
  const [q, setQ] = useState("");
  useLive("projects", [["projects", me.orgId]], `org_id=eq.${me.orgId}`);
  // task counts come from project_overview (RLS applies, one row per project), not from embedding every task
  const query = useQuery({
    queryKey: ["projects", me.orgId],
    queryFn: () => allRows<Row>((a, b) => supabase.from("projects").select("*").eq("org_id", me.orgId).order("created_at", { ascending: false }).order("id").range(a, b)),
  });
  const progress = (p: Row) => {
    const o = overview?.get(p.id), total = o?.total_tasks ?? 0, done = o?.done_tasks ?? 0;
    return total ? <span className="flex items-center gap-2"><Bar ratio={done / total} className="w-20" label={t("Progress of {title}", { title: p.title })} /><span className="whitespace-nowrap text-small tabular text-mute">{t("{done}/{n} tasks", { done, n: total })}</span></span>
      : <span className="text-small text-mute">{t("No tasks")}</span>;
  };
  const owner = (p: Row) => { const o = people?.get(p.owner_id); return <span className="flex min-w-0 items-center gap-2"><Avatar name={o?.full_name} color={o?.avatar_color} size={20} /><span className="truncate">{o?.full_name ?? "—"}</span></span>; };
  const due = (p: Row) => {
    const late = !!p.target_date && p.target_date < todayIso() && ["approved", "in_progress", "on_hold"].includes(p.status);
    return p.target_date ? <span className={clsx("whitespace-nowrap", late ? "font-semibold text-rose-ink" : "text-mute")}>{shortDate(p.target_date, true)}{late && <span className="sr-only"> ({t("Overdue")})</span>}</span> : <span className="text-dim">—</span>;
  };

  return (
    <Page wide>
      <PageHeader title={t("Projects")} tabs={<ProjectsNav />} actions={<Link to="/app/projects/new" className="btn btn-solid"><Plus size={14} /> {t("New project")}</Link>} />
      <DataState query={query} skeleton={<Skeleton rows={6} className="h-12" />}
        empty={<Empty title={t("No projects yet")} action={<Link to="/app/projects/new" className="btn btn-solid">{t("Start one")}</Link>}>{t("Start empty or from a template: it takes a minute.")}</Empty>}>
        {(all) => {
          const rows = all.filter((p) => p.title.toLowerCase().includes(q.trim().toLowerCase()));
          return (
            <>
              {all.length > 8 && <input type="search" className="field mb-3 max-w-xs" aria-label={t("Find a project")} placeholder={t("Find a project")} value={q} onChange={(e) => setQ(e.target.value)} />}
              {!rows.length ? <p role="status" className="card px-6 py-12 text-center text-mute">{t("No project with this name.")}</p>
                : phone ? (
                  <ul className="space-y-2">{rows.map((p) => (
                    <li key={p.id}><Link to={`/app/projects/${p.id}`} className="card block p-3">
                      <span className="block break-words text-[14px] font-medium">{p.title}</span>
                      <span className="mt-1.5 flex flex-wrap items-center gap-2 text-small"><ProjectStatusPill status={p.status} />{overview?.get(p.id)?.health && <HealthPill health={overview.get(p.id)!.health} />}{due(p)}</span>
                      <span className="mt-2 flex items-center justify-between gap-3 text-small">{progress(p)}{owner(p)}</span>
                    </Link></li>))}</ul>
                ) : (
                  <div className="card overflow-x-auto"><table className="w-full text-body">
                    <thead className="border-b border-line text-left text-small text-mute"><tr>{[t("Project"), t("Status"), t("Health"), t("Progress"), t("Target date"), t("Owner")].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
                    <tbody>{rows.map((p) => (
                      <tr key={p.id} className="border-b border-line last:border-0 hover:bg-fg/[.02]">
                        <th scope="row" className="max-w-md px-3 py-2 text-left font-medium"><Link to={`/app/projects/${p.id}`} className="break-words hover:underline">{p.title}</Link></th>
                        <td className="px-3 py-2"><ProjectStatusPill status={p.status} /></td><td className="px-3 py-2"><HealthPill health={overview?.get(p.id)?.health} /></td>
                        <td className="px-3 py-2">{progress(p)}</td><td className="px-3 py-2">{due(p)}</td><td className="max-w-48 px-3 py-2">{owner(p)}</td>
                      </tr>))}</tbody></table></div>
                )}
            </>
          );
        }}
      </DataState>
    </Page>
  );
}

/** A name is enough. A template brings its tasks, dates and roles; the AI route starts from a written brief instead. */
export function ProjectNew() {
  const [sp] = useSearchParams();
  return sp.get("from") === "brief" ? <ProjectBrief /> : <ProjectQuick />;
}

interface OwnTemplate { id: string; name: string; description: string; body: TemplateBody; created_by: string | null }

function ProjectQuick() {
  const me = useMe();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const lang = usePrefs().lang;
  const id = useId();
  const { data: people } = usePeople(me.orgId);
  const [title, setTitle] = useState("");
  const [start, setStart] = useState(todayIso());
  const [picked, setPicked] = useState("");
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [confirm, dialog] = useConfirm();
  const own = useQuery({
    queryKey: ["project-templates", me.orgId], enabled: me.isStaff,
    queryFn: async () => {
      const { data, error } = await supabase.from("project_templates").select("id, name, description, body, created_by").eq("org_id", me.orgId).order("name");
      if (error) throw error;
      return data as OwnTemplate[];
    },
  });
  const ready = builtIns(lang), mine = own.data?.find((x) => x.id === picked), builtIn = ready.find((x) => x.id === picked);
  const body = mine?.body ?? builtIn?.body;
  const wanted = body ? rolesOf(body) : [];
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("project_create", {
        p_org: me.orgId, p_title: title.trim(), p_start: start || null, p_template: mine?.id ?? null, p_body: builtIn?.body ?? null,
        p_roles: Object.fromEntries(wanted.filter((r) => roles[r]).map((r) => [r, roles[r]])),
      });
      if (error) throw new Error(errorText(error));
      return data as string;
    },
    onSuccess: (pid) => {
      for (const k of ["projects", "projects-lite", "tasks", "overview", "milestones", "deps", "labels"]) void qc.invalidateQueries({ queryKey: [k] });
      nav(me.isLead ? `/app/projects/${pid}?tab=tasks` : `/app/projects/${pid}`);
    },
  });
  const remove = useMutation({
    mutationFn: async (tid: string) => { const { error } = await supabase.from("project_templates").delete().eq("id", tid); if (error) throw new Error(errorText(error)); },
    onSuccess: () => { setPicked(""); toast(t("Template deleted")); }, onError: (e) => toast(e.message, "bad"),
    onSettled: () => qc.invalidateQueries({ queryKey: ["project-templates", me.orgId] }),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (title.trim().length >= 3) create.mutate(); };
  const staff = [...(people?.values() ?? [])].sort((a, b) => a.full_name.localeCompare(b.full_name));
  const choice = (key: string, name: string, about: string) => (
    <label key={key || "empty"} className={clsx("card flex cursor-pointer gap-2.5 p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus", picked === key && "!border-fg")}>
      <input type="radio" name={`${id}-t`} className="mt-0.5 accent-[var(--color-ink)]" checked={picked === key} onChange={() => { setPicked(key); setRoles({}); }} />
      <span className="min-w-0"><span className="block break-words font-medium">{name}</span><span className="block text-small text-mute">{about}</span></span>
    </label>
  );
  const count = (b: TemplateBody) => t("{n} tasks", { n: b.tasks.length });
  return (
    <Page>
      <PageHeader title={t("New project")} />
      <form onSubmit={submit} className="max-w-3xl space-y-6 text-body">
        <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
          <div><label htmlFor={`${id}-n`} className="label">{t("Project name")}</label><input id={`${id}-n`} className="field" autoFocus required minLength={3} maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("Supplier self-service portal")} /></div>
          <div><label htmlFor={`${id}-s`} className="label">{t("Start date")}</label><input id={`${id}-s`} type="date" className="field" value={start} onChange={(e) => setStart(e.target.value)} /></div>
        </div>
        <fieldset><legend className="label">{t("Start from")}</legend>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {choice("", t("Empty project"), t("Add your own tasks"))}
            {own.data?.map((x) => choice(x.id, x.name, x.description || count(x.body)))}
            {ready.map((x) => choice(x.id, x.name, `${x.about} · ${count(x.body)}`))}
          </div>
          {own.isError && <p role="alert" className="mt-2 text-bad">{t("Your workspace's own templates couldn't be loaded.")}</p>}
          {mine && (mine.created_by === me.id || me.isLead) && <button type="button" className="btn btn-quiet btn-sm mt-2 text-bad" onClick={async () => { if (await confirm({ title: t("Delete the template “{name}”?", { name: mine.name }), body: t("Projects started from it are not touched."), action: t("Delete template"), danger: true })) remove.mutate(mine.id); }}>{t("Delete the template “{name}”", { name: mine.name })}</button>}
        </fieldset>
        {wanted.length > 0 && (
          <fieldset><legend className="label">{t("Who does what (you can leave this for later)")}</legend>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {wanted.map((r, i) => (
                <div key={r}><label htmlFor={`${id}-r${i}`} className="mb-1 block text-mute">{r}</label>
                  <select id={`${id}-r${i}`} className="field" value={roles[r] ?? ""} onChange={(e) => setRoles((x) => ({ ...x, [r]: e.target.value }))}>
                    <option value="">{t("Nobody yet")}</option>
                    {staff.map((p) => <option key={p.id} value={p.id}>{p.id === me.id ? t("{name} (you)", { name: p.full_name }) : p.full_name}</option>)}
                  </select></div>
              ))}
            </div>
          </fieldset>
        )}
        <ErrorNote error={create.error} />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" loading={create.isPending} disabled={title.trim().length < 3}>{t("Create project")}</Button>
          {!me.isLead && <span className="text-mute">{t("A manager approves it before work starts.")}</span>}
          {hasModule(me, "ai") && <Link to="/app/projects/new?from=brief" className="ml-auto flex items-center gap-1.5 text-mute hover:text-fg hover:underline"><Sparkle size={14} /> {t("Or describe it and let the AI draft the plan")}</Link>}
        </div>
      </form>
      {dialog}
    </Page>
  );
}

function ProjectBrief() {
  const me = useMe();
  const nav = useNavigate();
  const [title, setTitle] = useState("");
  const [domain, setDomain] = useState("");
  const [description, setDescription] = useState("");
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.from("projects").insert({ org_id: me.orgId, owner_id: me.id, title: title.trim(), domain: domain.trim() || null, description: description.trim() }).select("id").single();
      if (error) throw new Error(errorText(error));
      return data.id as string;
    },
    onSuccess: (id) => nav(`/app/projects/${id}`),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };
  return (
    <Page>
      <PageHeader eyebrow={t("New project · step 1 of 3")} title={t("What do you")} accent={t("want to build?")}>{t("Plain language is perfect. Next, the AI asks a few questions and drafts the plan.")}</PageHeader>
      <form onSubmit={submit} className="card max-w-3xl space-y-5 p-6 md:p-8">
        <div className="grid gap-5 md:grid-cols-[2fr_1fr]">
          <div><label htmlFor="pt" className="label">{t("Project name")}</label><input id="pt" className="field" required minLength={3} maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("Supplier self-service portal")} /></div>
          <div><label htmlFor="pd" className="label">{t("Business area")}</label><input id="pd" className="field" value={domain} maxLength={80} onChange={(e) => setDomain(e.target.value)} placeholder={t("Finance")} /></div>
        </div>
        <div>
          <label htmlFor="pdesc" className="label">{t("The brief")}</label>
          <textarea id="pdesc" className="field min-h-[220px] resize-y leading-relaxed" required minLength={30} maxLength={20000} value={description} onChange={(e) => setDescription(e.target.value)}
            placeholder={t("Who is it for, what problem does it solve, what must it connect to, any deadline or constraint…")} />
          <p className="mt-1.5 text-[11.5px] text-dim">{description.trim().length < 30 ? t("{n} more characters to go", { n: 30 - description.trim().length }) : t("Great, that's enough to start.")}</p>
        </div>
        <ErrorNote error={create.error} />
        <div className="flex justify-end"><button className="btn btn-solid h-11 px-5" disabled={create.isPending || title.trim().length < 3 || description.trim().length < 30}>{create.isPending ? <Spinner /> : <>{t("Continue")} <Arrow size={15} /></>}</button></div>
      </form>
    </Page>
  );
}
