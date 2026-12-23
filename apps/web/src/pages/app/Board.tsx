import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCorners, useDroppable, useSensor, useSensors,
  type DragEndEvent, type DragOverEvent, type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useMemo, useState, type FormEvent } from "react";
import { Plus } from "../../components/icons";
import { Empty, Page, PageHeader, PriorityTag, QueryError, useToast } from "../../components/ui";
import { COLUMNS, PRIORITY, usePeople, type Person } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import type { TaskStatus } from "../../lib/types";
import { useDeps, useLabels, useOpenTask, useTasks, type Label, type WorkTask } from "../../features/work/data";
import { FilterBar, ViewSwitch, useFilters } from "../../features/work/Filters";
import { CheckSquare } from "../../features/work/icons";
import { applyFilters, blockedIds, progress, rankBetween, todayIso } from "../../features/work/lib";
import { BlockedTag } from "../../features/work/ListView";
import { TaskDrawerHost } from "../../features/work/TaskDrawer";
import { Assignees, DueTag, LabelChip } from "../../features/work/ui";

export { rankBetween };

type Board = Record<TaskStatus, WorkTask[]>;

function group(tasks: WorkTask[]): Board {
  const b: Board = { todo: [], in_progress: [], blocked: [], done: [] };
  for (const t of tasks) b[t.status].push(t);
  // rank is the only order, so what you see is exactly what a drop computes against
  for (const k of Object.keys(b) as TaskStatus[]) b[k].sort((x, y) => x.rank - y.rank);
  return b;
}

function Card({ task, people, labels, overlay, blocked }: { task: WorkTask; people?: Map<string, Person>; labels?: Map<string, Label>; overlay?: boolean; blocked?: boolean }) {
  const today = todayIso();
  const overdue = !!task.due_date && task.status !== "done" && task.due_date < today;
  const check = progress(task.task_checklist_items);
  const tags = (task.task_labels ?? []).map((l) => labels?.get(l.label_id)).filter((l): l is Label => !!l);
  return (
    <div className={clsx("card !rounded-xl p-3.5 transition-shadow hover:border-line-strong", overlay && "rotate-[1.5deg] shadow-[0_20px_50px_-20px_rgb(14_26_43/.5)]",
      task.priority === "critical" && task.status !== "done" && "shadow-[inset_3px_0_0_#ff4f6d]")}>
      {tags.length > 0 && <div className="mb-2 flex flex-wrap gap-1">{tags.slice(0, 3).map((l) => <LabelChip key={l.id} label={l} />)}{tags.length > 3 && <span className="text-[11px] text-dim">+{tags.length - 3}</span>}</div>}
      <p className="text-[14.5px] leading-snug">{task.title}</p>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px]">
        <PriorityTag priority={task.priority} />
        {blocked && <BlockedTag />}
        <DueTag due={task.due_date} overdue={overdue} />
        {check.total > 0 && (
          <span className={clsx("flex items-center gap-1 tabular", check.done === check.total ? "text-ok" : "text-mute")} title={t("Checklist")}>
            <CheckSquare size={12} /> {check.done}/{check.total}
          </span>
        )}
        {task.estimate_hours != null && <span className="text-mute tabular">{task.estimate_hours}h</span>}
        <span className="ml-auto"><Assignees ids={task.task_assignees?.map((a) => a.user_id) ?? []} people={people} /></span>
      </div>
    </div>
  );
}

function SortableCard({ task, people, labels, locked, blocked, onOpen }: { task: WorkTask; people?: Map<string, Person>; labels?: Map<string, Label>; locked: boolean; blocked: boolean; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id, data: { status: task.status }, disabled: locked });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} {...attributes} {...listeners}
      onClick={onOpen} onKeyDown={(e) => { listeners?.onKeyDown?.(e); if (e.key === "Enter" && !e.defaultPrevented) onOpen(); }}
      className={clsx(locked ? "cursor-pointer" : "cursor-grab active:cursor-grabbing", "touch-none list-none rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-rose focus-visible:ring-offset-2", isDragging && "opacity-30")}
      aria-roledescription={locked ? undefined : t("Draggable task")} aria-label={t("{title}, {p} priority", { title: task.title, p: PRIORITY[task.priority].label }) + (blocked ? `, ${t("Blocked")}` : "")}
      aria-describedby={locked ? undefined : "board-help"}>
      <Card task={task} people={people} labels={labels} blocked={blocked} />
    </li>
  );
}

