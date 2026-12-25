/** Parts of the task drawer that come and go: sub-tasks, the task picker, repeats. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useDeferredValue, useId, useState, type FormEvent } from "react";
import { Plus } from "../../components/icons";
import { Spinner, useToast } from "../../components/ui";
import type { Person } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import type { TaskStatus } from "../../lib/types";
import { isOverdue, useAddTask, useOpenTask, useRefreshTasks, useTaskEdit, type PageTask, type WorkTask } from "./data";
import { addDays, parseDay, todayIso, weekday, type TaskPage } from "./lib";
import { Assignees, Bar, DueTag } from "./ui";

export interface LinkedTask { id: string; title: string; status: TaskStatus; due_date: string | null }
export interface SubTask extends LinkedTask { rank: number; task_assignees: { user_id: string }[] }
export interface TaskLinks { blockers: LinkedTask[]; blocking: LinkedTask[]; subs: SubTask[]; parent: { id: string; title: string; parent_id: string | null } | null }

/** Everything a task is tied to, in one go. */
export function useTaskLinks(orgId: string, task: Pick<WorkTask, "id" | "parent_id">) {
  return useQuery({
    queryKey: ["tasks", orgId, "links", task.id, task.parent_id],
    queryFn: async (): Promise<TaskLinks> => {
      const [by, waits, subs, parent] = await Promise.all([
        supabase.from("task_dependencies").select("task:tasks!task_dependencies_blocked_by_fkey(id, title, status, due_date)").eq("task_id", task.id),
        supabase.from("task_dependencies").select("task:tasks!task_dependencies_task_id_fkey(id, title, status, due_date)").eq("blocked_by", task.id),
        supabase.from("tasks").select("id, title, status, due_date, rank, task_assignees(user_id)").eq("parent_id", task.id).order("rank").order("id"),
        task.parent_id ? supabase.from("tasks").select("id, title, parent_id").eq("id", task.parent_id).maybeSingle() : { data: null, error: null },
      ]);
      const error = by.error ?? waits.error ?? subs.error ?? parent.error;
      if (error) throw error;
      const tasks = (rows: unknown) => (rows as { task: LinkedTask | null }[]).flatMap((r) => r.task ?? []); // null: a task I can't see
      return { blockers: tasks(by.data), blocking: tasks(waits.data), subs: subs.data as unknown as SubTask[], parent: parent.data as TaskLinks["parent"] };
    },
  });
}

export function SubTasks({ task, subs, canEdit, people }: { task: WorkTask; subs: SubTask[]; canEdit: boolean; people?: Map<string, Person> }) {
  const me = useMe();
  const id = useId();
  const qc = useQueryClient();
  const openTask = useOpenTask();
  const edit = useTaskEdit(me.orgId);
  const add = useAddTask(me.orgId);
  const [title, setTitle] = useState("");
  const done = subs.filter((s) => s.status === "done").length;
  const tick = (s: SubTask, on: boolean) => {
    qc.setQueryData<TaskLinks>(["tasks", me.orgId, "links", task.id, task.parent_id], (l) => l && { ...l, subs: l.subs.map((x) => (x.id === s.id ? { ...x, status: on ? "done" as const : "todo" as const } : x)) });
    void edit([s], { status: on ? "done" : "todo" }, on ? t("Marked as done") : t("Reopened"));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (title.trim()) add.mutate({ title: title.trim(), parent_id: task.id, project_id: task.project_id }, { onSuccess: () => setTitle("") });
  };
  if (!subs.length && !canEdit) return null;
  return (
    <section className="mt-6" aria-labelledby={id}>
      <div className="mb-1.5 flex items-center gap-3">
        <h3 id={id} className="text-[14px] font-medium">{t("Sub-tasks")}</h3>
        {subs.length > 0 && <><span className="text-small tabular text-mute">{done}/{subs.length}</span><Bar ratio={done / subs.length} className="w-28" label={t("Sub-tasks done")} /></>}
      </div>
      <ul>
        {subs.map((s) => (
          <li key={s.id} className="flex min-h-9 items-center gap-2 rounded-lg px-1 hover:bg-fg/[.03]">
            <input type="checkbox" className="size-4 shrink-0 accent-[var(--color-ink)]" checked={s.status === "done"} disabled={!canEdit} aria-label={t("Done: {title}", { title: s.title })}
              onChange={(e) => tick(s, e.target.checked)} />
            <button type="button" className={clsx("min-w-0 flex-1 truncate py-1 text-left text-[13.5px] hover:underline", s.status === "done" && "text-mute line-through")} onClick={() => openTask(s.id)}>{s.title}</button>
            <DueTag due={s.due_date} overdue={isOverdue(s, todayIso())} />
            <Assignees ids={s.task_assignees.map((a) => a.user_id)} people={people} />
          </li>
        ))}
      </ul>
      {canEdit && (
        <form onSubmit={submit} className="mt-1 flex gap-2">
          <input className="field" placeholder={t("Add a sub-task, then Enter")} aria-label={t("New sub-task")} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
          <button className="btn btn-ghost btn-icon shrink-0" disabled={!title.trim() || add.isPending} aria-label={t("Add sub-task")}>{add.isPending ? <Spinner /> : <Plus size={14} />}</button>
        </form>
      )}
    </section>
  );
}

