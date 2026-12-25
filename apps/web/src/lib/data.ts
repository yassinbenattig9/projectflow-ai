import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId } from "react";
import { getLang, t } from "./prefs";
import { supabase } from "./supabase";
import type { Availability, Membership, Priority, Profile, TaskStatus, TicketStatus } from "./types";

export interface Person extends Profile { role: Membership["role"]; availability: Availability }

export function usePeople(orgId: string) {
  return useQuery({
    queryKey: ["people", orgId],
    staleTime: 60_000,
    queryFn: async () => {
      const rows = await allRows<{ role: Person["role"]; availability: Availability; profiles: Profile }>((a, b) => supabase
        .from("memberships")
        .select("role, availability, profiles!memberships_user_id_fkey(*)")
        .eq("org_id", orgId).order("user_id").range(a, b));
      const list = rows.map((m) => ({ ...m.profiles, role: m.role, availability: m.availability }));
      return new Map(list.map((p) => [p.id, p]));
    },
  });
}

export function useCatalog(orgId: string) {
  return useQuery({
    queryKey: ["catalog", orgId],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const [apps, types] = await Promise.all([
        allRows<{ id: string; name: string; color: string }>((a, b) =>
          supabase.from("applications").select("id, name, color").eq("org_id", orgId).eq("is_active", true).order("name").order("id").range(a, b)),
        allRows<{ id: string; name: string; application_id: string | null; default_minutes: number }>((a, b) =>
          supabase.from("intervention_types").select("id, name, application_id, default_minutes").eq("org_id", orgId).eq("is_active", true).order("name").order("id").range(a, b)),
      ]);
      return { apps, types };
    },
  });
}

/**
 * Every row of a query. PostgREST answers at most 1,000 rows and says nothing about the rest, so ask page by page.
 * Order the query by something unique (add the id last), or rows can repeat or go missing between pages:
 *   allRows((from, to) => supabase.from("tasks").select("*").eq("org_id", org).order("rank").order("id").range(from, to))
 */
export async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...(data as T[]));
    if ((data as T[]).length < PAGE) return out;
  }
}
const PAGE = 1000;

