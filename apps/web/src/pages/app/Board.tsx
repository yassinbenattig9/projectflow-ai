import {
  DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, closestCorners, useDroppable, useSensor, useSensors,
  type DragEndEvent, type DragOverEvent, type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import clsx from "clsx";
import { useMemo, useState, type FormEvent, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { ArrowUpRight, Plus } from "../../components/icons";
import { Menu, Page, PageHeader, PriorityTag, QueryError, Segmented } from "../../components/ui";
import { COLUMNS, PRIORITY, usePeople, type Person } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import type { TaskStatus } from "../../lib/types";
import { useAddTask, useLabels, useOpenTask, useTaskEdit, useTaskPage, type Label, type PageTask } from "../../features/work/data";
import { DisplayMenu, FilterBar, ViewSwitch, useTaskFilters } from "../../features/work/Filters";
import { patchPage, rankBetween, todayIso } from "../../features/work/lib";
import { ViewsMenu, useDefaultView } from "../../features/work/SavedViews";
import { NoTasks, usePhone } from "../../features/work/states";
import { TaskDrawerHost } from "../../features/work/TaskDrawer";
import { Assignees, DueTag, LabelChip, TaskMarks } from "../../features/work/ui";

export { rankBetween };

type Board = Record<TaskStatus, { tasks: PageTask[]; count: number }>;

const STEP = 50; // cards a column shows at first, and adds each time
/** Rank of a card dropped on a column itself, or added to it: after the last card on screen, before the ones not shown yet. */
export const tailRank = (col: { rank: number }[], shown: number) => {
  const i = Math.min(shown, col.length);
  return rankBetween(col[i - 1]?.rank, col[i]?.rank);
};

function Card({ task, people, labels, overlay }: { task: PageTask; people?: Map<string, Person>; labels?: Map<string, Label>; overlay?: boolean }) {
  const overdue = !!task.due_date && task.status !== "done" && task.due_date < todayIso();
  const tags = (task.task_labels ?? []).map((l) => labels?.get(l.label_id)).filter((l): l is Label => !!l);
  return (
    <div className={clsx("card p-3 transition-colors hover:border-line-strong", overlay && "shadow-dialog",
      task.priority === "critical" && task.status !== "done" && "shadow-[inset_3px_0_0_var(--color-dot-blocked)]")}>
      {tags.length > 0 && <div className="mb-1.5 flex flex-wrap gap-1 pr-8">{tags.slice(0, 3).map((l) => <LabelChip key={l.id} label={l} />)}{tags.length > 3 && <span className="text-micro text-mute">+{tags.length - 3}</span>}</div>}
      {task.parent && <p className="truncate pr-8 text-small text-mute">{task.parent} ›</p>}
      <p className="break-words pr-8 text-[14px] leading-snug">{task.title}</p>
      <div className="mt-2 flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1 text-small">
        <PriorityTag priority={task.priority} />
        <TaskMarks task={task} />
        <DueTag due={task.due_date} overdue={overdue} />
        {task.estimate_points != null && <span className="text-mute tabular">{t("{n} pts", { n: task.estimate_points })}</span>}
        <span className="ml-auto"><Assignees ids={task.task_assignees?.map((a) => a.user_id) ?? []} people={people} /></span>
      </div>
    </div>
  );
}

function SortableCard({ task, people, labels, locked, onOpen, onMove }: { task: PageTask; people?: Map<string, Person>; labels?: Map<string, Label>; locked: boolean; onOpen: () => void; onMove: (to: TaskStatus) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id, data: { status: task.status }, disabled: locked });
  return (
    // a swipe scrolls: only a long press (TouchSensor) picks the card up, so the browser keeps its own touch handling
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={clsx("relative list-none", isDragging && "opacity-30")}>
      <div {...attributes} {...listeners} onClick={onOpen} onKeyDown={(e) => { listeners?.onKeyDown?.(e); if (e.key === "Enter" && !e.defaultPrevented) onOpen(); }}
        className={clsx(locked ? "cursor-pointer" : "cursor-grab active:cursor-grabbing", "touch-manipulation select-none rounded-xl outline-none [-webkit-touch-callout:none] focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-paper")}
        aria-roledescription={locked ? undefined : t("Draggable task")} aria-label={t("{title}, {p} priority", { title: task.title, p: PRIORITY[task.priority].label }) + (task.blocked ? `, ${t("Blocked")}` : "")}
        aria-describedby={locked ? undefined : "board-help"}>
        <Card task={task} people={people} labels={labels} />
      </div>
      {!locked && (
        <div className="absolute right-1 top-1">
          <Menu label={t("Move “{title}” to…", { title: task.title })} align="end" className="btn btn-quiet btn-icon btn-sm" button={<ArrowUpRight size={14} />}
            items={COLUMNS.filter((c) => c.id !== task.status).map((c) => ({ id: c.id, label: t("Move to {x}", { x: c.label }), icon: <span className="size-2 rounded-full" style={{ background: c.tone }} /> }))}
            onSelect={(s) => onMove(s as TaskStatus)} />
        </div>
      )}
    </li>
  );
}

function Column({ id, label, tone, tasks: all, count, shown, onMore, people, labels, canAdd, onAdd, canMove, onOpen, onMove }: {
  id: TaskStatus; label: string; tone: string; tasks: PageTask[]; count: number; shown: number; onMore: () => void; people?: Map<string, Person>; labels?: Map<string, Label>; canAdd: boolean;
  onAdd: (title: string, status: TaskStatus) => void; canMove: (t: PageTask) => boolean; onOpen: (id: string) => void; onMove: (task: PageTask, to: TaskStatus) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id, data: { status: id } });
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const submit = (e: FormEvent) => { e.preventDefault(); if (title.trim()) { onAdd(title.trim(), id); setTitle(""); } };
  const tasks = all.slice(0, shown), hidden = count - tasks.length;
  const more = (e: MouseEvent<HTMLElement>) => {
    const list = e.currentTarget.previousElementSibling!;
    flushSync(onMore);
    (list.lastElementChild?.firstElementChild as HTMLElement | undefined)?.focus({ preventScroll: true }); // the new cards come after this one
  };
  return (
    <section aria-label={label} className={clsx("flex min-h-[320px] min-w-0 flex-col rounded-xl border border-transparent bg-fg/[.03] p-2 transition-colors", isOver && "!border-line-strong")}>
      <header className="mb-2 flex min-h-8 items-center gap-2 px-1.5 text-body">
        <span className="size-2 rounded-full" style={{ background: tone }} />
        <h2 className="font-medium">{label}</h2>
        <span className="tabular text-mute">{count}</span>
        {canAdd && <button className="btn btn-quiet btn-icon btn-sm ml-auto" onClick={() => setAdding(true)} aria-label={t("Add task to {x}", { x: label })}><Plus size={14} /></button>}
      </header>
      {adding && (
        <form onSubmit={submit} className="mb-2">
          <input autoFocus className="field" aria-label={t("New task title")} placeholder={t("Task title, then Enter")} value={title} maxLength={200}
            onChange={(e) => setTitle(e.target.value)} onBlur={() => !title && setAdding(false)} onKeyDown={(e) => e.key === "Escape" && setAdding(false)} />
        </form>
      )}
      <SortableContext id={id} items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <ul ref={setNodeRef} className="flex flex-1 flex-col gap-2">
          {tasks.map((t) => <SortableCard key={t.id} task={t} people={people} labels={labels} locked={!canMove(t)} onOpen={() => onOpen(t.id)} onMove={(to) => onMove(t, to)} />)}
          {tasks.length === 0 && !adding && <li className="grid min-h-20 flex-1 place-items-center rounded-xl border border-dashed border-line-strong text-body text-mute">{t("No tasks here.")}</li>}
        </ul>
      </SortableContext>
      {hidden > 0 && <button type="button" className="btn btn-quiet btn-sm mt-2 w-full" onClick={more}>{t("Show {n} more of {total}", { n: Math.min(STEP, hidden), total: hidden })}<span className="sr-only">{label}</span></button>}
    </section>
  );
}

