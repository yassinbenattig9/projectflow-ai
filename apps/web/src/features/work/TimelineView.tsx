/** Gantt-style timeline: task bars from start to due per project, milestones as diamonds, dependency arrows, today line. Drag a bar to plan. */
import clsx from "clsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Button, Dialog, Empty, QueryError, Segmented, Skeleton, useConfirm, useToast } from "../../components/ui";
import { COLUMNS } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { useOrgWork } from "../time/lib";
import { isOverdue, useDeps, useMilestones, useOpenTask, useProjectsLite, useRefreshTasks, useTaskPage, type Milestone, type PageTask, type ProjectLite } from "./data";
import { useTaskFilters } from "./Filters";
import { addDays, barSpan, criticalPath, daysBetween, dragDates, parseDay, todayIso, type BarEdge } from "./lib";
import { NoTasks, usePhone } from "./states";
import { shortDate } from "./ui";
import { offer } from "./undo";

const ROW = 36, HEAD = 44;
type Row = { kind: "project"; project: ProjectLite | null; milestones: Milestone[] } | { kind: "task"; task: PageTask; span: { start: string; end: string } };
interface Move { id: string; title: string; old_start: string | null; old_due: string | null; start: string | null; due: string | null }
const NONE: PageTask[] = [];

export function TimelineView({ projectId, canPlan }: { projectId?: string; canPlan?: boolean }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const LABEL = usePhone() ? 128 : 232;
  const openTask = useOpenTask();
  const { filters, active: filtered, clear } = useTaskFilters(projectId);
  const query = useTaskPage(me.orgId, { filters: { ...filters, dated: "true" }, sort: "due", limit: 1000 });
  const everything = useTaskPage(me.orgId, { filters, limit: 0 }); // the count only: how many have no date
  const tasks = query.data?.groups[0]?.tasks ?? NONE;
  const undated = (everything.data?.total ?? 0) - (query.data?.total ?? 0);
  const { data: projects = [] } = useProjectsLite(me.orgId);
  const { data: allMilestones = [] } = useMilestones(me.orgId);
  const { data: deps = [] } = useDeps(me.orgId);
  const { data: work } = useOrgWork(me.orgId);
  const [zoom, setZoom] = useState<"week" | "month">("week");
  const [showCritical, setShowCritical] = useState(false);
  const dayW = zoom === "week" ? 34 : 9;
  const today = todayIso();
  const scroller = useRef<HTMLDivElement>(null);

  // ─── the plan as it was agreed, next to the current one (project pages)
  const baseline = useQuery({
    queryKey: ["tasks", me.orgId, "baseline", projectId], enabled: !!projectId,
    queryFn: async () => {
      const { data, error } = await supabase.from("task_baselines").select("task_id, start_date, due_date, saved_at").eq("project_id", projectId!).limit(1000);
      if (error) throw error;
      return new Map((data as { task_id: string; start_date: string | null; due_date: string | null; saved_at: string }[]).map((b) => [b.task_id, b]));
    },
  });
  const savedAt = [...(baseline.data?.values() ?? [])][0]?.saved_at;
  const [confirm, confirmDialog] = useConfirm();
  const saveBaseline = useMutation({
    mutationFn: async () => { const { data, error } = await supabase.rpc("save_baseline", { p_project: projectId }); if (error) throw new Error(errorText(error)); return data as number; },
    onSuccess: (n) => { toast(t("Plan of {n} tasks saved. Bars now show how far they drift from it.", { n })); void qc.invalidateQueries({ queryKey: ["tasks", me.orgId, "baseline"] }); },
    onError: (e) => toast(e.message, "bad"),
  });

  // ─── critical path, project by project
  const critical = useMemo(() => {
    const out = new Set<string>();
    if (showCritical) for (const p of new Set(tasks.map((x) => x.project_id))) for (const id of criticalPath(tasks.filter((x) => x.project_id === p), deps, work?.days ?? new Set())) out.add(id);
    return out;
  }, [showCritical, tasks, deps, work]);

  // ─── moving: drag a bar or its ends, or Alt + arrows; whatever waits on the task is shown before it moves too
  const refresh = useRefreshTasks(me.orgId);
  const [draft, setDraft] = useState<{ id: string; edge: BarEdge; days: number } | null>(null);
  const [plan, setPlan] = useState<Move[] | null>(null);
  const [busy, setBusy] = useState(false);
  const canEdit = (x: PageTask) => me.isStaff || x.created_by === me.id;
  const save = async (moves: Move[]) => {
    setBusy(true);
    const send = async (back: boolean) => {
      const { error } = await supabase.rpc("reschedule_tasks", { p_moves: moves.map((m) => (back ? { id: m.id, start: m.old_start, due: m.old_due } : { id: m.id, start: m.start, due: m.due })) });
      if (error) throw new Error(errorText(error));
      await refresh();
    };
    try {
      await send(false);
      offer({ text: moves.length === 1 ? t("“{title}” rescheduled", { title: moves[0]!.title }) : t("{n} tasks rescheduled", { n: moves.length }), run: () => send(true) });
    } catch (e) { toast((e as Error).message, "bad"); }
    setBusy(false); setPlan(null); setDraft(null);
  };
  const propose = async (x: PageTask, edge: BarEdge, n: number) => {
    const next = dragDates(x, edge, n);
    if (next.start_date === x.start_date && next.due_date === x.due_date) return setDraft(null);
    const { data, error } = await supabase.rpc("reschedule_preview", { p_task: x.id, p_start: next.start_date, p_due: next.due_date });
    if (error) { toast(errorText(error), "bad"); return setDraft(null); }
    const moves = data as Move[];
    if (moves.length > 1) setPlan(moves); else await save(moves);
  };
  const grab = (e: PointerEvent<HTMLElement>, x: PageTask, edge: BarEdge) => {
    if (e.pointerType === "touch" || e.button !== 0 || !canEdit(x) || busy) return; // a finger scrolls; dates are in the task
    e.stopPropagation();
    const el = e.currentTarget, from = e.clientX;
    let n = 0;
    el.setPointerCapture(e.pointerId);
    const move = (ev: globalThis.PointerEvent) => { n = Math.round((ev.clientX - from) / dayW); setDraft({ id: x.id, edge, days: n }); };
    const end = (ev: globalThis.PointerEvent) => {
      el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", end); el.removeEventListener("pointercancel", end);
      if (ev.type === "pointerup" && n) { dragged.current = true; setTimeout(() => { dragged.current = false; }); void propose(x, edge, n); } else setDraft(null);
    };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", end); el.addEventListener("pointercancel", end);
  };
  const dragged = useRef(false); // the click that ends a drag must not open the task
  const keys = useRef<{ timer?: ReturnType<typeof setTimeout>; days: number; edge: BarEdge; id: string }>({ days: 0, edge: "move", id: "" });
  const onKey = (e: KeyboardEvent, x: PageTask) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!e.altKey || !d || !canEdit(x) || busy) return;
    e.preventDefault();
    const k = keys.current, edge: BarEdge = e.shiftKey ? "end" : "move";
    clearTimeout(k.timer);
    const n = k.id === x.id && k.edge === edge ? k.days + d : d;
    setDraft({ id: x.id, edge, days: n });
    keys.current = { id: x.id, edge, days: n, timer: setTimeout(() => { keys.current = { days: 0, edge: "move", id: "" }; void propose(x, edge, n); }, 700) }; // several presses are one move
  };

  const { rows, start, days } = useMemo(() => {
    const dated = tasks.map((x) => ({ x, span: barSpan(x) })).filter((r): r is { x: PageTask; span: { start: string; end: string } } => !!r.span);
    const groups = new Map<string | null, typeof dated>();
    for (const r of dated) groups.set(r.x.project_id, [...(groups.get(r.x.project_id) ?? []), r]);
    if (projectId && !groups.has(projectId)) groups.set(projectId, []);
    const order = [...groups.keys()].sort((a, b) => (a === null ? 1 : b === null ? -1 : (projects.find((p) => p.id === a)?.title ?? "").localeCompare(projects.find((p) => p.id === b)?.title ?? "")));
    const rows: Row[] = [];
    const points: string[] = [today];
    for (const pid of order) {
      const project = projects.find((p) => p.id === pid) ?? null;
      const ms = pid ? allMilestones.filter((m) => m.project_id === pid) : [];
      rows.push({ kind: "project", project, milestones: ms });
      for (const m of ms) points.push(m.due_date);
      if (project?.start_date) points.push(project.start_date);
      if (project?.target_date) points.push(project.target_date);
      for (const r of groups.get(pid)!.sort((a, b) => a.span.start.localeCompare(b.span.start) || a.x.rank - b.x.rank)) {
        rows.push({ kind: "task", task: r.x, span: r.span });
        points.push(r.span.start, r.span.end);
      }
    }
    points.sort();
    const start = addDays(points[0]!, -(zoom === "week" ? 3 : 10));
    const end = addDays(points.at(-1)!, zoom === "week" ? 10 : 30);
    return { rows, start, days: Math.min(daysBetween(start, end) + 1, 731) };
  }, [tasks, projects, allMilestones, projectId, today, zoom]);

  const x = (d: string) => daysBetween(start, d) * dayW;
  const width = days * dayW;
  const rowOf = new Map(rows.flatMap((r, i) => (r.kind === "task" ? [[r.task.id, i] as const] : [])));

  useEffect(() => { // open on today
    const el = scroller.current;
    if (el) el.scrollLeft = Math.max(0, x(today) - (el.clientWidth - LABEL) / 3);
  }, [zoom, start]); // eslint-disable-line react-hooks/exhaustive-deps

  const ticks = useMemo(() => Array.from({ length: days }, (_, i) => addDays(start, i)), [start, days]);
  const arrows = deps.flatMap((d) => {
    const a = rowOf.get(d.blocked_by), b = rowOf.get(d.task_id);
    if (a == null || b == null) return [];
    const ra = rows[a] as Extract<Row, { kind: "task" }>, rb = rows[b] as Extract<Row, { kind: "task" }>;
    const x1 = x(ra.span.end) + dayW, y1 = a * ROW + ROW / 2, x2 = x(rb.span.start), y2 = b * ROW + ROW / 2;
    const late = x1 > x2;
    return [{ key: `${d.blocked_by}-${d.task_id}`, late, path: `M ${x1} ${y1} h 8 V ${y2} H ${x2 - 3}` }];
  });

  if (!query.data) return query.isError ? <QueryError error={query.error} onRetry={() => query.refetch()} /> : <Skeleton rows={8} />;
  if (!rows.length) {
    return undated > 0 ? <Empty title={t("No dates yet")}>{t("None of these tasks has a start or due date yet. Add dates to see them on the timeline.")}</Empty>
      : <NoTasks filtered={filtered} onClear={clear} projectId={projectId} />;
  }
  const moving = draft && tasks.find((x) => x.id === draft.id);
  const movingTo = moving && draft ? barSpan(dragDates(moving, draft.edge, draft.days)) : null;

  const bar = (task: PageTask, saved: { start: string; end: string }) => {
    const span = moving?.id === task.id && movingTo ? movingTo : saved;
    const was = baseline.data?.get(task.id), old = was && barSpan(was), drift = old ? daysBetween(old.end, span.end) : 0;
    const late = isOverdue(task, today), edit = canEdit(task), on = critical.has(task.id);
    const left = x(span.start) + 1, w = Math.max(dayW - 2, (daysBetween(span.start, span.end) + 1) * dayW - 2);
    return (
      <>
        {old && <div aria-hidden className="absolute bottom-0.5 h-1 rounded-full bg-fg/35" style={{ left: x(old.start) + 1, width: Math.max(4, (daysBetween(old.start, old.end) + 1) * dayW - 2) }} />}
        <button type="button" onClick={() => { if (!dragged.current) openTask(task.id); }} onKeyDown={(e) => onKey(e, task)} onPointerDown={(e) => grab(e, task, "move")}
          aria-describedby={edit ? "timeline-help" : undefined} aria-keyshortcuts={edit ? "Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowLeft Alt+Shift+ArrowRight" : undefined}
          aria-label={[t("{title}: {start} to {end}", { title: task.title, start: shortDate(span.start, true), end: shortDate(span.end, true) }), late && t("Overdue"), on && t("on the critical path"), !!drift && (drift > 0 ? t("{n} days later than planned", { n: drift }) : t("{n} days earlier than planned", { n: -drift }))].filter(Boolean).join(", ")}
          title={`${shortDate(span.start)} → ${shortDate(span.end)}`}
          className={clsx("absolute top-1/2 h-5 -translate-y-1/2 rounded-md outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
            edit && "cursor-grab active:cursor-grabbing", task.status === "done" && "opacity-50", late && "ring-2 ring-rose ring-offset-1 ring-offset-surface", on && "shadow-[0_3px_0_var(--color-fg)]")}
          style={{ left, width: w, background: COLUMNS.find((c) => c.id === task.status)!.tone }}>
          {edit && (["start", "end"] as const).map((edge) => <span key={edge} aria-hidden onPointerDown={(e) => grab(e, task, edge)} className={clsx("absolute inset-y-0 w-2 cursor-ew-resize", edge === "start" ? "left-0" : "right-0")} />)}
        </button>
        {!!drift && <span aria-hidden className={clsx("absolute top-1/2 -translate-y-1/2 whitespace-nowrap text-micro", drift > 0 ? "text-rose-ink" : "text-ok")} style={{ left: left + w + 6 }}>{drift > 0 ? "+" : "−"}{t("{n} d", { n: Math.abs(drift) })}</span>}
      </>
    );
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Segmented label={t("Zoom")} value={zoom} onChange={setZoom} options={[{ id: "week", label: t("Weeks") }, { id: "month", label: t("Months") }]} />
        <span className="flex items-center gap-3 text-[12px] text-mute" aria-hidden>
          {COLUMNS.map((c) => <span key={c.id} className="flex items-center gap-1"><span className="h-2 w-3.5 rounded-sm" style={{ background: c.tone }} />{c.label}</span>)}
          <span className="flex items-center gap-1"><span className="size-2 rotate-45 border border-fg" />{t("Milestone")}</span>
        </span>
        <label className="flex items-center gap-1.5 text-small"><input type="checkbox" className="accent-[var(--color-ink)]" checked={showCritical} onChange={(e) => setShowCritical(e.target.checked)} />{t("Critical path")}</label>
        {canPlan && tasks.length > 0 && <Button variant="ghost" size="sm" loading={saveBaseline.isPending} onClick={async () => {
          if (!savedAt || await confirm({ title: t("Replace the saved plan?"), body: t("The plan saved on {date} is lost: drift is then measured from today's dates.", { date: new Date(savedAt).toLocaleDateString(locale()) }), action: t("Replace plan"), danger: true })) saveBaseline.mutate();
        }}>{savedAt ? t("Save the plan again") : t("Save this plan as reference")}</Button>}
        {savedAt && <span className="text-small text-mute">{t("Thin bars: the plan of {date}", { date: new Date(savedAt).toLocaleDateString(locale()) })}</span>}
        {undated > 0 && <span className="ml-auto text-[12px] text-mute">{t("{n} tasks without dates are not shown", { n: undated })}</span>}
      </div>
      {query.data.total > tasks.length && <p role="status" className="mb-2 text-body text-mute">{t("Showing the first {n} of {total} tasks: filter to see the rest.", { n: tasks.length, total: query.data.total })}</p>}
      <p id="timeline-help" className="sr-only">{t("Alt plus left or right arrow moves the task by a day. With Shift too, its end date moves.")}</p>
      <p role="status" className="sr-only">{moving && movingTo && t("{title}: {start} to {end}", { title: moving.title, start: shortDate(movingTo.start, true), end: shortDate(movingTo.end, true) })}</p>
      <div ref={scroller} className="card relative overflow-x-auto" tabIndex={0} aria-label={t("Timeline, scroll horizontally")}>
        <div className="relative" style={{ width: LABEL + width }}>
          {/* header */}
          <div className="sticky top-0 z-20 flex border-b border-line bg-surface" style={{ height: HEAD }}>
            <div className="sticky left-0 z-10 flex items-end border-r border-line bg-surface px-3 pb-2 text-[12px] font-medium text-mute" style={{ width: LABEL, minWidth: LABEL }}>{t("Task")}</div>
            <div className="relative" style={{ width }}>
              {ticks.map((d, i) => {
                const day = parseDay(d);
                const first = day.getDate() === 1 || i === 0;
                const monday = day.getDay() === 1;
                return (
                  <div key={d} className="absolute top-0 h-full" style={{ left: i * dayW, width: dayW }}>
                    {first && <span className="absolute left-1 top-1.5 whitespace-nowrap text-[11.5px] font-medium capitalize">{day.toLocaleDateString(locale(), { month: "short", year: "numeric" })}</span>}
                    {(zoom === "week" || monday) && <span className={clsx("absolute bottom-1.5 left-0 w-full text-center text-[10.5px] tabular", d === today ? "font-semibold text-rose-ink" : "text-dim", zoom === "month" && "w-auto pl-0.5 text-left")}>{day.getDate()}</span>}
                    {(first || (zoom === "week" && monday)) && <span className="absolute bottom-0 left-0 h-2 border-l border-line-strong" />}
                  </div>
                );
              })}
            </div>
          </div>

          {/* rows */}
          <div className="relative">
            <div className="pointer-events-none absolute inset-y-0" style={{ left: LABEL, width }} aria-hidden>
              {zoom === "week" && ticks.map((d, i) => (parseDay(d).getDay() % 6 === 0) && <div key={d} className="absolute inset-y-0 bg-fg/[.025]" style={{ left: i * dayW, width: dayW }} />)}
              <div className="absolute inset-y-0 w-px bg-rose" style={{ left: x(today) + dayW / 2 }} />
            </div>
            {rows.map((r) => r.kind === "project" ? (
              <div key={`p-${r.project?.id ?? "none"}`} className="relative flex border-b border-line bg-fg/[.02]" style={{ height: ROW }}>
                <div className="sticky left-0 z-10 flex items-center border-r border-line bg-surface px-3 text-[13px] font-medium" style={{ width: LABEL, minWidth: LABEL }}>
                  <span className="truncate">{r.project?.title ?? t("No project")}</span>
                </div>
                <div className="relative" style={{ width }}>
                  {r.project?.start_date && r.project.target_date && (
                    <div className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-fg/15" style={{ left: x(r.project.start_date), width: (daysBetween(r.project.start_date, r.project.target_date) + 1) * dayW }}
                      title={`${shortDate(r.project.start_date)} → ${shortDate(r.project.target_date)}`} />
                  )}
                  {r.milestones.map((m) => {
                    const slipped = !m.done && m.due_date < today;
                    return (
                      <span key={m.id} role="img" aria-label={t("Milestone {name}, {date}", { name: m.name, date: shortDate(m.due_date, true) }) + (m.done ? ` (${t("done")})` : slipped ? ` (${t("late")})` : "")}
                        title={`${m.name} · ${shortDate(m.due_date)}`}
                        className={clsx("absolute top-1/2 z-10 size-3 -translate-x-1/2 -translate-y-1/2 rotate-45 border-[1.5px]", m.done ? "border-fg bg-fg" : slipped ? "border-rose bg-rose-soft" : "border-fg bg-surface")}
                        style={{ left: x(m.due_date) + dayW / 2 }} />
                    );
                  })}
                </div>
              </div>
            ) : (
              <div key={r.task.id} className="relative flex border-b border-line last:border-0" style={{ height: ROW }}>
                <div className="sticky left-0 z-10 flex items-center border-r border-line bg-surface pl-6 pr-3" style={{ width: LABEL, minWidth: LABEL }}>
                  <button className={clsx("truncate text-left text-[13px] hover:underline", r.task.status === "done" && "text-mute line-through")} onClick={() => openTask(r.task.id)} tabIndex={-1}>{r.task.title}</button>
                </div>
                <div className="relative" style={{ width }}>
                  {bar(r.task, r.span)}
                </div>
              </div>
            ))}
            <svg className="pointer-events-none absolute top-0 z-[5] overflow-visible" style={{ left: LABEL }} width={width} height={rows.length * ROW} aria-hidden>
              <defs>
                <marker id="pf-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 8 4 0 8z" fill="currentColor" /></marker>
              </defs>
              {arrows.map((a) => <path key={a.key} d={a.path} fill="none" strokeWidth="1.3" markerEnd="url(#pf-arrow)" className={a.late ? "text-rose stroke-rose" : "text-mute stroke-[var(--color-mute)]"} />)}
            </svg>
          </div>
        </div>
      </div>
      <p className="mt-2 text-[12px] text-dim">{t("Arrows link a blocker to the task waiting on it; red means the task starts before its blocker ends.")}</p>
      {confirmDialog}
      <Dialog wide open={!!plan} onClose={() => { setPlan(null); setDraft(null); }} title={t("{n} tasks wait on this one", { n: (plan?.length ?? 1) - 1 })}
        footer={<>
          <Button variant="ghost" onClick={() => { setPlan(null); setDraft(null); }}>{t("Cancel")}</Button>
          <Button variant="ghost" loading={busy} onClick={() => void save(plan!.slice(0, 1))}>{t("Move only this one")}</Button>
          <Button data-autofocus loading={busy} onClick={() => void save(plan!)}>{t("Move all {n}", { n: plan?.length ?? 0 })}</Button>
        </>}>
        <p className="mb-3 text-mute">{t("They would start before it ends, so they move to the next working day and keep their length.")}</p>
        <table className="w-full text-body">
          <thead className="text-left text-small text-mute"><tr><th scope="col" className="py-1 font-medium">{t("Task")}</th><th scope="col" className="py-1 font-medium">{t("Now")}</th><th scope="col" className="py-1 font-medium">{t("After")}</th></tr></thead>
          <tbody>{plan?.map((m) => <tr key={m.id} className="border-t border-line"><th scope="row" className="py-1.5 pr-3 text-left font-medium">{m.title}</th><td className="whitespace-nowrap py-1.5 pr-3 text-mute">{dates(m.old_start, m.old_due)}</td><td className="whitespace-nowrap py-1.5">{dates(m.start, m.due)}</td></tr>)}</tbody>
        </table>
      </Dialog>
    </div>
  );
}
const dates = (a: string | null, b: string | null) => (a && b && a !== b ? `${shortDate(a)} → ${shortDate(b)}` : shortDate((b ?? a)!));
