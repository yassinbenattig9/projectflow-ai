/** Ticket data shared by the list, the ticket page and settings. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { getLang } from "../../lib/prefs";
import { supabase } from "../../lib/supabase";
import type { Priority, Ticket, TicketStatus } from "../../lib/types";
import { must } from "../admin/kit";
import { TICKET_CONTACT, type ContactName } from "../contacts/name";
import type { StatusRow } from "./lib";

export type Row = Ticket & { contacts: ContactName | null; ticket_labels: { label_id: string }[]; status_id: string | null; merged_into: string | null; rating_comment: string | null };
export const ROW = `*, ${TICKET_CONTACT}, ticket_labels(label_id)`;

/** The workspace's own statuses; empty until someone adds or renames one. */
export function useStatuses(orgId: string) {
  return useQuery({
    queryKey: ["ticket-statuses", orgId], staleTime: 60_000,
    queryFn: async () => (await must(supabase.from("ticket_statuses").select("*").eq("org_id", orgId).order("position").order("created_at"))) as StatusRow[],
  });
}

export interface Canned {
  id: string; owner_id: string | null; title: string; category: string; body: string; body_fr: string;
  set_status: TicketStatus | null; set_status_id: string | null; set_priority: Priority | null;
}
export function useCanned(orgId: string, enabled = true) {
  return useQuery({
    queryKey: ["canned", orgId], staleTime: 60_000, enabled,
    queryFn: async () => (await must(supabase.from("canned_replies").select("*").eq("org_id", orgId).order("category").order("title"))) as Canned[],
  });
}
/** The text in the reader's language when it was written, else the other one. */
export const cannedText = (c: Canned, lang: string = getLang()) => (lang === "fr" ? c.body_fr || c.body : c.body || c.body_fr);

export interface SavedView { id: string; owner_id: string; name: string; filters: Record<string, string>; shared: boolean }
export function useViews(orgId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["ticket-views", orgId], enabled, staleTime: 60_000,
    queryFn: async () => (await must(supabase.from("ticket_views").select("*").eq("org_id", orgId).order("name"))) as SavedView[],
  });
}

export interface Link { ticket_id: string; other_id: string; kind: LinkKind }
export type LinkKind = "related" | "blocks" | "duplicate" | "incident";
export interface LinkedTicket { id: string; number: number; title: string; status: TicketStatus; status_id: string | null }
export function useLinks(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ["ticket-links", id], enabled,
    queryFn: async () => {
      const links = await must(supabase.from("ticket_links").select("ticket_id, other_id, kind").or(`ticket_id.eq.${id},other_id.eq.${id}`)) as Link[];
      const ids = links.map((l) => (l.ticket_id === id ? l.other_id : l.ticket_id));
      const rows = ids.length ? await must(supabase.from("tickets").select("id, number, title, status, status_id").in("id", ids)) as LinkedTicket[] : [];
      return links.flatMap((l) => { const t = rows.find((r) => r.id === (l.ticket_id === id ? l.other_id : l.ticket_id)); return t ? [{ ...l, out: l.ticket_id === id, ticket: t }] : []; });
    },
  });
}

/** Open tickets that look like the same request. */
export function useSimilar(orgId: string, text: string, ticket: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["ticket-similar", orgId, ticket, text], enabled: enabled && text.trim().length > 8, staleTime: 60_000,
    queryFn: async () => (await must(supabase.rpc("ticket_similar", { p_org: orgId, p_text: text, p_ticket: ticket }))) as { id: string; number: number; title: string; status: TicketStatus; created_at: string }[],
  });
}

/** Everything that shows tickets, after a change. */
export function useRefreshTickets() {
  const qc = useQueryClient();
  return () => { for (const k of ["tickets", "ticket", "comments", "events", "ticket-links", "ticket-watchers", "ticket-similar", "approvals"]) void qc.invalidateQueries({ queryKey: [k] }); };
}

/**
 * Who else has this ticket open, and whether they are writing. A private channel: only staff who can open the ticket may join
 * (policies on realtime.messages). Without realtime the page works the same, minus the warning.
 */
export function usePresence(ticketId: string, me: { id: string; full_name: string }, enabled: boolean, typing: boolean) {
  const [others, setOthers] = useState<{ id: string; name: string; typing: boolean }[]>([]);
  const channel = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const state = useRef(typing);
  state.current = typing;
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const ch = supabase.channel(`ticket:${ticketId}`, { config: { private: true, presence: { key: me.id } } });
    ch.on("presence", { event: "sync" }, () => {
      const all = ch.presenceState<{ name: string; typing: boolean }>();
      setOthers(Object.entries(all).filter(([id]) => id !== me.id).map(([id, tabs]) => ({ id, name: String(tabs[0]?.name ?? ""), typing: tabs.some((x) => x.typing) })));
    });
    void (async () => {
      await supabase.realtime.setAuth(); // a private channel is refused without the person's token
      if (live) ch.subscribe((s) => { if (s === "SUBSCRIBED") { channel.current = ch; void ch.track({ name: me.full_name, typing: state.current }); } });
    })();
    return () => { live = false; channel.current = null; setOthers([]); void supabase.removeChannel(ch); };
  }, [ticketId, me.id, me.full_name, enabled]);
  useEffect(() => { void channel.current?.track({ name: me.full_name, typing }); }, [typing, me.full_name]);
  return others;
}