/** Find a task by its words, in the database: works the same with ten tasks or ten thousand. */
export function TaskPicker({ label, exclude, onPick, autoFocus }: { label: string; exclude: string[]; onPick: (task: PageTask) => void; autoFocus?: boolean }) {
  const me = useMe();
  const id = useId();
  const [q, setQ] = useState("");
  const query = useDeferredValue(q.trim());
  const found = useQuery({
    queryKey: ["task-picker", me.orgId, query], enabled: query.length > 1, staleTime: 10_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("task_page", { p_org: me.orgId, p_filters: { q: query }, p_sort: "due", p_limit: 8 + exclude.length });
      if (error) throw error;
      return (data as TaskPage<PageTask>).groups[0]?.tasks ?? [];
    },
  });
  const rows = (found.data ?? []).filter((x) => !exclude.includes(x.id)).slice(0, 8);
  return (
    <div>
      <input id={id} type="search" data-autofocus={autoFocus || undefined} autoFocus={autoFocus} className="field" aria-label={label} placeholder={label} value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} />
      {query.length > 1 && (
        <ul className="mt-1 rounded-lg border border-line bg-surface p-1" aria-label={t("Tasks found")}>
          {rows.map((x) => (
            <li key={x.id}><button type="button" className="flex min-h-control w-full items-center gap-2 rounded-md px-2 text-left text-body hover:bg-fg/[.05]" onClick={() => { setQ(""); onPick(x); }}>
              <span className={clsx("min-w-0 flex-1 truncate", x.status === "done" && "text-mute line-through")}>{x.title}</span><DueTag due={x.due_date} /></button></li>
          ))}
          {!rows.length && <li role="status" className="px-2 py-1.5 text-body text-mute">{found.isPending ? t("Searching…") : found.isError ? t("We couldn't load this.") : t("No task with these words.")}</li>}
        </ul>
      )}
    </div>
  );
}

type Freq = "day" | "week" | "month";
interface RepeatRow { task_id: string; prev_task_id: string | null; freq: Freq; every: number; weekdays: number[]; month_day: number; mode: "done" | "schedule" }

