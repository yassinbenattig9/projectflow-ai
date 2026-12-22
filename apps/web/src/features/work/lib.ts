/** Pure helpers for work views: filters (kept in the URL), dates, buckets, dependencies, mentions, sorting. */
import type { Priority, TaskStatus } from "../../lib/types";

export interface WorkTaskLike {
  id: string; title: string; status: TaskStatus; priority: Priority; project_id: string | null;
  due_date: string | null; start_date?: string | null; rank: number; created_at: string;
  task_assignees?: { user_id: string }[]; task_labels?: { label_id: string }[];
}

// ─── days as local ISO strings (yyyy-mm-dd): due dates are calendar days, not instants
const pad = (n: number) => String(n).padStart(2, "0");
export const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseDay = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return new Date(y!, (m ?? 1) - 1, d ?? 1); };
export const addDays = (iso: string, n: number) => { const d = parseDay(iso); d.setDate(d.getDate() + n); return isoDay(d); };
export const daysBetween = (a: string, b: string) => Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86_400_000);
export const todayIso = () => isoDay(new Date());
/** Monday-based weekday, 0..6. */
export const weekday = (iso: string) => (parseDay(iso).getDay() + 6) % 7;

// ─── filters
export const DUE_PRESETS = ["overdue", "today", "week", "month", "none", "range"] as const;
export type DuePreset = (typeof DUE_PRESETS)[number];
export interface Filters {
  q?: string; project?: string; assignee?: string; label?: string; priority?: Priority; status?: TaskStatus;
  due?: DuePreset; from?: string; to?: string;
}
export const FILTER_KEYS = ["q", "project", "assignee", "label", "priority", "status", "due", "from", "to"] as const;
const PRIORITIES: Priority[] = ["low", "normal", "high", "critical"];
const STATUSES: TaskStatus[] = ["todo", "in_progress", "blocked", "done"];
const isDay = (s: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

export function readFilters(sp: URLSearchParams): Filters {
  const f: Filters = {};
  const v = (k: string) => sp.get(k)?.trim() || undefined;
  if (v("q")) f.q = v("q")!.slice(0, 100);
  if (v("project")) f.project = v("project");
  if (v("assignee")) f.assignee = v("assignee");
  if (v("label")) f.label = v("label");
  const p = v("priority"); if (p && (PRIORITIES as string[]).includes(p)) f.priority = p as Priority;
  const s = v("status"); if (s && (STATUSES as string[]).includes(s)) f.status = s as TaskStatus;
  const d = v("due"); if (d && (DUE_PRESETS as readonly string[]).includes(d)) f.due = d as DuePreset;
  if (isDay(sp.get("from"))) f.from = sp.get("from")!;
  if (isDay(sp.get("to"))) f.to = sp.get("to")!;
  return f;
}
export const activeFilterCount = (f: Filters) => FILTER_KEYS.filter((k) => k !== "from" && k !== "to" && f[k]).length;

/** `assignee` is a user id, "me" or "none"; `project` is an id or "none". */
export function applyFilters<T extends WorkTaskLike>(tasks: T[], f: Filters, meId: string, today = todayIso()): T[] {
  const q = f.q?.toLowerCase();
  const weekEnd = addDays(today, 6 - weekday(today));
  return tasks.filter((t) => {
    if (q && !t.title.toLowerCase().includes(q)) return false;
    if (f.project && (f.project === "none" ? t.project_id !== null : t.project_id !== f.project)) return false;
    if (f.assignee) {
      const ids = t.task_assignees?.map((a) => a.user_id) ?? [];
      if (f.assignee === "none" ? ids.length > 0 : !ids.includes(f.assignee === "me" ? meId : f.assignee)) return false;
    }
    if (f.label && !t.task_labels?.some((l) => l.label_id === f.label)) return false;
    if (f.priority && t.priority !== f.priority) return false;
    if (f.status && t.status !== f.status) return false;
    const due = t.due_date;
    switch (f.due) {
      case "overdue": return !!due && due < today && t.status !== "done";
      case "today": return due === today;
      case "week": return !!due && due >= today && due <= weekEnd;
      case "month": return !!due && due >= today && due <= addDays(today, 30);
      case "none": return !due;
      case "range": return !!due && (!f.from || due >= f.from) && (!f.to || due <= f.to);
      default: return true;
    }
  });
}

// ─── "My work" buckets
export type Bucket = "overdue" | "today" | "week" | "later" | "none";
export const BUCKETS: Bucket[] = ["overdue", "today", "week", "later", "none"];
export function bucketOf(due: string | null | undefined, today = todayIso()): Bucket {
  if (!due) return "none";
  if (due < today) return "overdue";
  if (due === today) return "today";
  return due <= addDays(today, 6 - weekday(today)) ? "week" : "later";
}

// ─── calendar: 6 weeks starting on the Monday on or before the 1st
export function monthGrid(year: number, month: number): string[] {
  const first = isoDay(new Date(year, month, 1));
  const start = addDays(first, -weekday(first));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

// ─── checklist progress
export function progress(items: { done: boolean }[] | undefined) {
  const total = items?.length ?? 0, done = items?.filter((i) => i.done).length ?? 0;
  return { done, total, ratio: total ? done / total : 0 };
}

// ─── dependencies: everything that (transitively) waits on `taskId` cannot become its blocker
export function dependents(deps: { task_id: string; blocked_by: string }[], taskId: string): Set<string> {
  const out = new Set<string>([taskId]);
  const stack = [taskId];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const d of deps) if (d.blocked_by === cur && !out.has(d.task_id)) { out.add(d.task_id); stack.push(d.task_id); }
  }
  return out;
}

