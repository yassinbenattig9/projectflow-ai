/** Month grid by due date. Drag a task to another day, or focus it and use Alt + arrow keys, to reschedule. */
import clsx from "clsx";
import { useEffect, useMemo, useState, type DragEvent, type KeyboardEvent } from "react";
import { QueryError } from "../../components/ui";
import { PRIORITY } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { isOverdue, useOpenTask, useTaskEdit, useTaskPage, type PageTask } from "./data";
import { useTaskFilters } from "./Filters";
import { ChevronLeft, ChevronRight } from "./icons";
import { addDays, daysBetween, monthGrid, parseDay, todayIso } from "./lib";

export function CalendarView() {
  const me = useMe();
  const openTask = useOpenTask();
  const edit = useTaskEdit(me.orgId);
  const { filters } = useTaskFilters(undefined, ["due", "from", "to"]);
  const today = todayIso();
  const [cursor, setCursor] = useState(() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() }; });
  const days = useMemo(() => monthGrid(cursor.y, cursor.m), [cursor]);
  const month = useTaskPage(me.orgId, { filters: { ...filters, due: "range", from: days[0], to: days[41] }, sort: "due", limit: 1000 });
  const undated = useTaskPage(me.orgId, { filters: { ...filters, due: "none", open: "true" }, sort: "priority", limit: 50 });
  const dated = useMemo(() => month.data?.groups[0]?.tasks ?? [], [month.data]);
  const unscheduled = undated.data?.groups[0]?.tasks ?? [];
  const tasks = [...dated, ...unscheduled];
  const byDay = useMemo(() => {
    const m = new Map<string, PageTask[]>();
    for (const x of dated) if (x.due_date) m.set(x.due_date, [...(m.get(x.due_date) ?? []), x]);
    for (const list of m.values()) list.sort((a, b) => (a.status === "done" ? 1 : 0) - (b.status === "done" ? 1 : 0) || PRIORITY[b.priority].weight - PRIORITY[a.priority].weight);
    return m;
  }, [dated]);
  const canEdit = (x: PageTask) => me.isStaff || x.created_by === me.id;
  const [over, setOver] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);

  // keep keyboard focus on a task after it moves to another cell
  useEffect(() => {
    if (!focusId) return;
    document.querySelector<HTMLElement>(`[data-chip="${focusId}"]`)?.focus();
  }, [dated, focusId, cursor]);

  const reschedule = (x: PageTask, day: string) => {
    if (x.due_date === day) return;
    // move the whole span so a start date never ends up after the due date
    const shift = x.due_date ? daysBetween(x.due_date, day) : 0;
    const start = x.start_date ? (x.due_date ? addDays(x.start_date, shift) : x.start_date > day ? day : x.start_date) : null;
    void edit([x], { due_date: day, start_date: start }, t("“{title}” moved to {day}", { title: x.title, day: parseDay(day).toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" }) }));
  };
  const onDrop = (e: DragEvent, day: string) => {
    e.preventDefault(); setOver(null);
    const x = tasks.find((k) => k.id === e.dataTransfer.getData("text/x-task"));
    if (x && canEdit(x)) reschedule(x, day);
  };
  const onChipKey = (e: KeyboardEvent, x: PageTask) => {
    if (!e.altKey || !x.due_date || !canEdit(x)) return;
    const d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!d) return;
    e.preventDefault();
    const next = addDays(x.due_date, d);
    const n = parseDay(next);
    if (n.getMonth() !== cursor.m || n.getFullYear() !== cursor.y) setCursor({ y: n.getFullYear(), m: n.getMonth() });
    setFocusId(x.id);
    reschedule(x, next);
  };
  const go = (d: number) => setCursor((c) => { const n = new Date(c.y, c.m + d, 1); return { y: n.getFullYear(), m: n.getMonth() }; });
  const title = new Date(cursor.y, cursor.m, 1).toLocaleDateString(locale(), { month: "long", year: "numeric" });

  const chip = (x: PageTask, compact = false) => (
    <button key={x.id} data-chip={x.id} type="button" draggable={canEdit(x)} onClick={() => openTask(x.id)} onKeyDown={(e) => onChipKey(e, x)}
      onDragStart={(e) => { e.dataTransfer.setData("text/x-task", x.id); e.dataTransfer.effectAllowed = "move"; }}
      aria-keyshortcuts={canEdit(x) ? "Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown" : undefined}
      aria-describedby={canEdit(x) ? "calendar-help" : undefined}
      title={x.title}
      className={clsx("flex w-full items-start gap-1.5 rounded-md border border-line bg-surface px-1.5 py-1 text-left text-[12px] leading-tight hover:border-line-strong",
        canEdit(x) && "cursor-grab active:cursor-grabbing", x.status === "done" && "text-mute line-through", compact && "max-w-full")}>
      <span className="mt-[5px] size-1.5 shrink-0 rounded-full" style={{ background: isOverdue(x, today) ? "var(--color-dot-blocked)" : PRIORITY[x.priority].tone }} aria-hidden />
      <span className="line-clamp-2 min-w-0 break-words">{x.title}</span>
      {isOverdue(x, today) && <span className="sr-only">({t("Overdue")})</span>}
    </button>
  );

  if (month.isError && !month.data) return <QueryError error={month.error} onRetry={() => month.refetch()} />;
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_240px]">
      <div className="min-w-0">
        <div className="mb-3 flex items-center gap-2">
          <h2 className="mr-auto text-[18px] font-medium capitalize tracking-[-0.02em]" aria-live="polite">{title}</h2>
          <button className="btn btn-ghost btn-sm" onClick={() => setCursor({ y: new Date().getFullYear(), m: new Date().getMonth() })}>{t("Today")}</button>
          <button className="btn btn-quiet btn-sm !px-2" onClick={() => go(-1)} aria-label={t("Previous month")}><ChevronLeft size={16} /></button>
          <button className="btn btn-quiet btn-sm !px-2" onClick={() => go(1)} aria-label={t("Next month")}><ChevronRight size={16} /></button>
        </div>
        <p id="calendar-help" className="sr-only">{t("Alt plus left or right arrow moves the task by a day, Alt plus up or down by a week.")}</p>
        {(month.data?.total ?? 0) > dated.length && <p role="status" className="mb-2 text-body text-mute">{t("Showing the first {n} of {total} tasks: filter to see the rest.", { n: dated.length, total: month.data!.total })}</p>}
        <div aria-busy={!month.data} className="relative overflow-x-auto rounded-2xl border border-line bg-surface">
          <div className="grid min-w-[720px] grid-cols-7" role="grid" aria-label={title}>
            <div role="row" className="contents">
              {days.slice(0, 7).map((d) => (
                <div key={d} role="columnheader" className="border-b border-line px-2 py-2 text-[12px] font-medium capitalize text-mute">
                  {parseDay(d).toLocaleDateString(locale(), { weekday: "short" })}
                </div>
              ))}
            </div>
            {Array.from({ length: 6 }, (_, w) => (
              <div key={w} role="row" className="contents">
                {days.slice(w * 7, w * 7 + 7).map((d, i) => {
                  const inMonth = parseDay(d).getMonth() === cursor.m;
                  const list = byDay.get(d) ?? [];
                  return (
                    <div key={d} role="gridcell" aria-label={parseDay(d).toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" })}
                      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (over !== d) setOver(d); }}
                      onDragLeave={() => setOver((o) => (o === d ? null : o))} onDrop={(e) => onDrop(e, d)}
                      className={clsx("min-h-[112px] border-line p-1.5", i < 6 && "border-r", w < 5 && "border-b", !inMonth && "bg-fg/[.02]", i >= 5 && inMonth && "bg-fg/[.015]",
                        over === d && "!bg-rose-soft")}>
                      <div className="mb-1 flex justify-end">
                        <span className={clsx("grid size-6 place-items-center rounded-full text-[12px] tabular", d === today ? "bg-rose-solid font-semibold text-white" : inMonth ? "text-fg" : "text-dim")}>
                          {parseDay(d).getDate()}
                        </span>
                      </div>
                      <div className="flex max-h-[132px] flex-col gap-1 overflow-y-auto">{list.map((x) => chip(x))}</div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
        {(me.isStaff || tasks.some(canEdit)) && <p className="mt-2 text-[12px] text-dim" aria-hidden>{t("Drag a task to another day, or focus it and press Alt + arrow keys.")}</p>}
      </div>
      <aside aria-label={t("Unscheduled")} className="min-w-0">
        <h3 className="mb-2 flex items-center gap-2 text-[14px] font-medium">{t("Unscheduled")}<span className="tabular text-mute">{undated.data?.total ?? ""}</span></h3>
        {unscheduled.some(canEdit) && <p className="mb-3 text-[12px] text-mute">{t("Drag onto a day to set the due date, or open a task to pick one.")}</p>}
        <div className="flex max-h-[520px] flex-col gap-1 overflow-y-auto">
          {unscheduled.map((x) => chip(x, true))}
          {undated.data?.total === 0 && <p className="rounded-xl border border-dashed border-line-strong px-3 py-6 text-center text-[12.5px] text-mute">{t("Every open task has a date.")}</p>}
        </div>
        {/* unscheduled chips have no Alt+arrow move (no date to move from): the drawer's due date field covers keyboard users */}
      </aside>
    </div>
  );
}
