/**
 * Task detail drawer, addressed by `?task=<id>` on any page that mounts <TaskDrawerHost />.
 * Everything a task carries: fields, Markdown description, assignees, labels, checklist, blockers, time, comments, history.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { Components } from "react-markdown";
import { Link, useSearchParams } from "react-router-dom";
import { Menu as Dots, Plus, X } from "../../components/icons";
import { Avatar, Dialog, Menu, QueryError, Segmented, Spinner, useConfirm, useToast } from "../../components/ui";
import { COLUMNS, PRIORITY, ago, useLive, usePeople, type Person } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import type { Priority, TaskStatus } from "../../lib/types";
import { useLeaveDays } from "../time/lib";
import { FeaturePanels } from "../Panels";
import { TimeTracker } from "../time/TimeTracker";
import { PRIORITIES, TASK_STATUSES, canAddTo, useOpenTask, useProjectsLite, useRefreshTasks, useSprints, useTask, useTaskActions, useTaskEdit, type TaskPatch, type WorkTask } from "./data";
import { Branch, ChevronDown, ChevronUp, Copy, LinkIcon, Trash, Warning } from "./icons";
import { LabelPicker } from "./Labels";
import { addDays, extractMentions, leaveNote, mentionQuery, progress, rankBetween, todayIso } from "./lib";
import { RepeatField, SubTasks, TaskPicker, useTaskLinks } from "./TaskParts";
import { Bar, DateInput, Markdown, TaskStatusTag, shortDate, useFocusTrap } from "./ui";
import { UndoBar } from "./undo";
import { hasModule } from "../modules";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function TaskDrawerHost() {
  const [sp, setSp] = useSearchParams();
  const id = sp.get("task");
  const close = () => setSp((p) => { const n = new URLSearchParams(p); n.delete("task"); return n; });
  return <>{id && UUID.test(id) && <TaskDrawer key={id} id={id} onClose={close} />}<UndoBar /></>;
}

interface ChecklistItem { id: string; title: string; done: boolean; rank: number }
interface Comment { id: string; author_id: string; body: string; mentions: string[] | null; created_at: string; edited_at: string | null; imported_by: string | null }
interface TaskEvent { id: string; seq: number; actor_id: string | null; kind: string; data: Record<string, unknown>; created_at: string }

/** A labelled row: the visible label names the control (htmlFor), or a group (labelId, for aria-labelledby). */
function Field({ label, htmlFor, labelId, children }: { label: string; htmlFor?: string; labelId?: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[112px_minmax(0,1fr)] items-center gap-3 py-1.5 text-[13.5px]">
      {htmlFor ? <label htmlFor={htmlFor} id={labelId} className="text-mute">{label}</label> : <span id={labelId} className="text-mute">{label}</span>}
      <div className="min-w-0">{children}</div>
    </div>
  );
}
const inline = "w-full rounded-lg border border-transparent bg-transparent px-2 py-1 text-[13.5px] hover:border-line focus:border-focus focus:outline-none focus:ring-2 focus:ring-focus disabled:hover:border-transparent";

function TaskDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const me = useMe();
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useFocusTrap(panel, onClose);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const r = requestAnimationFrame(() => setShown(true));
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { cancelAnimationFrame(r); document.body.style.overflow = prev; };
  }, []);

  const { data: task, isPending, isError, error, refetch } = useTask(me.orgId, id);

  return (
    <div className="fixed inset-0 z-[70] flex justify-end">
      <div className={clsx("absolute inset-0 bg-navy/30 transition-opacity duration-300 motion-reduce:transition-none", shown ? "opacity-100" : "opacity-0")} onClick={onClose} aria-hidden />
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className={clsx("relative flex h-full w-full flex-col border-l border-line bg-paper shadow-[0_0_80px_-20px_rgb(14_26_43/.45)] outline-none sm:w-[min(700px,94vw)]",
          "transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none", shown ? "translate-x-0" : "translate-x-full")}>
        {isPending ? (
          <div className="space-y-4 p-6" aria-busy="true"><span id={titleId} className="sr-only">{t("Loading")}</span><div className="skeleton h-6 w-1/3" /><div className="skeleton h-9 w-3/4" /><div className="skeleton h-48" /><div className="skeleton h-32" /></div>
        ) : isError && !task ? (
          <div className="p-6"><div className="flex justify-end"><button data-autofocus className="btn btn-quiet btn-sm !px-2" onClick={onClose} aria-label={t("Close task")}><X size={16} /></button></div>
            <h2 id={titleId} className="sr-only">{t("Task")}</h2><QueryError error={error} onRetry={() => refetch()} /></div>
        ) : !task ? (
          <div className="p-6">
            <div className="flex justify-end"><button data-autofocus className="btn btn-quiet btn-sm !px-2" onClick={onClose} aria-label={t("Close task")}><X size={16} /></button></div>
            <h2 id={titleId} className="mt-10 text-center font-medium">{t("This task doesn't exist or you can't see it.")}</h2>
            <p className="mt-1 text-center text-[13.5px] text-mute">{t("It may have been deleted.")}</p>
          </div>
        ) : <TaskBody task={task} titleId={titleId} onClose={onClose} />}
      </div>
    </div>
  );
}

type Extra = "start" | "estimate" | "labels" | "repeat" | "sprint" | "points" | "checklist" | "blockers";

