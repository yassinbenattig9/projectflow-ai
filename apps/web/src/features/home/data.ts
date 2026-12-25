import { useQuery } from "@tanstack/react-query";
import { useLive } from "../../lib/data";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { Project, Ticket } from "../../lib/types";
import { applyFilters, readFilters } from "../tickets/lib";

type Me = ReturnType<typeof useMe>;
/** The ticket lists Home counts. Each is an address of the ticket page and is counted with that page's own filter, so the number and the list always agree. */
export const LISTS = { late: "view=mine&due=late", today: "view=mine&due=today", mine: "view=mine", unowned: "view=open&owner=none&due=late", open: "view=open", queued: "view=queued", allLate: "view=open&due=late" };
export const listLink = (l: keyof typeof LISTS) => `/app/tickets?${LISTS[l]}`;

export interface Counted<T> { n: number; rows: T[] }
async function tickets(me: Me, list: keyof typeof LISTS, limit: number): Promise<Counted<Ticket>> {
  const q = supabase.from("tickets").select("*", { count: "exact", head: limit === 0 }).eq("org_id", me.orgId);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supabase's builder type is too deep for applyFilters' generic
  const filtered = applyFilters(q as any, readFilters(new URLSearchParams(LISTS[list])), me) as typeof q;
  const { data, error, count } = await (limit ? filtered.order("resolution_due").order("id").limit(limit) : filtered);
  if (error) throw error;
  return { n: count ?? 0, rows: (data ?? []) as Ticket[] };
}
const none = Promise.resolve({ n: 0, rows: [] });

export const SHOWN = 6;
/** Tickets and project plans waiting for this member of staff. */
export function useNeeds() {
  const me = useMe();
  const key = ["home", me.orgId, me.id];
  useLive("tickets", [key], `org_id=eq.${me.orgId}`);
  useLive("projects", [key], `org_id=eq.${me.orgId}`);
  return useQuery({
    queryKey: [...key, "needs"],
    refetchInterval: 60_000, // a deadline passes without any event
    queryFn: async () => {
      const [late, today, unowned, reviews] = await Promise.all([
        tickets(me, "late", SHOWN), tickets(me, "today", SHOWN), me.isLead ? tickets(me, "unowned", SHOWN) : none as Promise<Counted<Ticket>>,
        me.isLead ? supabase.from("projects").select("id, title", { count: "exact" }).eq("org_id", me.orgId).eq("status", "in_review").order("updated_at").limit(SHOWN) : { data: [], error: null, count: 0 },
      ]);
      if (reviews.error) throw reviews.error;
      return { late, today, unowned, reviews: { n: reviews.count ?? 0, rows: reviews.data as Pick<Project, "id" | "title">[] } };
    },
  });
}

/** My open tickets, soonest deadline first. The first 50: the ticket page has the rest. */
export function useMyTickets() {
  const me = useMe();
  return useQuery({ queryKey: ["home", me.orgId, me.id, "mine"], enabled: me.isStaff, queryFn: () => tickets(me, "mine", 50) });
}

export interface Load { id: string; name: string; color: string; availability: string; capacity: number; load: number }
/** The desk as a whole, for leads. */
export function useDesk() {
  const me = useMe();
  return useQuery({
    queryKey: ["home", me.orgId, "desk"],
    enabled: me.isLead,
    refetchInterval: 60_000,
    queryFn: async () => {
      const [open, queued, late, stats] = await Promise.all([tickets(me, "open", 0), tickets(me, "queued", 0), tickets(me, "allLate", 0), supabase.rpc("dashboard_stats", { p_org: me.orgId })]);
      if (stats.error) throw stats.error;
      return { open: open.n, queued: queued.n, late: late.n, agents: (stats.data as { agents: Load[] | null }).agents ?? [] };
    },
  });
}

/** A requester's open requests; those that wait for an answer or a confirmation come first. */
export function useMyRequests() {
  const me = useMe();
  const key = ["home", me.orgId, me.id, "requests"];
  useLive("tickets", [key], `org_id=eq.${me.orgId}`);
  return useQuery({
    queryKey: key,
    enabled: !me.isStaff,
    queryFn: async () => {
      const { data, error, count } = await supabase.from("tickets").select("*", { count: "exact" }).eq("org_id", me.orgId).eq("requester_id", me.id)
        .in("status", ["new", "queued", "assigned", "in_progress", "pending_user", "resolved"]).order("updated_at", { ascending: false }).limit(50);
      if (error) throw error;
      const waits = (x: Ticket) => Number(x.status === "pending_user" || x.status === "resolved");
      return { n: count ?? 0, rows: (data as Ticket[]).sort((a, b) => waits(b) - waits(a)) };
    },
  });
}