// ─── mentions: "@Full Name" tokens that are still in the text when the comment is sent
export function extractMentions(body: string, people: { id: string; full_name: string }[]): string[] {
  return [...new Set(people.filter((p) => body.includes(`@${p.full_name}`)).map((p) => p.id))];
}
/** The "@query" being typed right before the caret, if any. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([\p{L}\p{M}'’-]*(?: [\p{L}\p{M}'’-]*)?)$/u.exec(text.slice(0, caret));
  return m ? { start: caret - m[2]!.length - 1, query: m[2]! } : null;
}

// ─── sorting for the list view
export type SortKey = "title" | "status" | "priority" | "due" | "project";
const STATUS_ORDER: Record<TaskStatus, number> = { todo: 0, in_progress: 1, blocked: 2, done: 3 };
const PRIORITY_ORDER: Record<Priority, number> = { critical: 0, high: 1, normal: 2, low: 3 }; // the first click puts critical on top
export function sortTasks<T extends WorkTaskLike>(tasks: T[], key: SortKey, dir: 1 | -1, projectName: (id: string | null) => string = () => ""): T[] {
  const val = (t: T): string | number => {
    switch (key) {
      case "title": return t.title.toLowerCase();
      case "status": return STATUS_ORDER[t.status];
      case "priority": return PRIORITY_ORDER[t.priority];
      case "due": return t.due_date ?? (dir === 1 ? "9999" : "0000"); // undated last either way
      case "project": return projectName(t.project_id).toLowerCase();
    }
  };
  const done = (t: T) => (t.status === "done" ? 1 : 0); // finished work sinks, whatever the sort
  return [...tasks].sort((a, b) => { const x = val(a), y = val(b); return done(a) - done(b) || (x < y ? -dir : x > y ? dir : a.rank - b.rank); });
}

// ─── timeline: a task bar spans start → due; a lone date becomes a one-day bar
export function barSpan(t: { start_date?: string | null; due_date: string | null }): { start: string; end: string } | null {
  const s = t.start_date ?? t.due_date, e = t.due_date ?? t.start_date;
  if (!s || !e) return null;
  return s <= e ? { start: s, end: e } : { start: e, end: s };
}

/** Fractional rank between neighbours: one row update per move. */
export function rankBetween(before?: number, after?: number) {
  if (before == null && after == null) return 1000;
  if (before == null) return after! - 1000;
  if (after == null) return before + 1000;
  return (before + after) / 2;
}

/** Tasks waiting on a blocker that isn't done. */
export function blockedIds(deps: { task_id: string; blocked_by: string }[], tasks: { id: string; status: string }[]) {
  const status = new Map(tasks.map((x) => [x.id, x.status]));
  return new Set(deps.filter((d) => { const s = status.get(d.blocked_by); return s !== undefined && s !== "done"; }).map((d) => d.task_id));
}

/** Leave warning for an assignee, from approved leave keyed `${user}|${day}` (working days only). */
export function leaveNote(leave: Map<string, boolean> | undefined, user: string, today: string, due: string | null):
  { kind: "until"; day: string } | { kind: "due" } | null {
  if (!leave) return null;
  if (leave.has(`${user}|${today}`)) {
    let last = today;
    for (let d = addDays(today, 1), i = 0; i < 60; d = addDays(d, 1), i++) {
      if (leave.has(`${user}|${d}`)) last = d;
      else if (weekday(d) < 5) break; // weekends aren't listed: they don't end a leave
    }
    return { kind: "until", day: last };
  }
  return due && leave.has(`${user}|${due}`) ? { kind: "due" } : null;
}
