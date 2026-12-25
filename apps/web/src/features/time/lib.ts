import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "../../components/ui";
import { allRows, ticketRef, useLive } from "../../lib/data";
import { getLang, locale, t } from "../../lib/prefs";
import { useSession } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";

export interface Item { task_id: string | null; ticket_id: string | null; category_id: string | null }
export interface Entry extends Item {
  id: string; org_id: string; user_id: string;
  work_date: string; started_at: string; ended_at: string | null; minutes: number | null; note: string; billable: boolean; auto_stopped: boolean;
  tasks?: { title: string; projects: { title: string } | null } | null; tickets?: { number: number; title: string } | null; time_categories?: { name: string } | null;
}
export interface Category { id: string; name: string; billable: boolean; is_active: boolean }
export type WeekStatus = "draft" | "submitted" | "approved" | "rejected";
export interface Week { id: string; user_id: string; week_start: string; status: WeekStatus; decided_by: string | null; decided_at: string | null; comment: string | null }
export const ENTRY_COLS = "*, tasks(title, projects(title)), tickets(number, title), time_categories(name)";

// ─── durations
/**
 * Parse what people type for a duration: "1h30", "1 h 30", "1:30", "45m", "45 min", "1.5h", "1,5 h".
 * A bare number means `bare` units (minutes in the "add time" form, hours in timesheet cells).
 */
export function parseDuration(input: string, bare: "m" | "h" = "m"): number | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, "").replace(/mins?$/, "m").replace(",", ".");
  if (!s) return null;
  let m: RegExpMatchArray | null;
  let out: number;
  if ((m = s.match(/^(\d+):([0-5]\d)$/))) out = +m[1]! * 60 + +m[2]!;
  else if ((m = s.match(/^(\d+(?:\.\d+)?)h(?:([0-5]?\d)m?)?$/))) out = +m[1]! * 60 + (m[2] ? +m[2] : 0);
  else if ((m = s.match(/^(\d+)m$/))) out = +m[1]!;
  else if ((m = s.match(/^\d+(?:\.\d+)?$/))) out = bare === "h" ? +s * 60 : +s;
  else return null;
  out = Math.round(out);
  return out >= 0 && out <= 1440 ? out : null;
}

/** "1:05" style, for grid cells and totals. */
export const hm = (min: number) => `${Math.floor(min / 60)}:${String(Math.round(min % 60)).padStart(2, "0")}`;
/** Live clock: "0:04:09", "12:00:31". */
export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// ─── local calendar days (the user's own day, as stored in work_date)
export const isoDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const parseDay = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return new Date(y!, m! - 1, d!); };
export const addDays = (iso: string, n: number) => { const d = parseDay(iso); d.setDate(d.getDate() + n); return isoDay(d); };
export const weekOf = (iso: string) => addDays(iso, -((parseDay(iso).getDay() + 6) % 7));
export const weekDays = (monday: string) => Array.from({ length: 7 }, (_, i) => addDays(monday, i));
export const isWeekend = (iso: string) => parseDay(iso).getDay() % 6 === 0;
/** Working days in a leave request, half days counted as 0.5; `holidays` are not working days either. */
export function leaveDays(from: string, to: string, halfStart: boolean, halfEnd: boolean, holidays?: Map<string, string>) {
  if (!from || !to || to < from) return 0;
  const off = (d: string) => isWeekend(d) || !!holidays?.has(d);
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (!off(d)) n++;
  if (halfStart && !off(from)) n -= 0.5;
  if (halfEnd && !off(to) && (from !== to || !halfStart)) n -= 0.5;
  return Math.max(0, n);
}

export const itemKey = (e: Partial<Item>) => (e.task_id ? `task:${e.task_id}` : e.ticket_id ? `ticket:${e.ticket_id}` : `category:${e.category_id}`);
export const itemFromKey = (key: string): Item => {
  const [kind, id] = key.split(":") as [string, string];
  return { task_id: kind === "task" ? id : null, ticket_id: kind === "ticket" ? id : null, category_id: kind === "category" ? id : null };
};
export const itemLabel = (e: Pick<Entry, "tasks" | "tickets" | "time_categories">) =>
  e.tickets ? `${ticketRef(e.tickets.number)} · ${e.tickets.title}` : e.tasks?.title ?? e.time_categories?.name ?? t("Deleted item");
/** Short reference for tight spots (the top bar chip). */
export const itemRef = (e: Pick<Entry, "tasks" | "tickets" | "time_categories">) =>
  e.tickets ? ticketRef(e.tickets.number) : e.tasks?.title ?? e.time_categories?.name ?? "";
export const itemLink = (e: Partial<Item>) =>
  e.ticket_id ? `/app/tickets/${e.ticket_id}` : e.task_id ? `/app?task=${e.task_id}` : undefined;

// ─── numbers in the user's language: "132.5h" / "132,5 h", "52%" / "52 %"
export const fmtHours = (min: number) =>
  `${(Math.round(min / 6) / 10).toLocaleString(locale(), { maximumFractionDigits: 1 })}${getLang() === "fr" ? " h" : "h"}`;
export const fmtPct = (part: number, whole: number) =>
  whole ? (part / whole).toLocaleString(locale(), { style: "percent", maximumFractionDigits: 0 }) : "–";

export const WEEK_STATUS: Record<WeekStatus, { label: () => string; tone: string }> = {
  draft: { label: () => t("Draft"), tone: "#8a94a6" },
  submitted: { label: () => t("Submitted"), tone: "#e0a13a" },
  approved: { label: () => t("Approved"), tone: "#1fa86b" },
  rejected: { label: () => t("Returned"), tone: "#ff4f6d" },
};

