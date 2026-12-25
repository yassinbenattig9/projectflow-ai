/** Find one ticket by words, number or requester: used to merge and to link. */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Spinner } from "../../components/ui";
import { ticketRef } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { must } from "../admin/kit";
import type { LinkedTicket } from "./data";
import { StatusChip } from "./Status";

export function useDebounced(value: string, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => { const h = setTimeout(() => setV(value.trim()), ms); return () => clearTimeout(h); }, [value, ms]);
  return v;
}

export function TicketPicker({ not, value, onPick, openOnly }: { not: string[]; value: LinkedTicket | null; onPick: (t: LinkedTicket | null) => void; openOnly?: boolean }) {
  const me = useMe();
  const [q, setQ] = useState("");
  const term = useDebounced(q);
  const { data, isFetching } = useQuery({
    queryKey: ["ticket-pick", me.orgId, term, openOnly], enabled: term.length > 1,
    queryFn: async () => {
      let query = supabase.rpc("search_tickets", { p_org: me.orgId, p_query: term }).select("id, number, title, status, status_id, created_at").is("merged_into", null); // an rpc can only be ordered by a column it returns
      if (openOnly) query = query.not("status", "in", "(closed,cancelled)");
      return await must(query.order("created_at", { ascending: false }).limit(8)) as LinkedTicket[];
    },
  });
  if (value) return (
    <p className="flex items-center gap-2 rounded-lg border border-line px-3 py-2"><span className="text-mute tabular">{ticketRef(value.number)}</span><span className="min-w-0 flex-1 truncate font-medium">{value.title}</span>
      <button type="button" className="text-small underline underline-offset-2" onClick={() => onPick(null)}>{t("Change")}</button></p>
  );
  const rows = (data ?? []).filter((x) => !not.includes(x.id));
  return (
    <div>
      <label className="label" htmlFor="pick-ticket">{t("Which ticket?")}</label>
      <input id="pick-ticket" className="field" autoComplete="off" autoFocus placeholder={t("Title, TCK-… or requester")} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="mt-2 min-h-8" aria-live="polite">
        {isFetching && !data ? <Spinner /> : term.length > 1 && data && !rows.length ? <p className="text-mute">{t("No ticket matches “{q}”", { q: term })}</p> : (
          <ul className="max-h-64 overflow-y-auto">
            {rows.map((x) => (
              <li key={x.id}><button type="button" className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-fg/[.05]" onClick={() => onPick(x)}>
                <span className="text-mute tabular">{ticketRef(x.number)}</span><span className="min-w-0 flex-1 truncate">{x.title}</span><StatusChip ticket={x} />
              </button></li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
