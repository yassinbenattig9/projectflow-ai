/** Task list, sorted, grouped and paged by the database: a table, or cards on a phone. Staff can select several rows and change them at once. */
import clsx from "clsx";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Plus } from "../../components/icons";
import { PriorityTag, QueryError, Skeleton } from "../../components/ui";
import { COLUMNS, PRIORITY, usePeople } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import type { Priority, TaskStatus } from "../../lib/types";
import { PRIORITIES, TASK_STATUSES, canAddTo, isOverdue, useAddTask, useLabels, useOpenTask, useProjectsLite, useSprints, useTaskActions, useTaskEdit, useTaskPage, type Label, type PageTask, type TaskPatch } from "./data";
import { COL_NAME, useTaskFilters, useView } from "./Filters";
import { ChevronDown, ChevronUp } from "./icons";
import { todayIso, type Col, type SortKey } from "./lib";
import { NoTasks, usePhone } from "./states";
import { Assignees, DateInput, DueTag, LabelChip, TaskMarks, TaskStatusTag, shortDate } from "./ui";

const SORT_OF: Partial<Record<Col, SortKey>> = { status: "status", priority: "priority", due: "due", project: "project", created: "created" };
const STEP = 50;

export function ListView({ projectId }: { projectId?: string }) {
  const me = useMe();
  const phone = usePhone();
  const openTask = useOpenTask();
  const { data: people } = usePeople(me.orgId);
  const { data: labelList = [] } = useLabels(me.orgId);
  const { data: projects = [] } = useProjectsLite(me.orgId);
  const [view, setView] = useView();
  const { data: sprints = [] } = useSprints(me.orgId, view.group === "sprint");
  const labels = useMemo(() => new Map(labelList.map((l) => [l.id, l])), [labelList]);
  const { filters, active: filtered, clear } = useTaskFilters(projectId);
  const group = projectId && view.group === "project" ? undefined : view.group;
  const cols = view.cols.filter((c) => !(projectId && c === "project"));
  const [more, setMore] = useState<Record<string, number>>({});
  useEffect(() => setMore({}), [group]);
  const step = group ? 20 : STEP;
  const query = useTaskPage(me.orgId, { filters, group, sort: view.sort, desc: view.desc, limit: step, more });
  const edit = useTaskEdit(me.orgId);
  const act = useTaskActions(me.orgId);
  const add = useAddTask(me.orgId);
  const today = todayIso();
  const id = useId();

  const groups = useMemo(() => {
    const order = group === "status" ? TASK_STATUSES as string[] : group === "priority" ? [...PRIORITIES].reverse() as string[] : null;
    const name = (k: string) => group === "status" ? COLUMNS.find((c) => c.id === k)?.label ?? k : group === "priority" ? PRIORITY[k as Priority]?.label ?? k
      : k === "none" ? { assignee: t("Unassigned"), project: t("No project"), label: t("No label"), sprint: t("Not in a sprint") }[group as string] ?? ""
      : (group === "assignee" ? people?.get(k)?.full_name : group === "project" ? projects.find((p) => p.id === k)?.title : group === "label" ? labels.get(k)?.name : sprints.find((s) => s.id === k)?.name) ?? "—";
    return (query.data?.groups ?? []).map((g) => ({ ...g, name: group ? name(g.key) : "" }))
      .sort((a, b) => order ? order.indexOf(a.key) - order.indexOf(b.key) : +(a.key === "none") - +(b.key === "none") || a.name.localeCompare(b.name));
  }, [query.data, group, people, projects, labels, sprints]);
  const rows = useMemo(() => [...new Map(groups.flatMap((g) => g.tasks).map((x) => [x.id, x])).values()], [groups]); // a task with two assignees is in two groups

  // ─── selection: only what is on screen
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const selected = rows.filter((r) => picked.has(r.id));
  const allOn = rows.length > 0 && selected.length === rows.length;
  const all = useRef<HTMLInputElement>(null);
  useEffect(() => { if (all.current) all.current.indeterminate = selected.length > 0 && !allOn; });
  const toggle = (tid: string, on: boolean) => setPicked((s) => { const n = new Set(s); if (on) n.add(tid); else n.delete(tid); return n; });
  const bulk = (p: TaskPatch, text: string) => void edit(selected, p, text);
  const n = selected.length;

  const [title, setTitle] = useState("");
  const submit = (e: FormEvent) => { e.preventDefault(); if (title.trim()) add.mutate({ title: title.trim(), project_id: projectId ?? null }, { onSuccess: (tid) => { setTitle(""); openTask(tid); } }); };

  const th = (key: SortKey | undefined, label: string) => {
    const on = key && view.sort === key;
    return (
      <th key={label} scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium" aria-sort={!key ? undefined : on ? (view.desc ? "descending" : "ascending") : "none"}>
        {key ? (
          <button type="button" className={clsx("inline-flex items-center gap-1 hover:text-fg", on && "text-fg")} onClick={() => setView({ sort: key, dir: on && !view.desc ? "desc" : undefined })}>
            {label}{on ? (view.desc ? <ChevronDown size={12} /> : <ChevronUp size={12} />) : <span className="w-3" />}
          </button>
        ) : label}
      </th>
    );
  };
  const chips = (r: PageTask) => (r.task_labels ?? []).map((l) => labels.get(l.label_id)).filter((l): l is Label => !!l).map((l) => <LabelChip key={l.id} label={l} />);
  const dash = <span className="text-dim">—</span>;
  const cell: Record<Col, (r: PageTask) => ReactNode> = {
    status: (r) => <TaskStatusTag status={r.status} />,
    priority: (r) => <PriorityTag priority={r.priority} />,
    assignees: (r) => <Assignees ids={r.task_assignees?.map((a) => a.user_id) ?? []} people={people} />,
    due: (r) => (r.due_date ? <DueTag due={r.due_date} overdue={isOverdue(r, today)} /> : dash),
    project: (r) => <span className="block max-w-48 truncate text-mute">{projects.find((p) => p.id === r.project_id)?.title ?? "—"}</span>,
    labels: (r) => <span className="flex flex-wrap gap-1">{chips(r)}</span>,
    start: (r) => (r.start_date ? shortDate(r.start_date) : dash),
    estimate: (r) => (r.estimate_hours != null ? <span className="tabular">{r.estimate_hours} h</span> : dash),
    points: (r) => (r.estimate_points != null ? <span className="tabular">{r.estimate_points}</span> : dash),
    created: (r) => <span className="whitespace-nowrap text-mute">{new Date(r.created_at).toLocaleDateString()}</span>,
  };
  const name = (r: PageTask) => (
    <>
      {r.parent && <span className="block max-w-80 truncate text-small text-mute">{r.parent} ›</span>}
      <button className={clsx("break-words text-left font-medium hover:underline", r.status === "done" && "text-mute line-through")} onClick={() => openTask(r.id)}>{r.title}</button>
    </>
  );
  const moreButton = (g: { key: string; count: number; tasks: PageTask[]; name: string }) => {
    const left = g.count - g.tasks.length;
    return left > 0 && <button type="button" className="btn btn-quiet btn-sm" onClick={() => setMore((m) => ({ ...m, [g.key]: g.tasks.length + STEP }))}>
      {t("Show {n} more of {total}", { n: Math.min(STEP, left), total: left })}{g.name && <span className="sr-only">{g.name}</span>}</button>;
  };

  // shortcut: one answer carries 1,000 rows at most; past that, "more" stops and filters are the way on
  if (!query.data) return query.isError ? <QueryError error={query.error} onRetry={() => query.refetch()} /> : <Skeleton rows={8} />;
  if (query.data.total === 0) return <NoTasks filtered={filtered} onClear={clear} projectId={projectId} />;

  return (
    <div>
      {n > 0 ? (
        <div className="navy sticky top-topbar z-30 mb-2 flex flex-wrap items-center gap-2 rounded-xl px-3 py-1.5 [&_.field]:w-auto [&_option]:text-black" role="region" aria-label={t("Change the selected tasks")}>
          <span className="mr-1 text-body font-medium" aria-live="polite">{n === 1 ? t("1 selected") : t("{n} selected", { n })}</span>
          <select aria-label={t("Set status")} className="field" value="" onChange={(e) => bulk({ status: e.target.value as TaskStatus }, t("Status updated"))}>
            <option value="" disabled>{t("Status…")}</option>
            {TASK_STATUSES.map((s) => <option key={s} value={s}>{COLUMNS.find((c) => c.id === s)!.label}</option>)}
          </select>
          <select aria-label={t("Set priority")} className="field" value="" onChange={(e) => bulk({ priority: e.target.value as Priority }, t("Priority updated"))}>
            <option value="" disabled>{t("Priority…")}</option>
            {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY[p].label}</option>)}
          </select>
          <select aria-label={t("Add assignee")} className="field max-w-40" value="" onChange={(e) => void act.assign(selected, e.target.value, true, t("Assigned {n} tasks", { n }))}>
            <option value="" disabled>{t("Assign…")}</option>
            {[...(people?.values() ?? [])].sort((a, b) => a.full_name.localeCompare(b.full_name)).map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
          </select>
          <select aria-label={t("Move to project")} className="field max-w-40" value="" onChange={(e) => void act.move(selected, e.target.value === "none" ? null : e.target.value, t("Moved {n} tasks", { n }))}>
            <option value="" disabled>{t("Project…")}</option>
            <option value="none">{t("No project")}</option>
            {projects.filter((p) => canAddTo(p, me)).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
          <label className="flex items-center gap-1.5 text-body"><span className="text-mute">{t("Due")}</span>
            <DateInput value="" className="field" onSave={(v) => bulk({ due_date: v || null }, v ? t("Due date updated") : t("Due date cleared"))} /></label>
          <button className="btn btn-quiet btn-sm ml-auto" onClick={() => setPicked(new Set())}>{t("Clear selection")}</button>
        </div>
      ) : me.isStaff && ( // requesters ask for work through tickets, not quick tasks
        <form onSubmit={submit} className="mb-2 flex gap-2">
          <input aria-label={t("New task title")} className="field max-w-md" placeholder={t("Add a task, then Enter")} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
          <button className="btn btn-ghost" disabled={!title.trim() || add.isPending}><Plus size={14} /> {t("Add")}</button>
        </form>
      )}

      {phone ? groups.map((g) => (
        <section key={g.key} aria-label={g.name || t("Tasks")} className="mb-4">
          {group && <h2 className="mb-1.5 text-body font-semibold">{g.name} <span className="font-normal tabular text-mute">{g.count}</span></h2>}
          <ul className="space-y-2">
            {g.tasks.map((r) => (
              <li key={r.id} className="card flex gap-3 p-3 text-[14px]">
                {me.isStaff && <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[var(--color-ink)]" checked={picked.has(r.id)} onChange={(e) => toggle(r.id, e.target.checked)} aria-label={t("Select {title}", { title: r.title })} />}
                <div className="min-w-0 flex-1">
                  {name(r)}
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-small">
                    <TaskStatusTag status={r.status} /><PriorityTag priority={r.priority} /><TaskMarks task={r} /><DueTag due={r.due_date} overdue={isOverdue(r, today)} />{chips(r)}
                    <span className="ml-auto">{cell.assignees(r)}</span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {moreButton(g)}
        </section>
      )) : (
        <div className="card overflow-x-auto">
          <table className="w-full text-body">
            <thead className="border-b border-line text-small text-mute">
              <tr>
                {me.isStaff && <th scope="col" className="w-10 px-3"><input ref={all} type="checkbox" className="align-middle accent-[var(--color-ink)]" aria-label={t("Select all tasks")} checked={allOn} onChange={(e) => setPicked(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /></th>}
                {th("title", t("Task"))}
                {cols.map((c) => th(SORT_OF[c], COL_NAME[c]()))}
              </tr>
            </thead>
            {groups.map((g) => (
              <tbody key={g.key} className="border-b border-line last:border-0">
                {group && <tr className="bg-fg/[.03]"><th scope="rowgroup" colSpan={cols.length + 2} className="px-3 py-1.5 text-left font-semibold">{g.name} <span className="font-normal tabular text-mute">{g.count}</span></th></tr>}
                {g.tasks.map((r) => (
                  <tr key={r.id} className={clsx("border-b border-line last:border-0 hover:bg-fg/[.02]", picked.has(r.id) && "bg-fg/[.05]")}>
                    {me.isStaff && <td className="px-3"><input type="checkbox" className="align-middle accent-[var(--color-ink)]" checked={picked.has(r.id)} onChange={(e) => toggle(r.id, e.target.checked)} aria-label={t("Select {title}", { title: r.title })} /></td>}
                    <td className="min-w-56 px-3 py-1.5">{name(r)}<span className="ml-2 inline-flex flex-wrap items-center gap-x-2 align-middle text-small"><TaskMarks task={r} /></span></td>
                    {cols.map((c) => <td key={c} className="px-3 py-1.5">{cell[c](r)}</td>)}
                  </tr>
                ))}
                {g.count > g.tasks.length && <tr><td colSpan={cols.length + 2} className="px-3 py-1">{moreButton(g)}</td></tr>}
              </tbody>
            ))}
          </table>
        </div>
      )}
      <span id={id} className="sr-only" role="status">{t("{n} tasks", { n: query.data.total })}</span>
    </div>
  );
}