/** The task's repeat: a ready-made rhythm, or every n days/weeks/months. Saved as it is chosen. */
export function RepeatField({ task, canEdit, id }: { task: WorkTask; canEdit: boolean; id: string }) {
  const me = useMe();
  const toast = useToast();
  const openTask = useOpenTask();
  const refresh = useRefreshTasks(me.orgId);
  const { data = [], isPending } = useQuery({
    queryKey: ["tasks", me.orgId, "repeat", task.id],
    queryFn: async () => {
      const { data, error } = await supabase.from("task_repeats").select("task_id, prev_task_id, freq, every, weekdays, month_day, mode").or(`task_id.eq.${task.id},prev_task_id.eq.${task.id}`);
      if (error) throw error;
      return data as RepeatRow[];
    },
  });
  const save = useMutation({
    mutationFn: async (r: Pick<RepeatRow, "every" | "weekdays" | "mode"> & { freq: Freq | null }) => {
      const { error } = await supabase.rpc("set_repeat", { p_task: task.id, p_freq: r.freq, p_every: r.every, p_weekdays: r.weekdays, p_mode: r.mode });
      if (error) throw new Error(errorText(error));
    },
    onError: (e) => toast(e.message, "bad"), onSettled: () => { void refresh(); },
  });
  const r = data.find((x) => x.task_id === task.id), next = data.find((x) => x.prev_task_id === task.id);
  const [custom, setCustom] = useState(false);
  if (!r && next) return <button type="button" className="px-2 text-left hover:underline" onClick={() => openTask(next.task_id)}>{t("Continues in the next task")}</button>;
  const simple = !!r && r.every === 1 && !r.weekdays.length;
  const day = (n: number) => parseDay(addDays("2026-01-05", n - 1)).toLocaleDateString(locale(), { weekday: "short" }); // that day is a Monday
  const change = (p: Partial<RepeatRow>) => save.mutate({ freq: r?.freq ?? "week", every: r?.every ?? 1, weekdays: r?.weekdays ?? [], mode: r?.mode ?? "schedule", ...p });
  return (
    <div className="space-y-2">
      <select id={id} className="field w-auto" disabled={!canEdit || save.isPending || isPending /* a change made before this loads would show the old answer */} value={!r ? "" : simple && !custom ? r.freq : "custom"}
        onChange={(e) => {
          const v = e.target.value;
          setCustom(v === "custom");
          if (v === "") save.mutate({ freq: null, every: 1, weekdays: [], mode: "schedule" });
          else if (v === "custom") { if (!r) change({ weekdays: [weekday(task.due_date ?? todayIso()) + 1] }); }
          else change({ freq: v as Freq, every: 1, weekdays: [] });
        }}>
        <option value="">{t("Doesn't repeat")}</option><option value="day">{t("Every day")}</option><option value="week">{t("Every week")}</option><option value="month">{t("Every month")}</option><option value="custom">{t("Custom…")}</option>
      </select>
      {r && (custom || !simple) && (
        <div className="flex flex-wrap items-center gap-2 text-body">
          <label className="flex items-center gap-2">{t("Every##repeat")}
            <input key={r.every} type="number" min={1} max={99} className="field !w-16" disabled={!canEdit} defaultValue={r.every}
              onBlur={(e) => { const n = Math.round(Number(e.target.value)); if (n >= 1 && n <= 99 && n !== r.every) change({ every: n }); else e.target.value = String(r.every); }} /></label>
          <select aria-label={t("Unit")} className="field w-auto" disabled={!canEdit} value={r.freq} onChange={(e) => change({ freq: e.target.value as Freq, weekdays: [] })}>
            <option value="day">{t("days")}</option><option value="week">{t("weeks")}</option><option value="month">{t("months")}</option>
          </select>
          {r.freq === "week" && (
            <div role="group" aria-label={t("On these days")} className="flex flex-wrap gap-1">
              {[1, 2, 3, 4, 5, 6, 7].map((n) => { const on = r.weekdays.includes(n); return <button key={n} type="button" disabled={!canEdit} aria-pressed={on} onClick={() => change({ weekdays: on ? r.weekdays.filter((x) => x !== n) : [...r.weekdays, n].sort() })}
                className={clsx("min-h-8 rounded-md border px-2 text-small", on ? "border-ink bg-ink text-on-ink" : "border-field-line")}>{day(n)}</button>; })}
            </div>
          )}
        </div>
      )}
      {r && (
        <label className="flex flex-wrap items-center gap-2 text-small text-mute">{t("Create the next one")}
          <select className="field w-auto" disabled={!canEdit} value={r.mode} onChange={(e) => change({ mode: e.target.value as RepeatRow["mode"] })}>
            <option value="schedule">{t("on schedule, once this one is done")}</option><option value="done">{t("as soon as this one is done, counting from that day")}</option>
          </select></label>
      )}
    </div>
  );
}
