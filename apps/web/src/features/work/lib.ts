/** Pure helpers for work views: filters (kept in the URL), dates, buckets, dependencies, mentions, sorting. */
import type { Priority, TaskStatus } from "../../lib/types";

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
  q?: string; project?: string; assignee?: string; label?: string; sprint?: string; priority?: Priority; status?: TaskStatus;
  due?: DuePreset; from?: string; to?: string;
}
export const FILTER_KEYS = ["q", "project", "assignee", "label", "sprint", "priority", "status", "due", "from", "to"] as const;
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
  if (v("sprint")) f.sprint = v("sprint");
  const p = v("priority"); if (p && (PRIORITIES as string[]).includes(p)) f.priority = p as Priority;
  const s = v("status"); if (s && (STATUSES as string[]).includes(s)) f.status = s as TaskStatus;
  const d = v("due"); if (d && (DUE_PRESETS as readonly string[]).includes(d)) f.due = d as DuePreset;
  if (isDay(sp.get("from"))) f.from = sp.get("from")!;
  if (isDay(sp.get("to"))) f.to = sp.get("to")!;
  return f;
}
export const activeFilterCount = (f: Filters) => FILTER_KEYS.filter((k) => k !== "from" && k !== "to" && f[k]).length;

// ─── how a list is shown: also in the URL, so a view is only an address
export const GROUPS = ["status", "assignee", "priority", "project", "label", "sprint"] as const;
export type Group = (typeof GROUPS)[number];
export const SORTS = ["due", "title", "status", "priority", "project", "created", "rank"] as const;
export type SortKey = (typeof SORTS)[number];
export const COLS = ["status", "priority", "assignees", "due", "project", "labels", "start", "estimate", "points", "created"] as const;
export type Col = (typeof COLS)[number];
export const DEFAULT_COLS: Col[] = ["status", "priority", "assignees", "due", "project"];
export interface ViewState { group?: Group; sort: SortKey; desc: boolean; cols: Col[]; hideSubs: boolean }
const oneOf = <T extends string>(list: readonly T[], v: string | null) => list.find((x) => x === v);
export function readView(sp: URLSearchParams): ViewState {
  const cols = sp.get("cols");
  return {
    group: oneOf(GROUPS, sp.get("group")), sort: oneOf(SORTS, sp.get("sort")) ?? "due", desc: sp.get("dir") === "desc", hideSubs: sp.get("subs") === "hide",
    cols: cols === null ? DEFAULT_COLS : COLS.filter((c) => cols.split(",").includes(c)),
  };
}

/** The address a saved view keeps: everything on screen but the open task. Parameters are sorted, so the same view has one address. */
export function viewPath(pathname: string, search: string) {
  const sp = new URLSearchParams(search);
  sp.delete("task"); sp.sort();
  const qs = sp.toString();
  return pathname + (qs && `?${qs}`);
}

// ─── pages of tasks: what task_page() answers
export interface TaskPage<T> { total: number; groups: { key: string; count: number; tasks: T[] }[] }
const GROUP_FIELD: Partial<Record<Group, string>> = { status: "status", priority: "priority", project: "project_id", sprint: "sprint_id" };

/** The page as it will be once `patch` is saved: rows change in place, or hop to their new group with the counts following. */
export function patchPage<T extends { id: string; rank: number }>(page: TaskPage<T>, ids: string[], patch: Partial<T>, group?: Group, byRank = false): TaskPage<T> {
  const field = group && GROUP_FIELD[group];
  const to = field && field in patch ? String((patch as Record<string, unknown>)[field] ?? "none") : null;
  const moved: T[] = [];
  let groups = page.groups.map((g) => {
    const tasks: T[] = [];
    for (const x of g.tasks) {
      const next = ids.includes(x.id) ? { ...x, ...patch } : x;
      if (next !== x && to !== null && to !== g.key) moved.push(next); else tasks.push(next);
    }
    return { ...g, tasks, count: g.count - (g.tasks.length - tasks.length) };
  });
  if (moved.length) {
    if (!groups.some((g) => g.key === to)) groups = [...groups, { key: to!, count: 0, tasks: [] }];
    groups = groups.map((g) => (g.key === to ? { ...g, count: g.count + moved.length, tasks: [...g.tasks, ...moved] } : g));
  }
  return { ...page, groups: byRank ? groups.map((g) => ({ ...g, tasks: [...g.tasks].sort((a, b) => a.rank - b.rank) })) : groups };
}