function TaskBody({ task, titleId, onClose }: { task: WorkTask; titleId: string; onClose: () => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const openTask = useOpenTask();
  const { data: people } = usePeople(me.orgId);
  const { data: projects = [] } = useProjectsLite(me.orgId);
  const { data: allSprints = [] } = useSprints(me.orgId, !!task.project_id);
  const { data: links } = useTaskLinks(me.orgId, task);
  const edit = useTaskEdit(me.orgId);
  const act = useTaskActions(me.orgId);
  const refresh = useRefreshTasks(me.orgId);
  const [pickParent, setPickParent] = useState(false);
  const canEdit = me.isStaff || task.created_by === me.id;
  const canDelete = me.isLead || task.created_by === me.id;
  const project = projects.find((p) => p.id === task.project_id);
  const fail = (e: Error) => toast(e.message, "bad");
  const save = (p: TaskPatch, text: string) => void edit([task], p, text);

  const [title, setTitle] = useState(task.title);
  useEffect(() => setTitle(task.title), [task.title]);
  const saveTitle = () => { const v = title.trim(); if (v && v !== task.title) save({ title: v }, t("Title changed")); else setTitle(task.title); };

  const [dateError, setDateError] = useState<string | null>(null);
  const saveDate = (field: "start_date" | "due_date", v: string) => {
    const next = { start_date: task.start_date, due_date: task.due_date, [field]: v || null };
    if (next.start_date && next.due_date && next.start_date > next.due_date) { setDateError(t("The start date must be on or before the due date.")); return; }
    setDateError(null);
    save({ [field]: v || null }, field === "due_date" ? (v ? t("Due date updated") : t("Due date cleared")) : t("Start date updated"));
  };

  // ─── assignees and labels
  const assigned = task.task_assignees?.map((a) => a.user_id) ?? [];
  const nameOf = (u: string) => people?.get(u)?.full_name ?? "—";
  const label = useMutation({
    mutationFn: async ({ labelId, on }: { labelId: string; on: boolean }) => {
      const { error } = on
        ? await supabase.from("task_labels").insert({ task_id: task.id, label_id: labelId, org_id: me.orgId })
        : await supabase.from("task_labels").delete().eq("task_id", task.id).eq("label_id", labelId);
      if (error) throw new Error(errorText(error));
    },
    onSettled: () => { void refresh(); }, onError: fail,
  });

  // ─── dependencies
  const blockers = links?.blockers ?? [], blocking = links?.blocking ?? [];
  const unfinished = blockers.filter((b) => b.status !== "done");
  const dep = useMutation({
    mutationFn: async ({ other, on }: { other: string; on: boolean }) => {
      const { error } = on
        ? await supabase.from("task_dependencies").insert({ task_id: task.id, blocked_by: other, org_id: me.orgId })
        : await supabase.from("task_dependencies").delete().eq("task_id", task.id).eq("blocked_by", other);
      if (error) throw new Error(errorText(error));
    },
    onSettled: () => { void refresh(); void qc.invalidateQueries({ queryKey: ["deps", me.orgId] }); }, onError: fail,
  });

  const remove = () => {
    const n = links?.subs.length ?? 0;
    act.remove(task, n ? t("“{title}” and its sub-tasks deleted", { title: task.title }) : t("“{title}” deleted", { title: task.title }));
    onClose();
  };

  const copyLink = () => navigator.clipboard.writeText(window.location.href).then(() => toast(t("Link copied")), () => toast(t("Couldn't copy the link"), "bad"));
  const peopleList = useMemo(() => [...(people?.values() ?? [])].sort((a, b) => a.full_name.localeCompare(b.full_name)), [people]);
  const ids = { status: useId(), priority: useId(), start: useId(), due: useId(), estimate: useId(), assignee: useId(), project: useId(), labels: useId(), repeat: useId(), sprint: useId(), points: useId() };
  // approved leave from today to the due date (staff-readable; requesters simply get no warning)
  const today = todayIso();
  const { data: leave } = useLeaveDays(me.orgId, today, task.due_date && task.due_date > today ? task.due_date : addDays(today, 30));
  const leaveText = (user: string) => {
    const n = task.status === "done" ? null : leaveNote(leave, user, today, task.due_date);
    return !n ? null : n.kind === "due" ? t("On leave on the due date") : t("On leave until {date}", { date: shortDate(n.day, true) });
  };
  // the rest stays out of the way until it holds something or is asked for
  const [asked, setAsked] = useState<Extra[]>([]);
  const sprints = allSprints.filter((s) => s.project_id === task.project_id && (s.state !== "closed" || s.id === task.sprint_id));
  const { data: series = false } = useRepeats(me.orgId, task.id);
  const used: Record<Extra, boolean> = {
    start: !!task.start_date, estimate: task.estimate_hours != null, labels: !!task.task_labels?.length, repeat: series, sprint: !!task.sprint_id, points: task.estimate_points != null,
    checklist: !!task.task_checklist_items?.length, blockers: blockers.length > 0,
  };
  const has = (x: Extra) => used[x] || asked.includes(x);
  const extras: [Extra, string][] = [["start", t("Start date")], ["labels", t("Labels")], ["checklist", t("Checklist")], ["blockers", t("Blocked by")], ["repeat", t("Repeat")], ["estimate", t("Estimate")],
    ...(sprints.length ? [["sprint", t("Sprint")], ["points", t("Points")]] as [Extra, string][] : [])];
  const projectChoices = projects.filter((p) => p.id === task.project_id || canAddTo(p, me));

  return (
    <>
      <header className="flex items-center gap-2 border-b border-line px-5 py-3">
        <p className="min-w-0 flex-1 truncate text-[13px] text-mute">
          {links?.parent && <><button className="hover:text-fg hover:underline" onClick={() => openTask(links.parent!.id)}>{links.parent.title}</button> › </>}
          {project ? <Link to={`/app/projects/${project.id}`} className="hover:text-fg hover:underline">{project.title}</Link> : t("No project")}
          <span className="text-dim"> · {t("created {when}", { when: ago(task.created_at) })}</span>
        </p>
        <button className="btn btn-quiet btn-sm !px-2" onClick={copyLink} aria-label={t("Copy link to this task")} title={t("Copy link to this task")}><Copy size={15} /></button>
        {(canEdit || canDelete) && <Menu label={t("More actions")} align="end" className="btn btn-quiet btn-icon btn-sm" button={<Dots size={15} />}
          items={[
            ...(canEdit && task.parent_id ? [{ id: "promote", label: t("Make it a task of its own"), icon: <Branch size={14} /> }] : []),
            ...(canEdit ? [{ id: "demote", label: t("Make it a sub-task of…"), icon: <Branch size={14} /> }] : []),
            ...(canDelete ? [{ id: "delete", label: t("Delete task"), icon: <Trash size={14} />, danger: true }] : []),
          ]}
          onSelect={(x) => { if (x === "delete") remove(); else if (x === "demote") setPickParent(true); else void act.setParent(task, null, t("Now a task of its own")); }} />}
        <button data-autofocus className="btn btn-quiet btn-sm !px-2" onClick={onClose} aria-label={t("Close task")} title={t("Close (Esc)")}><X size={16} /></button>
      </header>

      <div className="flex-1 overflow-y-auto px-5 pb-10 pt-4 md:px-7">
        <h2 id={titleId} className="sr-only">{task.title}</h2>
        <textarea aria-label={t("Task title")} rows={1} disabled={!canEdit} value={title} maxLength={200}
          onChange={(e) => setTitle(e.target.value.replace(/\n/g, ""))} onBlur={saveTitle}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); } }}
          className="field-sizing-content -mx-2 w-[calc(100%+1rem)] min-w-0 max-w-[calc(100%+1rem)] resize-none rounded-lg border border-transparent bg-transparent px-2 py-1 text-[22px] font-medium leading-snug tracking-[-0.02em] hover:border-line focus:border-focus focus:outline-none disabled:hover:border-transparent" />

        {unfinished.length > 0 && (
          <p role="status" className="mt-3 flex items-start gap-2 rounded-xl border border-warn/30 bg-warn/10 px-3 py-2 text-[13px]">
            <Warning size={15} className="mt-0.5 shrink-0 text-warn" />
            <span>{unfinished.length === 1 ? t("Waiting on “{title}”, which isn't done yet.", { title: unfinished[0]!.title }) : t("Waiting on {n} unfinished tasks.", { n: unfinished.length })}</span>
          </p>
        )}
        {!canEdit && <p className="mt-3 text-[12.5px] text-mute">{t("You can comment on this task. Only staff and its creator can change it.")}</p>}

        <section className="mt-4 border-y border-line py-2" aria-label={t("Details")}>
          <Field label={t("Status")} htmlFor={ids.status}>
            <select id={ids.status} className={inline} disabled={!canEdit} value={task.status} onChange={(e) => save({ status: e.target.value as TaskStatus }, t("Moved to {x}", { x: COLUMNS.find((c) => c.id === e.target.value)!.label }))}>
              {TASK_STATUSES.map((s) => <option key={s} value={s}>{COLUMNS.find((c) => c.id === s)!.label}</option>)}
            </select>
          </Field>
          <Field label={t("Priority")} htmlFor={ids.priority}>
            <select id={ids.priority} className={inline} disabled={!canEdit} value={task.priority} onChange={(e) => save({ priority: e.target.value as Priority }, t("Priority updated"))}>
              {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY[p].label}</option>)}
            </select>
          </Field>
          <Field label={t("Project")} htmlFor={ids.project}>
            <select id={ids.project} className={inline} disabled={!canEdit} value={task.project_id ?? ""}
              onChange={(e) => void act.move([task], e.target.value || null, t("Project changed"))}>
              <option value="">{t("No project")}</option>
              {projectChoices.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </Field>
          <Field label={t("Assignees")} htmlFor={canEdit ? ids.assignee : undefined} labelId={`${ids.assignee}-l`}>
            <div className="flex flex-wrap items-center gap-1.5 px-2">
              {assigned.map((u) => {
                const p = people?.get(u);
                const away = leaveText(u);
                return (
                  <span key={u} className="inline-flex items-center gap-1.5 rounded-full bg-fg/[.06] py-0.5 pl-0.5 pr-2 text-[12.5px]" title={away ?? undefined}>
                    <Avatar name={p?.full_name} color={p?.avatar_color} size={20} />{p?.full_name ?? "—"}
                    {away && <><Warning size={12} className="text-warn" aria-hidden /><span className="sr-only">({away})</span></>}
                    {canEdit && <button className="text-mute hover:text-fg" onClick={() => void act.assign([task], u, false, t("{name} taken off the task", { name: nameOf(u) }))} aria-label={t("Unassign {name}", { name: p?.full_name ?? "" })}>×</button>}
                  </span>
                );
              })}
              {canEdit && (
                <select id={ids.assignee} aria-labelledby={`${ids.assignee}-l`} className="rounded-full border border-dashed border-line-strong bg-transparent px-2 py-0.5 text-[12px] text-mute" value=""
                  onChange={(e) => e.target.value && void act.assign([task], e.target.value, true, t("Assigned to {names}", { names: nameOf(e.target.value) }))}>
                  <option value="">{assigned.length ? t("+ Add") : t("Assign someone")}</option>
                  {peopleList.filter((p) => !assigned.includes(p.id)).map((p) => {
                    const away = leaveText(p.id);
                    const name = p.id === me.id ? t("{name} (you)", { name: p.full_name }) : p.full_name;
                    return <option key={p.id} value={p.id}>{away ? `${name} · ${away}` : name}</option>;
                  })}
                </select>
              )}
              {!canEdit && !assigned.length && <span className="text-mute">—</span>}
            </div>
          </Field>
          {has("start") && <Field label={t("Start date")} htmlFor={ids.start}>
            <DateInput id={ids.start} className={inline} disabled={!canEdit} value={task.start_date ?? ""} max={task.due_date ?? undefined} onSave={(v) => saveDate("start_date", v)} />
          </Field>}
          <Field label={t("Due date")} htmlFor={ids.due}>
            <DateInput id={ids.due} className={clsx(inline, task.due_date && task.due_date < todayIso() && task.status !== "done" && "text-rose-ink")} disabled={!canEdit}
              value={task.due_date ?? ""} min={task.start_date ?? undefined} onSave={(v) => saveDate("due_date", v)} aria-describedby={dateError ? `${ids.due}-e` : undefined} />
            {dateError && <p id={`${ids.due}-e`} role="alert" className="px-2 text-[12px] text-bad">{dateError}</p>}
          </Field>
          {has("repeat") && <Field label={t("Repeat")} htmlFor={ids.repeat}><RepeatField task={task} canEdit={canEdit} id={ids.repeat} /></Field>}
          {has("sprint") && <Field label={t("Sprint")} htmlFor={ids.sprint}>
            <select id={ids.sprint} className={inline} disabled={!canEdit} value={task.sprint_id ?? ""} onChange={(e) => save({ sprint_id: e.target.value || null }, t("Sprint updated"))}>
              <option value="">{t("Not in a sprint")}</option>
              {sprints.map((s) => <option key={s.id} value={s.id} disabled={s.state === "closed"}>{s.name}</option>)}
            </select>
          </Field>}
          {has("points") && <Field label={t("Points")} htmlFor={ids.points}>
            <input id={ids.points} key={task.estimate_points ?? "none"} type="number" min={0} max={999} step={1} inputMode="numeric" className={inline} disabled={!canEdit} defaultValue={task.estimate_points ?? ""} placeholder="—"
              onBlur={(e) => { const v = e.target.value === "" ? null : Math.min(999, Math.max(0, Math.round(Number(e.target.value)))); if (v !== task.estimate_points) save({ estimate_points: v }, t("Points updated")); }} />
          </Field>}
          {has("estimate") && <Field label={t("Estimate (h)")} htmlFor={ids.estimate}>
            <input id={ids.estimate} key={task.estimate_hours ?? "none"} type="number" min={0} step={0.5} inputMode="decimal" className={inline} disabled={!canEdit}
              defaultValue={task.estimate_hours ?? ""} placeholder="—"
              onBlur={(e) => { const v = e.target.value === "" ? null : Math.max(0, Number(e.target.value)); if (v !== task.estimate_hours && (v === null || Number.isFinite(v))) save({ estimate_hours: v }, t("Estimate updated")); }} />
          </Field>}
          {has("labels") && <Field label={t("Labels")} labelId={ids.labels}>
            <div className="px-2" role="group" aria-labelledby={ids.labels}>
              <LabelPicker orgId={me.orgId} selected={task.task_labels?.map((l) => l.label_id) ?? []} canManage={me.isStaff} disabled={!canEdit}
                onToggle={(labelId, on) => label.mutate({ labelId, on })} />
            </div>
          </Field>}
        </section>
        {canEdit && extras.some(([x]) => !has(x)) && (
          <div className="mt-2 flex flex-wrap items-center gap-1" role="group" aria-label={t("Add to this task")}>
            {extras.filter(([x]) => !has(x)).map(([x, name]) => <button key={x} type="button" className="btn btn-quiet btn-sm" onClick={() => setAsked((a) => [...a, x])}><Plus size={12} />{name}</button>)}
          </div>
        )}

        <Description task={task} canEdit={canEdit} onSave={(description) => save({ description }, t("Description updated"))} />
        {links && !(links.parent?.parent_id) && <SubTasks task={task} subs={links.subs} canEdit={canEdit} people={people} />}
        {has("checklist") && <Checklist taskId={task.id} canEdit={canEdit} canConvert={!links?.parent?.parent_id} onChange={() => void refresh()} />}

        {(has("blockers") || blocking.length > 0) && <section className="mt-7" aria-labelledby={`${titleId}-deps`}>
          <h3 id={`${titleId}-deps`} className="mb-2 flex items-center gap-2 text-[14px] font-medium"><LinkIcon size={14} /> {t("Blocked by")}</h3>
          {blockers.length === 0 && <p className="mb-2 text-[13px] text-mute">{t("Nothing blocks this task.")}</p>}
          <ul className="space-y-1">
            {blockers.map((b) => (
              <li key={b.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-fg/[.03]">
                <TaskStatusTag status={b.status} />
                <button className="min-w-0 flex-1 truncate text-left text-[13.5px] hover:underline" onClick={() => openTask(b.id)}>{b.title}</button>
                {b.due_date && <span className="text-[12px] text-mute">{shortDate(b.due_date)}</span>}
                {canEdit && <button className="rounded-md p-1 text-mute hover:bg-fg/[.06] hover:text-fg" onClick={() => dep.mutate({ other: b.id, on: false })} aria-label={t("Remove blocker {title}", { title: b.title })}><X size={13} /></button>}
              </li>
            ))}
          </ul>
          {canEdit && has("blockers") && <div className="mt-1"><TaskPicker label={t("Find a task that must finish first")} exclude={[task.id, ...blockers.map((b) => b.id)]} onPick={(x) => dep.mutate({ other: x.id, on: true })} /></div>}
          {blocking.length > 0 && (
            <p className="mt-3 text-[12.5px] text-mute">
              {t("This task blocks:")}{" "}
              {blocking.map((b, i) => <span key={b.id}>{i > 0 && ", "}<button className="text-fg hover:underline" onClick={() => openTask(b.id)}>{b.title}</button></span>)}
            </p>
          )}
        </section>}

        {hasModule(me, "time") && <div className="mt-7"><TimeTracker entity="task" id={task.id} orgId={me.orgId} /></div>}
        <FeaturePanels where="rail" entity="task" id={task.id} orgId={me.orgId} className="mt-7" />
        <FeaturePanels where="main" entity="task" id={task.id} orgId={me.orgId} className="mt-4" />
        <Activity task={task} people={people} peopleList={peopleList} />
      </div>
      <Dialog open={pickParent} onClose={() => setPickParent(false)} title={t("Make it a sub-task of…")}>
        <p className="mb-2 text-mute">{t("It moves to that task's project, with its own sub-tasks.")}</p>
        <TaskPicker autoFocus label={t("Find the main task")} exclude={[task.id, task.parent_id ?? "", ...(links?.subs.map((s) => s.id) ?? [])]}
          onPick={(x) => { setPickParent(false); void act.setParent(task, x.id, t("Now a sub-task of “{title}”", { title: x.title })); }} />
      </Dialog>
    </>
  );
}

