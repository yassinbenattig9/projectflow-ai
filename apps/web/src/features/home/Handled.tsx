import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Sparkle } from "../../components/icons";
import { Avatar } from "../../components/ui";
import { ago, useLive, usePeople } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";

interface HandledEvent {
  id: number; type: string; actor_id: string | null; to_value: string | null; created_at: string; contact_id: string | null;
  tickets: { id: string; number: number; title: string; requester_id: string | null };
}

/** Tickets routed and closed in the last 24 hours. */
export function useHandled() {
  const me = useMe();
  const key = ["handled", me.orgId];
  useLive("ticket_events", [key], `org_id=eq.${me.orgId}`);
  return useQuery({
    queryKey: key,
    enabled: me.isStaff,
    queryFn: async () => {
      const since = new Date(Date.now() - 24 * 3600_000).toISOString();
      const [list, routed] = await Promise.all([
        supabase.from("ticket_events").select("id, type, actor_id, contact_id, to_value, created_at, tickets!inner(id, number, title, requester_id)")
          .eq("org_id", me.orgId).gte("created_at", since).or("type.eq.assigned,and(type.eq.status,to_value.in.(resolved,closed))")
          .order("created_at", { ascending: false }).limit(6),
        // tickets, not hand-offs: one reassigned twice is still one ticket. shortcut: the API returns 1000 rows at most, count in SQL past that
        supabase.from("ticket_events").select("ticket_id").eq("org_id", me.orgId).eq("type", "assigned").gte("created_at", since),
      ]);
      if (list.error) throw list.error;
      if (routed.error) throw routed.error;
      return { events: list.data as unknown as HandledEvent[], routed: new Set(routed.data.map((r) => r.ticket_id)).size };
    },
  });
}

/** The navy panel: what ProjectFlow (or the team) already did. Shown only when there is something in it. */
export function Handled({ events, routed }: { events: HandledEvent[]; routed: number }) {
  const { data: people } = usePeople(useMe().orgId);
  const first = (id: string | null) => (id ? people?.get(id)?.full_name.split(" ")[0] ?? t("someone") : null);
  const line = (e: HandledEvent): { who: string | null; text: string } => {
    if (e.type === "assigned") {
      const auto = !e.actor_id || e.actor_id === e.tickets.requester_id; // routing ran in the requester's own request
      return { who: e.to_value, text: `→ ${first(e.to_value)} · ${auto ? t("routed automatically") : t("by {name}", { name: first(e.actor_id)! })}` };
    }
    if (e.to_value === "resolved") return { who: e.actor_id, text: e.actor_id ? t("Resolved by {name}", { name: first(e.actor_id)! }) : t("Resolved") };
    if (e.contact_id) return { who: null, text: t("Confirmed fixed by the customer") };
    return { who: e.actor_id, text: e.actor_id ? t(e.actor_id === e.tickets.requester_id ? "Confirmed fixed by {name}" : "Closed by {name}", { name: first(e.actor_id)! }) : t("Closed automatically") };
  };
  return (
    <section className="navy rounded-xl p-5" aria-labelledby="handled-title">
      <h2 id="handled-title" className="text-reading font-semibold">{t("Handled in the last 24 hours")}</h2>
      {routed > 0 && <p className="mt-0.5 text-body text-mute">{t(routed > 1 ? "{n} tickets routed" : "{n} ticket routed", { n: routed })}</p>}
      <ul className="mt-3 divide-y divide-line">
        {events.map((e) => {
          const l = line(e), p = l.who ? people?.get(l.who) : undefined;
          return (
            <li key={e.id}>
              <Link to={`/app/tickets/${e.tickets.id}`} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 py-2.5 text-body hover:bg-fg/[.04]">
                {p ? <Avatar name={p.full_name} color={p.avatar_color} size={24} /> : <span className="grid size-6 place-items-center rounded-full bg-fg/10" aria-hidden><Sparkle size={11} /></span>}
                <span className="min-w-0"><span className="block truncate font-medium">{e.tickets.title}</span><span className="block truncate text-small text-mute">{l.text} · {ago(e.created_at)}</span></span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