/** The page without some tasks (just deleted, still undoable) and their sub-tasks. */
export function withoutTasks<T extends { id: string; parent_id: string | null }>(page: TaskPage<T>, gone: ReadonlySet<string>): TaskPage<T> {
  if (!gone.size) return page;
  const hidden = new Set<string>();
  const groups = page.groups.map((g) => {
    const tasks = g.tasks.filter((x) => { const out = gone.has(x.id) || (!!x.parent_id && gone.has(x.parent_id)); if (out) hidden.add(x.id); return !out; });
    return { ...g, tasks, count: g.count - (g.tasks.length - tasks.length) };
  }).filter((g) => g.count > 0);
  return { total: page.total - hidden.size, groups };
}

/** What puts `rows` back as they were before `fields` changed: one update per distinct set of old values. */
export function priorValues<T extends { id: string }, K extends keyof T>(rows: T[], fields: K[]): { ids: string[]; patch: Pick<T, K> }[] {
  const m = new Map<string, { ids: string[]; patch: Pick<T, K> }>();
  for (const r of rows) {
    const patch = Object.fromEntries(fields.map((f) => [f, r[f] ?? null])) as Pick<T, K>, k = JSON.stringify(patch);
    const seen = m.get(k);
    if (seen) seen.ids.push(r.id); else m.set(k, { ids: [r.id], patch });
  }
  return [...m.values()];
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

// ─── mentions: "@Full Name" tokens that are still in the text when the comment is sent
export function extractMentions(body: string, people: { id: string; full_name: string }[]): string[] {
  return [...new Set(people.filter((p) => body.includes(`@${p.full_name}`)).map((p) => p.id))];
}
/** The "@query" being typed right before the caret, if any. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([\p{L}\p{M}'’-]*(?: [\p{L}\p{M}'’-]*)?)$/u.exec(text.slice(0, caret));
  return m ? { start: caret - m[2]!.length - 1, query: m[2]! } : null;
}

// ─── timeline: a task bar spans start → due; a lone date becomes a one-day bar
export function barSpan(t: { start_date?: string | null; due_date: string | null }): { start: string; end: string } | null {
  const s = t.start_date ?? t.due_date, e = t.due_date ?? t.start_date;
  if (!s || !e) return null;
  return s <= e ? { start: s, end: e } : { start: e, end: s };
}

export type BarEdge = "move" | "start" | "end";
/** Dates of a task whose bar was dragged by `days`: moved whole, or stretched from one end (never past the other). */
export function dragDates(t: { start_date: string | null; due_date: string | null }, edge: BarEdge, days: number): { start_date: string | null; due_date: string | null } {
  if (edge === "move") return { start_date: t.start_date && addDays(t.start_date, days), due_date: t.due_date && addDays(t.due_date, days) };
  const s = barSpan(t)!, a = edge === "start" ? addDays(s.start, days) : s.start, b = edge === "end" ? addDays(s.end, days) : s.end;
  return a <= b ? { start_date: a, due_date: b } : edge === "start" ? { start_date: b, due_date: b } : { start_date: a, due_date: a };
}

/**
 * The tasks that decide when the work ends: a day's delay on any of them delays the last task. A task's slack is the free working
 * days before whatever waits on it (plus that one's own slack), or before the end of everything.
 */
export function criticalPath(tasks: { id: string; start_date: string | null; due_date: string | null }[], deps: { task_id: string; blocked_by: string }[], workDays: ReadonlySet<number>): Set<string> {
  const span = new Map(tasks.flatMap((t) => { const s = barSpan(t); return s ? [[t.id, s] as const] : []; }));
  const after = new Map<string, string[]>();
  for (const d of deps) if (span.has(d.task_id) && span.has(d.blocked_by)) after.set(d.blocked_by, [...(after.get(d.blocked_by) ?? []), d.task_id]);
  const last = [...span.values()].reduce((m, s) => (s.end > m ? s.end : m), "");
  const free = (end: string, start: string) => { let n = 0; for (let d = addDays(end, 1); d < start; d = addDays(d, 1)) if (!workDays.size || workDays.has(weekday(d) + 1)) n++; return n; };
  const known = new Map<string, number>();
  const slack = (id: string): number => {
    const seen = known.get(id);
    if (seen !== undefined) return seen;
    known.set(id, Infinity); // a loop can't be saved, but a wrong answer beats an endless one
    const end = span.get(id)!.end;
    const v = Math.min(free(end, addDays(last, 1)), ...(after.get(id) ?? []).map((n) => free(end, span.get(n)!.start) + slack(n)));
    known.set(id, v);
    return v;
  };
  return new Set([...span.keys()].filter((id) => slack(id) === 0));
}

/** Fractional rank between neighbours: one row update per move. */
export function rankBetween(before?: number, after?: number) {
  if (before == null && after == null) return 1000;
  if (before == null) return after! - 1000;
  if (after == null) return before + 1000;
  return (before + after) / 2;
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

// ─── sprints: burndown from what was recorded, day by day
export interface SprintEvent { at: string; tasks: number; points: number; done_tasks: number; done_points: number }
/** What was left at the end of each day (null for days to come), in points, or in tasks when nothing was estimated. */
export function burndown(events: SprintEvent[], s: { starts_on: string; ends_on: string }, today: string) {
  const unit = events.some((e) => e.points) ? "points" as const : "tasks" as const;
  const days: { day: string; left: number | null; ideal: number }[] = [];
  const n = Math.max(1, daysBetween(s.starts_on, s.ends_on));
  const upTo = (day: string) => events.filter((e) => isoDay(new Date(e.at)) <= day).reduce((sum, e) => sum + (unit === "points" ? e.points - e.done_points : e.tasks - e.done_tasks), 0);
  const from = upTo(s.starts_on);
  const last = today > s.ends_on ? today : s.ends_on; // a sprint running late keeps its line going
  for (let d = s.starts_on, i = 0; d <= last && i < 120; d = addDays(d, 1), i++) days.push({ day: d, left: d <= today ? upTo(d) : null, ideal: Math.max(0, Math.round((from - (from * i) / n) * 10) / 10) });
  return { unit, days };
}

// ─── workload: a task's effort, shared between its people and spread over its remaining working days
interface Effort { id: string; start_date: string | null; due_date: string | null; estimate_hours: number | null; estimate_points: number | null; task_assignees?: { user_id: string }[] }
/** Key `${user or "none"}|${Monday of the week}`. Late work counts today: it still has to be done. */
export function spreadWork<T extends Effort>(tasks: T[], unit: "hours" | "points", workDays: ReadonlySet<number>, today: string): Map<string, { load: number; tasks: T[] }> {
  const out = new Map<string, { load: number; tasks: T[] }>();
  for (const x of tasks) {
    const span = barSpan(x);
    if (!span) continue;
    const start = span.start < today ? today : span.start, end = span.end < start ? start : span.end;
    let days: string[] = [];
    for (let d = start, i = 0; d <= end && i < 731; d = addDays(d, 1), i++) if (workDays.has(weekday(d) + 1)) days.push(d);
    if (!days.length) days = [end]; // only days off: on the last one
    const people = x.task_assignees?.length ? x.task_assignees.map((a) => a.user_id) : ["none"];
    const part = ((unit === "hours" ? x.estimate_hours : x.estimate_points) ?? 0) / people.length / days.length;
    for (const u of people) for (const d of days) {
      const k = `${u}|${addDays(d, -weekday(d))}`;
      const c = out.get(k) ?? { load: 0, tasks: [] };
      c.load += part;
      if (c.tasks.at(-1) !== x) c.tasks.push(x);
      out.set(k, c);
    }
  }
  return out;
}