/** Does this task repeat, or did it hand over to a next one? */
const useRepeats = (orgId: string, id: string) => useQuery({
  queryKey: ["tasks", orgId, "repeats", id],
  queryFn: async () => {
    const { count, error } = await supabase.from("task_repeats").select("task_id", { count: "exact", head: true }).or(`task_id.eq.${id},prev_task_id.eq.${id}`);
    if (error) throw error;
    return !!count;
  },
});

function Description({ task, canEdit, onSave }: { task: WorkTask; canEdit: boolean; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState<"write" | "preview">("write");
  const [draft, setDraft] = useState(task.description);
  const start = () => { setDraft(task.description); setMode("write"); setEditing(true); };
  const commit = () => { if (draft !== task.description) onSave(draft); setEditing(false); };
  return (
    <section className="mt-7" aria-label={t("Description")}>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-[14px] font-medium">{t("Description")}</h3>
        {editing && <span className="ml-auto"><Segmented label={t("Description mode")} value={mode} onChange={setMode} options={[{ id: "write", label: t("Write") }, { id: "preview", label: t("Preview") }]} /></span>}
        {!editing && canEdit && <button className="btn btn-quiet btn-sm ml-auto" onClick={start}>{t("Edit")}</button>}
      </div>
      {editing ? (
        <>
          {mode === "write" ? (
            <textarea autoFocus aria-label={t("Description (Markdown)")} className="field min-h-[160px] resize-y font-mono text-[13px] leading-relaxed" value={draft} maxLength={20000}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) commit(); if (e.key === "Escape") { e.preventDefault(); setEditing(false); } }} />
          ) : (
            <div className="min-h-[160px] rounded-xl border border-line px-3.5 py-3">{draft.trim() ? <Markdown>{draft}</Markdown> : <p className="text-[13px] text-mute">{t("Nothing to preview")}</p>}</div>
          )}
          <div className="mt-2 flex items-center gap-2">
            <span className="mr-auto text-[11.5px] text-dim">{t("Markdown supported · ⌘Enter to save")}</span>
            <button className="btn btn-quiet btn-sm" onClick={() => setEditing(false)}>{t("Cancel")}</button>
            <button className="btn btn-solid btn-sm" onClick={commit}>{t("Save")}</button>
          </div>
        </>
      ) : task.description.trim() ? (
        <Markdown>{task.description}</Markdown>
      ) : (
        <p className="text-[13px] text-mute">{canEdit ? t("No description yet. Add context, links or acceptance criteria.") : t("No description.")}</p>
      )}
    </section>
  );
}