// ─── data
/** Everything time-related refreshes when my entries change, from this tab, another tab or another device. */
export function useTimeLive(userId: string) {
  useLive("time_entries", [["time"]], `user_id=eq.${userId}`);
  useLive("timesheet_weeks", [["time"]], `user_id=eq.${userId}`);
}

/** My running timer. There is one per person, so it may be in another of my workspaces: say which with useElsewhere. */
export function useRunning(userId: string) {
  return useQuery({
    queryKey: ["time", "running", userId],
    queryFn: async () => {
      const { data, error } = await supabase.from("time_entries").select(ENTRY_COLS).eq("user_id", userId).is("ended_at", null).maybeSingle();
      if (error) throw error;
      return data as Entry | null;
    },
  });
}

/** The name of an entry's workspace when it isn't the one on screen, else null. */
export function useElsewhere() {
  const { me, workspaces } = useSession();
  return (e: { org_id: string }) => (e.org_id === me?.membership.org_id ? null : workspaces.find((w) => w.org_id === e.org_id)?.orgName ?? null);
}

/** Weeks I can no longer edit in this workspace (submitted or approved). */
export function useLockedWeeks(orgId: string, userId: string) {
  return useQuery({
    queryKey: ["time", "locked", orgId, userId],
    queryFn: async () => {
      const { data, error } = await supabase.from("timesheet_weeks").select("week_start").eq("org_id", orgId).eq("user_id", userId).in("status", ["submitted", "approved"]);
      if (error) throw error;
      return new Set(data.map((w) => w.week_start as string));
    },
  });
}

export function useCategories(orgId: string) {
  return useQuery({
    queryKey: ["time", "categories", orgId],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("time_categories").select("id, name, billable, is_active").eq("org_id", orgId).order("name");
      if (error) throw error;
      return data as Category[];
    },
  });
}

/**
 * The org's working week: contracted minutes per working day (org default, per-person override for part time)
 * and ISO weekdays (1 = Monday). Opening hours are not working time.
 */
export function useOrgWork(orgId: string) {
  return useQuery({
    queryKey: ["time", "org-work", orgId],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const [o, m] = await Promise.all([
        supabase.from("organizations").select("daily_hours, work_days").eq("id", orgId).single(),
        allRows<{ user_id: string; daily_hours: number }>((a, b) =>
          supabase.from("memberships").select("user_id, daily_hours").eq("org_id", orgId).not("daily_hours", "is", null).order("user_id").range(a, b)),
      ]);
      if (o.error) throw o.error;
      const own = new Map(m.map((x) => [x.user_id, Math.round(Number(x.daily_hours) * 60)]));
      const dayMinutes = Math.round(Number(o.data.daily_hours) * 60);
      return { dayMinutes, dailyHours: Number(o.data.daily_hours), own, minutesFor: (uid: string) => own.get(uid) ?? dayMinutes, days: new Set(o.data.work_days as number[]) };
    },
  });
}
export type OrgWork = NonNullable<ReturnType<typeof useOrgWork>["data"]>;

/** Public holidays in a range: day → name. */
export function useHolidays(orgId: string, from: string, to: string) {
  return useQuery({
    queryKey: ["time", "holidays", orgId, from, to],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("holidays").select("day, name").eq("org_id", orgId).gte("day", from).lte("day", to);
      if (error) throw error;
      return new Map((data as { day: string; name: string }[]).map((h) => [h.day, h.name]));
    },
  });
}

export const isoWeekday = (iso: string) => ((parseDay(iso).getDay() + 6) % 7) + 1;

/** Approved leave per working day: key `${user_id}|${day}` → half day? */
export function useLeaveDays(orgId: string, from: string, to: string) {
  return useQuery({
    queryKey: ["time", "leave-days", orgId, from, to],
    queryFn: async () => {
      const rows = await allRows<{ user_id: string; day: string; half: boolean }>((a, b) =>
        supabase.rpc("approved_leave_days", { p_org: orgId, p_from: from, p_to: to }).order("user_id").order("day").range(a, b));
      return new Map(rows.map((r) => [`${r.user_id}|${r.day}`, r.half]));
    },
  });
}

export function useTimer(orgId: string) {
  const qc = useQueryClient();
  const toast = useToast();
  const done = () => qc.invalidateQueries({ queryKey: ["time"] });
  const start = useMutation({
    mutationFn: async ({ item, billable }: { item: Item; billable: boolean }) => {
      const { error } = await supabase.rpc("start_timer", {
        p_org: orgId, p_task: item.task_id, p_ticket: item.ticket_id, p_category: item.category_id, p_day: isoDay(), p_billable: billable,
      });
      if (error) throw error;
    },
    onSuccess: done,
    onError: (e) => toast(errorText(e), "bad"),
  });
  const stop = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("stop_timer");
      if (error) throw error;
      return data as Entry | null;
    },
    onSuccess: (e) => { done(); toast(e?.minutes != null ? t("Logged {x}", { x: hm(e.minutes) }) : t("Under a minute: nothing logged")); },
    onError: (e) => toast(errorText(e), "bad"),
  });
  return { start, stop, busy: start.isPending || stop.isPending };
}

/** CSV with formula injection defused (cells starting with = + - @ are prefixed). */
export function toCsv(rows: (string | number | boolean | null)[][]) {
  const cell = (v: string | number | boolean | null) => {
    let s = v == null ? "" : String(v);
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n");
}