function Column({ id, label, tone, tasks, people, labels, blocked, canAdd, onAdd, canMove, onOpen }: {
  id: TaskStatus; label: string; tone: string; tasks: WorkTask[]; people?: Map<string, Person>; labels?: Map<string, Label>; blocked: Set<string>; canAdd: boolean;
  onAdd: (title: string, status: TaskStatus) => void; canMove: (t: WorkTask) => boolean; onOpen: (id: string) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id, data: { status: id } });
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const submit = (e: FormEvent) => { e.preventDefault(); if (title.trim()) { onAdd(title.trim(), id); setTitle(""); } };
  return (
    <section aria-label={label} className={clsx("flex min-h-[420px] flex-col rounded-2xl border border-transparent p-2.5 transition-colors", id === "done" ? "navy" : "bg-fg/[.03]", isOver && "!border-line-strong")}>
      <header className="mb-3 flex items-center gap-2 px-1.5 pt-1 text-[14px]">
        <span className="size-2 rounded-full" style={{ background: tone }} />
        <span className="font-medium">{label}</span>
        <span className="tabular text-mute">{tasks.length}</span>
        {canAdd && <button className="ml-auto rounded-md p-1 text-mute hover:bg-fg/10 hover:text-fg" onClick={() => setAdding(true)} aria-label={t("Add task to {x}", { x: label })}><Plus size={14} /></button>}
      </header>
      <SortableContext id={id} items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <ul ref={setNodeRef} className="flex flex-1 flex-col gap-2">
          {tasks.map((t) => <SortableCard key={t.id} task={t} people={people} labels={labels} locked={!canMove(t)} blocked={blocked.has(t.id)} onOpen={() => onOpen(t.id)} />)}
          {tasks.length === 0 && !adding && <li className="grid flex-1 place-items-center rounded-xl border border-dashed border-line-strong text-[13px] text-mute">{t("Drop tasks here")}</li>}
        </ul>
      </SortableContext>
      {adding && (
        <form onSubmit={submit} className="mt-2">
          <input autoFocus className="field text-[13px]" aria-label={t("New task title")} placeholder={t("Task title, then Enter")} value={title} maxLength={200}
            onChange={(e) => setTitle(e.target.value)} onBlur={() => !title && setAdding(false)} onKeyDown={(e) => e.key === "Escape" && setAdding(false)} />
        </form>
      )}
    </section>
  );
}