function Checklist({ taskId, canEdit, canConvert, onChange }: { taskId: string; canEdit: boolean; canConvert: boolean; onChange: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe();
  const key = ["checklist", taskId];
  useLive("task_checklist_items", [key], `task_id=eq.${taskId}`);
  const { data: items = [], isPending } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data, error } = await supabase.from("task_checklist_items").select("id, title, done, rank").eq("task_id", taskId).order("rank");
      if (error) throw error;
      return data as ChecklistItem[];
    },
  });
  const [title, setTitle] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: async (op: { kind: "add"; title: string } | { kind: "update"; id: string; values: Partial<ChecklistItem> } | { kind: "delete" | "convert"; id: string }) => {
      const q = supabase.from("task_checklist_items");
      const { error } = op.kind === "add" ? await q.insert({ org_id: me.orgId, task_id: taskId, title: op.title, rank: rankBetween(items.at(-1)?.rank) })
        : op.kind === "update" ? await q.update(op.values).eq("id", op.id)
        : op.kind === "convert" ? await supabase.rpc("checklist_to_task", { p_item: op.id })
        : await q.delete().eq("id", op.id);
      if (error) throw new Error(errorText(error));
    },
    onMutate: (op) => {
      if (op.kind === "update") qc.setQueryData<ChecklistItem[]>(key, (old) => old?.map((i) => (i.id === op.id ? { ...i, ...op.values } : i)).sort((a, b) => a.rank - b.rank));
      if (op.kind === "delete") qc.setQueryData<ChecklistItem[]>(key, (old) => old?.filter((i) => i.id !== op.id));
    },
    onSettled: () => { qc.invalidateQueries({ queryKey: key }); onChange(); },
    onError: (e) => toast(e.message, "bad"),
  });
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const after = d === 1 ? items[j + 1] : items[j - 1];
    const rank = d === 1 ? rankBetween(items[j]!.rank, after?.rank) : rankBetween(after?.rank, items[j]!.rank);
    run.mutate({ kind: "update", id: items[i]!.id, values: { rank } });
  };
  const add = (e: FormEvent) => { e.preventDefault(); if (title.trim()) { run.mutate({ kind: "add", title: title.trim() }); setTitle(""); } };
  const p = progress(items);

  return (
    <section className="mt-7" aria-label={t("Checklist")}>
      <div className="mb-2 flex items-center gap-3">
        <h3 className="text-[14px] font-medium">{t("Checklist")}</h3>
        {p.total > 0 && <><span className="text-[12px] tabular text-mute">{p.done}/{p.total}</span><Bar ratio={p.ratio} className="w-28" label={t("Checklist progress")} /></>}
      </div>
      {isPending ? <div className="skeleton h-16" /> : (
        <ul className="space-y-0.5">
          {items.map((it, i) => (
            <li key={it.id} className="group flex items-center gap-2 rounded-lg px-1 py-1 hover:bg-fg/[.03]">
              <input type="checkbox" className="size-4 shrink-0 accent-[var(--color-ink)]" checked={it.done} disabled={!canEdit}
                aria-label={t("Done: {title}", { title: it.title })} onChange={(e) => run.mutate({ kind: "update", id: it.id, values: { done: e.target.checked } })} />
              {editing === it.id ? (
                <input autoFocus className="field !py-1 text-[13.5px]" defaultValue={it.title} maxLength={300} aria-label={t("Item text")}
                  onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== it.title) run.mutate({ kind: "update", id: it.id, values: { title: v } }); setEditing(null); }}
                  onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { e.preventDefault(); setEditing(null); } }} />
              ) : (
                <button type="button" disabled={!canEdit} onClick={() => setEditing(it.id)} className={clsx("min-w-0 flex-1 truncate text-left text-[13.5px]", it.done && "text-mute line-through")}>{it.title}</button>
              )}
              {canEdit && editing !== it.id && (
                <span className="flex opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                  <button className="rounded p-1 text-mute hover:text-fg disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t("Move up: {title}", { title: it.title })}><ChevronUp size={13} /></button>
                  <button className="rounded p-1 text-mute hover:text-fg disabled:opacity-30" disabled={i === items.length - 1} onClick={() => move(i, 1)} aria-label={t("Move down: {title}", { title: it.title })}><ChevronDown size={13} /></button>
                  {canConvert && <button className="rounded p-1 text-mute hover:text-fg" onClick={() => run.mutate({ kind: "convert", id: it.id })} title={t("Turn into a sub-task")} aria-label={t("Turn into a sub-task: {title}", { title: it.title })}><Branch size={13} /></button>}
                  <button className="rounded p-1 text-mute hover:text-rose-ink" onClick={() => run.mutate({ kind: "delete", id: it.id })} aria-label={t("Delete item: {title}", { title: it.title })}><Trash size={13} /></button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form onSubmit={add} className="mt-1.5 flex gap-2">
          <input className="field !py-1.5 text-[13px]" placeholder={t("Add an item, then Enter")} aria-label={t("New checklist item")} value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
          <button className="btn btn-ghost btn-sm shrink-0 !px-2.5" disabled={!title.trim()} aria-label={t("Add item")}><Plus size={14} /></button>
        </form>
      )}
      {!canEdit && !items.length && !isPending && <p className="text-[13px] text-mute">{t("No checklist.")}</p>}
    </section>
  );
}