/** Invalidate the given query keys whenever rows of `table` change (Supabase Realtime respects RLS). */
export function useLive(table: string, keys: unknown[][], filter?: string) {
  const qc = useQueryClient();
  const id = useId();
  const keyStr = JSON.stringify(keys);
  useEffect(() => {
    const channel = supabase
      .channel(`live-${table}-${id}-${filter ?? "all"}`)
      .on("postgres_changes", { event: "*", schema: "public", table, ...(filter ? { filter } : {}) }, () => {
        for (const k of JSON.parse(keyStr) as unknown[][]) qc.invalidateQueries({ queryKey: k });
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [table, filter, keyStr, qc, id]);
}

// ─── presentation helpers
export const STATUS: Record<TicketStatus, { label: string; tone: string }> = {
  new: { get label() { return t("New"); }, tone: "var(--color-dot-todo)" },
  queued: { get label() { return t("Queued"); }, tone: "var(--color-dot-queued)" },
  assigned: { get label() { return t("Assigned"); }, tone: "var(--color-dot-active)" },
  in_progress: { get label() { return t("In progress"); }, tone: "var(--color-dot-active)" },
  pending_user: { get label() { return t("Awaiting reply"); }, tone: "var(--color-dot-waiting)" },
  resolved: { get label() { return t("Resolved"); }, tone: "var(--color-dot-done)" },
  closed: { get label() { return t("Closed"); }, tone: "var(--color-dot-todo)" },
  cancelled: { get label() { return t("Cancelled"); }, tone: "var(--color-dot-todo)" },
};
export const OPEN_STATUSES: TicketStatus[] = ["new", "queued", "assigned", "in_progress", "pending_user"];

export const PRIORITY: Record<Priority, { label: string; tone: string; weight: number }> = {
  low: { get label() { return t("Low"); }, tone: "var(--color-dot-todo)", weight: 1 },
  normal: { get label() { return t("Normal"); }, tone: "var(--color-dot-todo)", weight: 2 },
  high: { get label() { return t("High"); }, tone: "var(--color-dot-queued)", weight: 3 },
  critical: { get label() { return t("Critical"); }, tone: "var(--color-dot-blocked)", weight: 5 },
};

export const COLUMNS: { id: TaskStatus; label: string; tone: string }[] = [
  { id: "todo", get label() { return t("To do"); }, tone: "var(--color-dot-todo)" },
  { id: "in_progress", get label() { return t("In progress"); }, tone: "var(--color-dot-active)" },
  { id: "blocked", get label() { return t("Blocked"); }, tone: "var(--color-dot-blocked)" },
  { id: "done", get label() { return t("Done"); }, tone: "var(--color-dot-done)" },
];

const units = () => (getLang() === "fr" ? { m: " min", h: " h", d: " j" } : { m: "m", h: "h", d: "d" });

export function duration(min: number | null | undefined) {
  if (min == null) return "—";
  const m = Math.round(min);
  const u = units();
  if (m < 60) return `${m}${u.m}`;
  if (m < 60 * 24) return `${Math.floor(m / 60)}${u.h}${m % 60 ? ` ${m % 60}${u.m}` : ""}`;
  return `${(Math.round(m / 60 / 24 * 10) / 10).toLocaleString(getLang())}${u.d}`;
}

export function ago(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return "—";
  const s = Math.round((now - Date.parse(iso)) / 1000);
  const u = units();
  if (Math.abs(s) < 60) return s >= 0 ? t("just now") : t("in {x}", { x: `<1${u.m}` });
  const m = Math.round(s / 60), h = Math.round(s / 3600), d = Math.round(s / 86400);
  const x = Math.abs(m) < 60 ? `${Math.abs(m)}${u.m}` : Math.abs(h) < 24 ? `${Math.abs(h)}${u.h}` : `${Math.abs(d)}${u.d}`;
  return s >= 0 ? t("{x} ago", { x }) : t("in {x}", { x });
}

/** SLA state from due dates: share of the window consumed, for the progress bar. */
export function slaState(t: { created_at: string; resolution_due: string | null; resolved_at: string | null; status: TicketStatus }, now = Date.now()) {
  if (!t.resolution_due) return null;
  const start = Date.parse(t.created_at), due = Date.parse(t.resolution_due);
  const end = t.resolved_at ? Date.parse(t.resolved_at) : now;
  const used = Math.max(0, (end - start) / Math.max(1, due - start));
  const done = ["resolved", "closed", "cancelled"].includes(t.status);
  return { used, breached: end > due, done, tone: `var(--color-dot-${end > due ? "blocked" : used > 0.75 ? "queued" : "done"})` };
}

/**
 * How a ticket stands against its deadline, in words: "2d late", "3h left" (amber near the end), "4d".
 * For the first reply, pass the ticket with resolution_due / resolved_at set to its first-response times.
 */
export function slaText(ticket: Parameters<typeof slaState>[0], now = Date.now()): { text: string; tone: "late" | "soon" | "ok" } | null {
  const s = slaState(ticket, now);
  if (!s || (s.done && !ticket.resolved_at)) return null; // cancelled without an end: it is neither on time nor late
  const m = Math.floor(Math.abs(Date.parse(ticket.resolution_due!) - (ticket.resolved_at ? Date.parse(ticket.resolved_at) : now)) / 60_000);
  const x = m < 1 ? `<${duration(1)}` : duration(m < 60 ? m : m < 1440 ? m - (m % 60) : m - (m % 1440)); // the largest unit is enough
  if (s.breached) return { text: t("{x} late", { x }), tone: s.done ? "ok" : "late" };
  if (s.done || ticket.resolved_at) return { text: t("On time"), tone: "ok" };
  return m >= 1440 && s.used <= 0.75 ? { text: x, tone: "ok" } : { text: t("{x} left", { x }), tone: s.used > 0.75 ? "soon" : "ok" };
}

export const ticketRef = (n: number) => `TCK-${String(n).padStart(4, "0")}`;
