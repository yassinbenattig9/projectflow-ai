/** Gantt-style timeline: task bars from start to due per project, milestones as diamonds, dependency arrows, today line. */
import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { COLUMNS } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { isOverdue, useDeps, useMilestones, useOpenTask, useProjectsLite, type Milestone, type ProjectLite, type WorkTask } from "./data";
import { addDays, barSpan, daysBetween, parseDay, todayIso } from "./lib";
import { Segmented, shortDate } from "./ui";

const ROW = 36, HEAD = 44, LABEL = 232;
type Row = { kind: "project"; project: ProjectLite | null; milestones: Milestone[] } | { kind: "task"; task: WorkTask; span: { start: string; end: string } };

export function TimelineView({ tasks, projectId }: { tasks: WorkTask[]; projectId?: string }) {
  const me = useMe();
  const openTask = useOpenTask();
  const { data: projects = [] } = useProjectsLite(me.orgId);
  const { data: allMilestones = [] } = useMilestones(me.orgId);
  const { data: deps = [] } = useDeps(me.orgId);
  const [zoom, setZoom] = useState<"week" | "month">("week");
  const dayW = zoom === "week" ? 34 : 9;
  const today = todayIso();
  const scroller = useRef<HTMLDivElement>(null);

  const { rows, start, days, undated } = useMemo(() => {
    const dated = tasks.map((x) => ({ x, span: barSpan(x) })).filter((r): r is { x: WorkTask; span: { start: string; end: string } } => !!r.span);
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
    return { rows, start, days: Math.min(daysBetween(start, end) + 1, 731), undated: tasks.length - dated.length };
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

  if (!rows.length) {
    return <p className="card px-6 py-14 text-center text-[13.5px] text-mute">{undated ? t("None of these tasks has a start or due date yet. Add dates to see them on the timeline.") : t("No tasks here yet.")}</p>;
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Segmented label={t("Zoom")} value={zoom} onChange={setZoom} options={[{ id: "week", label: t("Weeks") }, { id: "month", label: t("Months") }]} />
        <span className="flex items-center gap-3 text-[12px] text-mute" aria-hidden>
          {COLUMNS.map((c) => <span key={c.id} className="flex items-center gap-1"><span className="h-2 w-3.5 rounded-sm" style={{ background: c.tone }} />{c.label}</span>)}
          <span className="flex items-center gap-1"><span className="size-2 rotate-45 border border-fg" />{t("Milestone")}</span>
        </span>
        {undated > 0 && <span className="ml-auto text-[12px] text-dim">{t("{n} tasks without dates are not shown", { n: undated })}</span>}
      </div>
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
                  <button onClick={() => openTask(r.task.id)}
                    aria-label={t("{title}: {start} to {end}", { title: r.task.title, start: shortDate(r.span.start, true), end: shortDate(r.span.end, true) }) + (isOverdue(r.task, today) ? ` (${t("Overdue")})` : "")}
                    className={clsx("absolute top-1/2 h-5 -translate-y-1/2 rounded-md outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-rose focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
                      r.task.status === "done" && "opacity-50", isOverdue(r.task, today) && "ring-2 ring-rose ring-offset-1 ring-offset-surface")}
                    style={{ left: x(r.span.start) + 1, width: Math.max(dayW - 2, (daysBetween(r.span.start, r.span.end) + 1) * dayW - 2), background: COLUMNS.find((c) => c.id === r.task.status)!.tone }} />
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
    </div>
  );
}