function Activity({ task, people, peopleList }: { task: WorkTask; people?: Map<string, Person>; peopleList: Person[] }) {
  const me = useMe();
  const { data: projects = [] } = useProjectsLite(me.orgId);
  projectTitle = (id) => (id == null ? t("none") : projects.find((p) => p.id === id)?.title ?? t("a project you can't see"));
  const [tab, setTab] = useState<"comments" | "history">("comments");
  const commentsKey = ["task-comments", task.id], eventsKey = ["task-events", task.id];
  useLive("task_comments", [commentsKey], `task_id=eq.${task.id}`);
  useLive("task_events", [eventsKey], `task_id=eq.${task.id}`);
  const comments = useQuery({
    queryKey: commentsKey,
    queryFn: async () => {
      const { data, error } = await supabase.from("task_comments").select("id, author_id, body, mentions, created_at, edited_at, imported_by").eq("task_id", task.id).order("created_at");
      if (error) throw error;
      return data as Comment[];
    },
  });
  const events = useQuery({
    queryKey: eventsKey,
    enabled: tab === "history",
    queryFn: async () => {
      const { data, error } = await supabase.from("task_events").select("id, seq, actor_id, kind, data, created_at").eq("task_id", task.id)
        .order("created_at", { ascending: false }).order("seq", { ascending: false }).limit(200); // seq: write order when timestamps tie
      if (error) throw error;
      return data as TaskEvent[];
    },
  });
  return (
    <section className="mt-8 border-t border-line pt-5" aria-label={t("Activity")}>
      <div className="mb-4 flex items-center gap-3">
        <h3 className="text-[14px] font-medium">{t("Activity")}</h3>
        <span className="ml-auto"><Segmented label={t("Activity view")} value={tab} onChange={setTab}
          options={[{ id: "comments", label: comments.data?.length ? t("Comments ({n})", { n: comments.data.length }) : t("Comments") }, { id: "history", label: t("History") }]} /></span>
      </div>
      {tab === "comments"
        ? <Comments taskId={task.id} data={comments.data} pending={comments.isPending} people={people} peopleList={peopleList} />
        : events.isPending ? <div className="space-y-2"><div className="skeleton h-5" /><div className="skeleton h-5 w-2/3" /></div>
        : <ol className="space-y-3">{events.data?.map((e) => <EventLine key={e.id} e={e} people={people} />)}</ol>}
    </section>
  );
}