/** Kanban over the filtered tasks. New tasks go to `projectId` when set. The server sends each column's count and its first cards. */
export function TaskBoard({ projectId }: { projectId?: string }) {
  const me = useMe();
  const openTask = useOpenTask();
  const phone = usePhone();
  const { data: people } = usePeople(me.orgId);
  const { data: labelList } = useLabels(me.orgId);
  const labels = useMemo(() => new Map((labelList ?? []).map((l) => [l.id, l])), [labelList]);
  const { filters, active: filtered, clear } = useTaskFilters(projectId, ["status"]);
  const [shown, setShown] = useState<Record<TaskStatus, number>>({ todo: STEP, in_progress: STEP, blocked: STEP, done: STEP });
  const showMore = (col: TaskStatus, n: number) => setShown((s) => ({ ...s, [col]: s[col] + n }));
  // one more than shown: a card dropped at the end is ranked before the first hidden one
  const query = useTaskPage(me.orgId, { filters, group: "status", limit: STEP + 1, more: Object.fromEntries(COLUMNS.filter((c) => shown[c.id] !== STEP).map((c) => [c.id, shown[c.id] + 1])) });
  const edit = useTaskEdit(me.orgId);
  const add = useAddTask(me.orgId);

  const [active, setActive] = useState<PageTask | null>(null);
  const [drag, setDrag] = useState<{ status: TaskStatus; rank: number } | null>(null); // where the dragged card is now; saved on drop
  const [tab, setTab] = useState<TaskStatus>("todo"); // phones show one column at a time

  const board = useMemo(() => {
    const page = active && drag && query.data ? patchPage(query.data, [active.id], drag, "status", true) : query.data;
    return Object.fromEntries(COLUMNS.map((c) => { const g = page?.groups.find((x) => x.key === c.id); return [c.id, { tasks: g?.tasks ?? [], count: g?.count ?? 0 }]; })) as Board;
  }, [query.data, active, drag]);

  // Space picks up and drops a card; Enter opens it. A finger must rest 250 ms first: until then the page scrolls.
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 5 } }), useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space"] } }));
  const findCol = (id: string): TaskStatus | undefined => COLUMNS.find((c) => c.id === id || board[c.id].tasks.some((t) => t.id === id))?.id;
  const columnName = (s: TaskStatus) => COLUMNS.find((c) => c.id === s)!.label;
  const place = (task: PageTask, to: { status: TaskStatus; rank: number }) => void edit([task], to, task.status === to.status ? t("Order changed") : t("Moved to {x}", { x: columnName(to.status) }));

  const onStart = (e: DragStartEvent) => { setActive(COLUMNS.flatMap((c) => board[c.id].tasks).find((t) => t.id === e.active.id) ?? null); setDrag(null); };
  const onOver = ({ active: a, over }: DragOverEvent) => {
    if (!over) return;
    const from = findCol(String(a.id)), to = findCol(String(over.id));
    if (!from || !to || from === to) return;
    // hop columns: land at the hovered card (or the end) so the drop position is meaningful
    const target = board[to].tasks;
    const idx = target.findIndex((t) => t.id === over.id);
    setDrag({ status: to, rank: idx < 0 ? tailRank(target, shown[to]) : rankBetween(target[idx - 1]?.rank, target[idx]?.rank) });
  };
  const stop = () => { setActive(null); setDrag(null); };
  const onEnd = ({ active: a, over }: DragEndEvent) => {
    const col = findCol(String(a.id));
    if (over && col && active) {
      const list = [...board[col].tasks];
      const from = list.findIndex((t) => t.id === a.id);
      let to = list.findIndex((t) => t.id === over.id);
      if (to < 0) to = from;
      const [item] = list.splice(from, 1);
      list.splice(to, 0, item!);
      const rank = to === from ? item!.rank : rankBetween(list[to - 1]?.rank, list[to + 1]?.rank);
      if (active.status !== col || active.rank !== rank) place(active, { status: col, rank });
    }
    stop();
  };

  if (!query.data) return query.isError ? <QueryError error={query.error} onRetry={() => query.refetch()} />
    : <div role="status" aria-label={t("Loading")} className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">{COLUMNS.map((c) => <div key={c.id} className="skeleton h-[420px]" />)}</div>;
  if (query.data.total === 0) return <NoTasks filtered={filtered} onClear={clear} projectId={projectId} />;
  return (
    <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onStart} onDragOver={onOver} onDragEnd={onEnd} onDragCancel={stop}>
      <p id="board-help" className="sr-only">{t("Press Enter to open the task. Press Space to pick it up, the arrow keys to move it, and Space again to drop it.")}</p>
      {phone && (
        <div className="-mx-4 mb-3 overflow-x-auto px-4 [scrollbar-width:none]">
          <Segmented label={t("Column")} value={tab} onChange={setTab} options={COLUMNS.map((c) => ({ id: c.id, label: c.label, count: board[c.id].count }))} />
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {COLUMNS.filter((c) => !phone || c.id === tab).map((c) => <Column key={c.id} {...c} {...board[c.id]} shown={shown[c.id]} onMore={() => showMore(c.id, STEP)} people={people} labels={labels} canAdd={me.isStaff} canMove={(t) => me.isStaff || t.created_by === me.id}
          onAdd={(title, status) => add.mutate({ title, status, project_id: projectId ?? null, assignee: me.id, rank: tailRank(board[status].tasks, shown[status]) }, { onSuccess: () => showMore(status, 1) })}
          onOpen={openTask} onMove={(task, to) => place(task, { status: to, rank: tailRank(board[to].tasks, shown[to]) })} />)}
      </div>
      <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.16,1,0.3,1)" }}>{active && <Card task={active} people={people} labels={labels} overlay />}</DragOverlay>
    </DndContext>
  );
}

export default function BoardPage() {
  useDefaultView();
  return (
    <Page wide>
      <PageHeader title={t("Board")} tabs={<ViewSwitch />} actions={<ViewsMenu />} />
      <FilterBar hide={["status"]}><DisplayMenu list={false} /></FilterBar>
      <TaskBoard />
      <TaskDrawerHost />
    </Page>
  );
}
