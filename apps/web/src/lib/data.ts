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
      const { data, error } = await supabase
        .from("memberships")
        .select("role, availability, profiles!memberships_user_id_fkey(*)")
        .eq("org_id", orgId);
      if (error) throw error;
      const list = (data as unknown as { role: Person["role"]; availability: Availability; profiles: Profile }[]).map(
        (m) => ({ ...m.profiles, role: m.role, availability: m.availability }),
      );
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
        supabase.from("applications").select("id, name, color").eq("org_id", orgId).eq("is_active", true).order("name"),
        supabase.from("intervention_types").select("id, name, application_id, default_minutes").eq("org_id", orgId).eq("is_active", true).order("name"),
      ]);
      if (apps.error) throw apps.error;
      if (types.error) throw types.error;
      return { apps: apps.data, types: types.data };
    },
  });
}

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
  new: { get label() { return t("New"); }, tone: "#8a94a6" },
  queued: { get label() { return t("Queued"); }, tone: "#e0a13a" },
  assigned: { get label() { return t("Assigned"); }, tone: "#7f9ccf" },
  in_progress: { get label() { return t("In progress"); }, tone: "#3e6fd8" },
  pending_user: { get label() { return t("Waiting on you"); }, tone: "#b07cc6" },
  resolved: { get label() { return t("Resolved"); }, tone: "#1fa86b" },
  closed: { get label() { return t("Closed"); }, tone: "#8a94a6" },
  cancelled: { get label() { return t("Cancelled"); }, tone: "#b8bfcb" },
};
export const OPEN_STATUSES: TicketStatus[] = ["new", "queued", "assigned", "in_progress", "pending_user"];

export const PRIORITY: Record<Priority, { label: string; tone: string; weight: number }> = {
  low: { get label() { return t("Low"); }, tone: "#a0a8b5", weight: 1 },
  normal: { get label() { return t("Normal"); }, tone: "#5b6576", weight: 2 },
  high: { get label() { return t("High"); }, tone: "#e0a13a", weight: 3 },
  critical: { get label() { return t("Critical"); }, tone: "#ff4f6d", weight: 5 },
};

export const COLUMNS: { id: TaskStatus; label: string; tone: string }[] = [
  { id: "todo", get label() { return t("To do"); }, tone: "#7f9ccf" },
  { id: "in_progress", get label() { return t("In progress"); }, tone: "#3e6fd8" },
  { id: "blocked", get label() { return t("Blocked"); }, tone: "#ff4f6d" },
  { id: "done", get label() { return t("Done"); }, tone: "#5fd3a0" },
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
  return { used, breached: end > due, done, tone: end > due ? "#ff4f6d" : used > 0.75 ? "#e0a13a" : "#1fa86b" };
}

export const ticketRef = (n: number) => `TCK-${String(n).padStart(4, "0")}`;