function fmt(field: string, v: unknown): string {
  if (v == null || v === "") return t("none");
  if (field === "status") return COLUMNS.find((c) => c.id === v)?.label ?? String(v);
  if (field === "priority") return PRIORITY[v as Priority]?.label ?? String(v);
  if (field === "start_date" || field === "due_date") return shortDate(String(v), true);
  if (field === "estimate_hours") return `${v} h`;
  if (field === "project_id") return projectTitle(v);
  return `“${String(v)}”`;
}
const FIELD_NAMES: Record<string, () => string> = {
  title: () => t("title"), status: () => t("status"), priority: () => t("priority"), start_date: () => t("start date"),
  due_date: () => t("due date"), estimate_hours: () => t("estimate"), estimate_points: () => t("points##field"), sprint: () => t("sprint"), parent: () => t("main task"), project_id: () => t("project"),
};
let projectTitle: (id: unknown) => string = (id) => String(id); // set by Activity from the loaded projects

function EventLine({ e, people }: { e: TaskEvent; people?: Map<string, Person> }) {
  const actor = e.actor_id ? people?.get(e.actor_id) : undefined;
  const name = actor?.full_name ?? t("ProjectFlow");
  const d = e.data as { field?: string; from?: unknown; to?: unknown; user_id?: string; label?: string; title?: string };
  const who = (id?: string) => people?.get(id ?? "")?.full_name ?? t("someone");
  const text =
    e.kind === "created" ? t("{name} created the task", { name })
    : e.kind === "updated" && d.field === "description" ? t("{name} edited the description", { name })
    : e.kind === "updated" ? t("{name} changed the {field} from {from} to {to}", { name, field: FIELD_NAMES[d.field ?? ""]?.() ?? d.field ?? "", from: fmt(d.field ?? "", d.from), to: fmt(d.field ?? "", d.to) })
    : e.kind === "assigned" ? (d.user_id === e.actor_id ? t("{name} took the task", { name }) : t("{name} assigned {who}", { name, who: who(d.user_id) }))
    : e.kind === "unassigned" ? t("{name} unassigned {who}", { name, who: who(d.user_id) })
    : e.kind === "labeled" ? t("{name} added the label {label}", { name, label: d.label ?? "" })
    : e.kind === "unlabeled" ? t("{name} removed the label {label}", { name, label: d.label ?? "" })
    : e.kind === "blocked_by_added" ? t("{name} marked it as blocked by “{title}”", { name, title: d.title ?? "" })
    : e.kind === "blocked_by_removed" ? t("{name} removed the blocker “{title}”", { name, title: d.title ?? "" })
    : e.kind === "commented" ? t("{name} commented", { name })
    : e.kind === "checklist_added" ? t("{name} added the checklist item “{title}”", { name, title: d.title ?? "" })
    : e.kind === "checklist_checked" ? t("{name} checked “{title}”", { name, title: d.title ?? "" })
    : e.kind === "checklist_unchecked" ? t("{name} unchecked “{title}”", { name, title: d.title ?? "" })
    : e.kind === "checklist_renamed" ? t("{name} renamed the checklist item “{from}” to “{to}”", { name, from: String(d.from ?? ""), to: String(d.to ?? "") })
    : e.kind === "checklist_removed" ? t("{name} removed the checklist item “{title}”", { name, title: d.title ?? "" })
    : `${name} · ${e.kind}`;
  return (
    <li className="flex gap-3 text-[13px]">
      <Avatar name={actor?.full_name ?? "PF"} color={actor?.avatar_color} size={22} />
      <p className="min-w-0 flex-1 pt-0.5">{text} <span className="whitespace-nowrap text-dim">· {ago(e.created_at)}</span></p>
    </li>
  );
}