/** Kanban over the given (already filtered) tasks. New tasks go to `projectId` when set. */
export function TaskBoard({ tasks, projectId, loading }: { tasks: WorkTask[]; projectId?: string; loading?: boolean }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const openTask = useOpenTask();
  const { data: people } = usePeople(me.orgId);
  const { data: labelList } = useLabels(me.orgId);
  const labels = useMemo(() => new Map((labelList ?? []).map((l) => [l.id, l])), [labelList]);
  const key = ["tasks", me.orgId];
  const { data: all } = useTasks(me.orgId);
  const { data: deps = [] } = useDeps(me.orgId);
  const blocked = useMemo(() => blockedIds(deps, all ?? tasks), [deps, all, tasks]);

  // The query cache is the single source of truth; drags edit it optimistically.
  const board = useMemo(() => group(tasks), [tasks]);
  const [active, setActive] = useState<WorkTask | null>(null);
  const patchCache = (id: string, values: Partial<WorkTask>) => qc.setQueryData<WorkTask[]>(key, (old) => old?.map((t) => (t.id === id ? { ...t, ...values } : t)));

  // Space picks up and drops a card; Enter opens it.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space"] } }));
  const findCol = (id: string): TaskStatus | undefined =>
    (Object.keys(board) as TaskStatus[]).find((k) => k === id || board[k].some((t) => t.id === id));

  const move = useMutation({
    mutationFn: async ({ id, status, rank }: { id: string; status: TaskStatus; rank: number }) => {
      // RLS hides rows you can't edit: PostgREST then answers 200 with no rows, not an error
      const { data, error } = await supabase.from("tasks").update({ status, rank }).eq("id", id).select("id");
      if (error) throw new Error(errorText(error));
      if (!data.length) throw new Error(t("You can't move this task"));
    },
    onMutate: () => qc.cancelQueries({ queryKey: key }),
    onError: (e) => toast(e.message, "bad"),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });

  const add = useMutation({
    mutationFn: async ({ title, status }: { title: string; status: TaskStatus }) => {
      const col = board[status];
      const { data, error } = await supabase.from("tasks").insert({ org_id: me.orgId, project_id: projectId ?? null, title, status, created_by: me.id, rank: rankBetween(col.at(-1)?.rank) }).select("id").single();
      if (error) throw new Error(errorText(error));
      const { error: assignError } = await supabase.from("task_assignees").insert({ task_id: data.id, user_id: me.id });
      if (assignError) throw new Error(errorText(assignError));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
    onError: (e) => toast(e.message, "bad"),
  });

  const onStart = (e: DragStartEvent) => setActive(tasks.find((t) => t.id === e.active.id) ?? null);

  const onOver = ({ active: a, over }: DragOverEvent) => {
    if (!over) return;
    const from = findCol(String(a.id)), to = findCol(String(over.id));
    if (!from || !to || from === to) return;
    // hop columns: land at the hovered card (or the end) so the drop position is meaningful
    const target = board[to];
    const idx = target.findIndex((t) => t.id === over.id);
    const rank = idx < 0 ? rankBetween(target.at(-1)?.rank) : rankBetween(target[idx - 1]?.rank, target[idx]?.rank);
    patchCache(String(a.id), { status: to, rank });
  };

  const onEnd = ({ active: a, over }: DragEndEvent) => {
    setActive(null);
    if (!over) return;
    const col = findCol(String(a.id));
    if (!col) return;
    const list = [...board[col]];
    const from = list.findIndex((t) => t.id === a.id);
    let to = list.findIndex((t) => t.id === over.id);
    if (to < 0) to = from;
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item!);
    const rank = to === from && from >= 0 ? item!.rank : rankBetween(list[to - 1]?.rank, list[to + 1]?.rank);
    patchCache(String(a.id), { status: col, rank });
    if (active && (active.status !== col || active.rank !== rank)) move.mutate({ id: String(a.id), status: col, rank });
  };

  if (loading) return <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">{COLUMNS.map((c) => <div key={c.id} className="skeleton h-[420px]" />)}</div>;
  return (
    <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onStart} onDragOver={onOver} onDragEnd={onEnd} onDragCancel={() => { setActive(null); qc.invalidateQueries({ queryKey: key }); }}>
      <p id="board-help" className="sr-only">{t("Press Enter to open the task. Press Space to pick it up, the arrow keys to move it, and Space again to drop it.")}</p>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {COLUMNS.map((c) => <Column key={c.id} {...c} tasks={board[c.id]} people={people} labels={labels} blocked={blocked} canAdd={me.isStaff} canMove={(t) => me.isStaff || t.created_by === me.id}
          onAdd={(title, status) => add.mutate({ title, status })} onOpen={openTask} />)}
      </div>
      <DragOverlay dropAnimation={{ duration: 220, easing: "cubic-bezier(0.16,1,0.3,1)" }}>{active && <Card task={active} people={people} labels={labels} overlay />}</DragOverlay>
    </DndContext>
  );
}

export default function BoardPage() {
  const me = useMe();
  const [filters, , clear] = useFilters();
  const { data: tasks, isPending, isError, error, refetch } = useTasks(me.orgId);
  const shown = useMemo(() => applyFilters(tasks ?? [], { ...filters, status: undefined }, me.id), [tasks, filters, me.id]);
  const filtered = (tasks?.length ?? 0) > 0 && shown.length === 0;

  return (
    <Page wide>
      <PageHeader eyebrow={t("Board")} title={t("Work in")} accent={t("flight.")} actions={<ViewSwitch />}>
        {t("Drag cards between columns. Everyone sees the change live.")}
      </PageHeader>
      <FilterBar hide={["status"]} />
      {isError && !tasks ? <QueryError error={error} onRetry={() => refetch()} />
        : filtered
        ? <Empty title={t("No task matches these filters")} action={<button className="btn btn-ghost" onClick={clear}>{t("Clear filters")}</button>}>{t("Try a wider due range or another assignee.")}</Empty>
        : <TaskBoard tasks={shown} loading={isPending} />}
      <TaskDrawerHost />
    </Page>
  );
}
