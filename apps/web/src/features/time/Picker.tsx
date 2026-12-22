import { useQuery } from "@tanstack/react-query";
import { useDeferredValue, useEffect, useId, useRef, useState } from "react";
import { Plus, Search } from "../../components/icons";
import { Spinner } from "../../components/ui";
import { OPEN_STATUSES, ticketRef } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { useCategories, type Item } from "./lib";

export interface Pick { key: string; item: Item; label: string; billable: boolean; group: "ticket" | "task" | "category" }

const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** "Add a row": search every open ticket and task I can see, plus the org's time categories. Empty query = my own work. */
export function ItemPicker({ exclude, onPick }: { exclude: Set<string>; onPick: (p: Pick) => void }) {
  const me = useMe();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const query = useDeferredValue(q.trim());
  const opener = useRef<HTMLButtonElement>(null);
  const cats = useCategories(me.orgId);
  useEffect(() => { if (!open) setQ(""); }, [open]);

  const found = useQuery({
    queryKey: ["time", "picker", me.id, query],
    enabled: open,
    staleTime: 30_000,
    queryFn: async () => {
      const num = query.match(/^(?:tck-?)?0*(\d+)$/i);
      let tk = supabase.from("tickets").select("id, number, title").eq("org_id", me.orgId).in("status", OPEN_STATUSES).order("number", { ascending: false }).limit(8);
      // empty query: my own work (assigned tasks via the join), otherwise anything open I can see
      let ts = supabase.from("tasks").select(query ? "id, title" : "id, title, task_assignees!inner(user_id)").eq("org_id", me.orgId).neq("status", "done").order("title").limit(8);
      if (!query) {
        tk = tk.eq("assignee_id", me.id);
        ts = ts.eq("task_assignees.user_id", me.id);
      } else {
        tk = num ? tk.eq("number", Number(num[1])) : tk.ilike("title", like(query));
        ts = ts.ilike("title", like(query));
      }
      const [a, b] = await Promise.all([tk, ts]);
      if (a.error) throw a.error;
      if (b.error) throw b.error;
      return {
        tickets: (a.data as { id: string; number: number; title: string }[]).map((x): Pick => ({ key: `ticket:${x.id}`, group: "ticket", billable: true,
          item: { ticket_id: x.id, task_id: null, category_id: null }, label: `${ticketRef(x.number)} · ${x.title}` })),
        tasks: (b.data as unknown as { id: string; title: string }[]).map((x): Pick => ({ key: `task:${x.id}`, group: "task", billable: true,
          item: { task_id: x.id, ticket_id: null, category_id: null }, label: x.title })),
      };
    },
  });
  const categories = (cats.data ?? []).filter((c) => c.is_active && c.name.toLowerCase().includes(query.toLowerCase()))
    .map((c): Pick => ({ key: `category:${c.id}`, group: "category", billable: c.billable, item: { category_id: c.id, task_id: null, ticket_id: null }, label: c.name }));
  const groups = [
    { label: query ? t("Tickets") : t("My open tickets"), items: found.data?.tickets ?? [] },
    { label: query ? t("Tasks") : t("My tasks"), items: found.data?.tasks ?? [] },
    { label: t("Other time"), items: categories },
  ].map((g) => ({ ...g, items: g.items.filter((x) => !exclude.has(x.key)) })).filter((g) => g.items.length);

  const close = () => { setOpen(false); opener.current?.focus(); };
  if (!open) return <button ref={opener} className="btn btn-ghost btn-sm" onClick={() => setOpen(true)} aria-expanded={false}><Plus size={14} />{t("Add a row")}</button>;
  return (
    <div className="card w-full max-w-[32rem] p-3" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
      <label htmlFor={`${id}-q`} className="label !text-[12.5px]">{t("Find a ticket, task or kind of work")}</label>
      <div className="relative">
        <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dim" />
        <input id={`${id}-q`} className="field !py-2 !pl-9 text-[14px]" autoFocus value={q} onChange={(e) => setQ(e.target.value)}
          placeholder={t("Title or TCK-number")} aria-controls={`${id}-r`} autoComplete="off" />
      </div>
      <div id={`${id}-r`} className="mt-2 max-h-72 overflow-y-auto" aria-live="polite">
        {found.isPending ? <p className="p-2 text-[13px] text-mute"><Spinner size={12} /></p> : groups.length === 0 ? (
          <p className="p-2 text-[13px] text-mute">{query ? t("Nothing open matches “{q}”.", { q: query }) : t("Search for anything open in your workspace.")}</p>
        ) : groups.map((g) => (
          <div key={g.label} className="mb-1">
            <p className="px-2 pb-1 pt-2 text-[11.5px] font-medium uppercase tracking-wide text-dim">{g.label}</p>
            <ul>
              {g.items.map((x) => (
                <li key={x.key}>
                  <button className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-[14px] hover:bg-fg/[.05] focus-visible:bg-fg/[.05]"
                    onClick={() => { onPick(x); close(); }}>{x.label}</button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-end"><button className="btn btn-quiet btn-sm" onClick={close}>{t("Close")}</button></div>
    </div>
  );
}