/** "@Full Name" of a mentioned person becomes a link the renderer shows as a chip (the fragment is never navigated). */
function linkMentions(body: string, mentions: string[], people?: Map<string, Person>) {
  let out = body;
  for (const id of new Set(mentions)) {
    const name = people?.get(id)?.full_name;
    if (name) out = out.split(`@${name}`).join(`[@${name}](#mention-${id})`);
  }
  return out;
}
const MENTION_COMPONENTS: Components = {
  a: ({ href, children, node: _node, ...rest }) => href?.startsWith("#mention-")
    ? <span className="inline-flex items-center rounded-full bg-fg/[.07] px-1.5 text-[0.92em] font-medium text-fg no-underline">{children}</span>
    : <a href={href} {...rest} target="_blank" rel="noreferrer noopener">{children}</a>,
};

function Comments({ taskId, data, pending, people, peopleList }: { taskId: string; data?: Comment[]; pending: boolean; people?: Map<string, Person>; peopleList: Person[] }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [body, setBody] = useState("");
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [confirm, dialog] = useConfirm();
  const mq = mentionQuery(body, caret);
  const matches = mq && dismissed !== mq.start
    ? peopleList.filter((p) => p.full_name.toLowerCase().split(" ").some((w) => w.startsWith(mq.query.toLowerCase())) || p.full_name.toLowerCase().startsWith(mq.query.toLowerCase())).slice(0, 6)
    : [];

  const send = useMutation({
    mutationFn: async () => {
      const text = body.trim();
      const { error } = await supabase.from("task_comments").insert({ org_id: me.orgId, task_id: taskId, author_id: me.id, body: text, mentions: extractMentions(text, peopleList) });
      if (error) throw new Error(errorText(error));
    },
    onSuccess: () => { setBody(""); qc.invalidateQueries({ queryKey: ["task-comments", taskId] }); qc.invalidateQueries({ queryKey: ["task-events", taskId] }); },
    onError: (e) => toast(e.message, "bad"),
  });
  const del = useMutation({
    mutationFn: async (id: string) => { const { error } = await supabase.from("task_comments").delete().eq("id", id); if (error) throw new Error(errorText(error)); },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["task-comments", taskId] }),
    onError: (e) => toast(e.message, "bad"),
  });

  const pick = (p: Person) => {
    if (!mq) return;
    const next = `${body.slice(0, mq.start)}@${p.full_name} ${body.slice(caret)}`;
    const pos = mq.start + p.full_name.length + 2;
    setBody(next); setCaret(pos); setActive(0);
    requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(pos, pos); });
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (matches.length) {
      if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => (a + 1) % matches.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => (a - 1 + matches.length) % matches.length); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(matches[Math.min(active, matches.length - 1)]!); return; }
      if (e.key === "Escape") { e.preventDefault(); setDismissed(mq!.start); return; }
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && body.trim()) { e.preventDefault(); send.mutate(); }
  };

  return (
    <div>
      {dialog}
      {pending ? <div className="skeleton h-16" /> : !data?.length ? <p className="mb-4 text-[13px] text-mute">{t("No comments yet. Mention a teammate with @ to bring them in.")}</p> : (
        <ol className="mb-5 space-y-4">
          {data.map((c) => {
            const a = people?.get(c.author_id);
            return (
              <li key={c.id} className="group flex gap-3">
                <Avatar name={a?.full_name} color={a?.avatar_color} size={26} />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-[12.5px]">
                    <span className="font-medium">{a?.full_name ?? "—"}</span>
                    <span className="text-dim">{ago(c.created_at)}{c.edited_at && ` · ${t("edited")}`}{c.imported_by && ` · ${t("Imported by {name}", { name: people?.get(c.imported_by)?.full_name ?? t("former member") })}`}</span>
                    {(c.author_id === me.id || me.isLead) && (
                      <button className="ml-auto rounded p-1 text-mute opacity-100 hover:text-rose-ink sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100"
                        onClick={async () => { if (await confirm({ title: t("Delete this comment?"), body: t("Its text is lost for everybody."), action: t("Delete comment"), danger: true })) del.mutate(c.id); }} aria-label={t("Delete comment")}><Trash size={13} /></button>
                    )}
                  </p>
                  <Markdown className="mt-0.5" components={MENTION_COMPONENTS}>{linkMentions(c.body, c.mentions ?? [], people)}</Markdown>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <form className="relative" onSubmit={(e) => { e.preventDefault(); if (body.trim()) send.mutate(); }}>
        <label htmlFor={`${listId}-c`} className="sr-only">{t("Write a comment")}</label>
        <textarea id={`${listId}-c`} ref={area} className="field min-h-[84px] resize-y text-[13.5px]" placeholder={t("Write a comment… use @ to mention someone")} value={body} maxLength={10000}
          role="combobox" aria-expanded={matches.length > 0} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={matches.length ? `${listId}-${Math.min(active, matches.length - 1)}` : undefined}
          onChange={(e) => { setBody(e.target.value); setCaret(e.target.selectionStart); setActive(0); setDismissed(null); }}
          onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart)} onKeyDown={onKey} />
        {matches.length > 0 && (
          <ul id={listId} role="listbox" aria-label={t("People to mention")} className="absolute bottom-full left-0 z-10 mb-1 w-64 overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-[0_20px_50px_-20px_rgb(14_26_43/.4)]">
            {matches.map((p, i) => (
              <li key={p.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}
                onMouseDown={(e) => { e.preventDefault(); pick(p); }}
                className={clsx("flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[13px]", i === active && "bg-fg/[.06]")}>
                <Avatar name={p.full_name} color={p.avatar_color} size={20} />{p.full_name}<span className="ml-auto text-[11.5px] text-dim">{p.title}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-[11.5px] text-dim">{t("Markdown supported · ⌘Enter to send")}</span>
          <button className="btn btn-solid btn-sm" disabled={!body.trim() || send.isPending}>{send.isPending ? <Spinner /> : t("Comment")}</button>
        </div>
      </form>
    </div>
  );
}
