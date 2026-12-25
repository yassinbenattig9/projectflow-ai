import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Search } from "../../components/icons";
import { Avatar, Empty, Page, PageHeader, QueryError, Spinner } from "../../components/ui";
import { ago } from "../../lib/data";
import { PAGE, after, flatten, likeText, nextCursor, type Cursor } from "../../lib/lists";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { Contact } from "./data";

type Row = Contact & { tickets: { count: number }[] };

/** People outside the workspace who write in: from the portal, the widget, email, or added by the team. */
export default function Contacts() {
  const me = useMe();
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => { const h = setTimeout(() => setTerm(q.trim().toLowerCase()), 250); return () => clearTimeout(h); }, [q]);
  const list = useInfiniteQuery({
    queryKey: ["contacts", me.orgId, "list", term], enabled: me.isStaff,
    initialPageParam: undefined as Cursor | undefined, placeholderData: keepPreviousData,
    queryFn: async ({ pageParam }) => {
      let query = supabase.from("contacts").select("*, tickets!tickets_contact_id_fkey(count)").eq("org_id", me.orgId).is("merged_into", null)
        .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(PAGE);
      if (term) query = query.ilike("search", likeText(term));
      if (pageParam) query = query.or(after("created_at", false, pageParam));
      const { data, error } = await query;
      if (error) throw error;
      return data as unknown as Row[];
    },
    getNextPageParam: (last) => nextCursor(last, (r) => r.created_at),
  });
  const rows = flatten(list.data?.pages);
  if (!me.isStaff) return <Page><Empty title={t("Only the support team can see customers.")} /></Page>;
  return (
    <Page>
      <PageHeader title={t("Customers")}>{t("People without an account who write to you. They only ever see their own requests.")}</PageHeader>
      <label className="relative mb-4 block max-w-sm">
        <span className="sr-only">{t("Search customers")}</span>
        <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dim" />
        <input className="field !pl-8" placeholder={t("Name, email or company")} value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      {list.isError && !list.data ? <QueryError error={list.error} onRetry={() => list.refetch()} />
        : list.isPending ? <div className="space-y-2">{Array.from({ length: 6 }, (_, i) => <div key={i} className="skeleton h-14" />)}</div>
        : !rows.length ? (
          <Empty title={term ? t("No customer matches “{q}”", { q: q.trim() }) : t("No customers yet")} action={term ? undefined : <Link to="/app/tickets/new" className="btn btn-ghost">{t("Create a request for a customer")}</Link>}>
            {term ? t("Try another word.") : t("They appear here after their first request from the portal or by email, or when you create one for them.")}
          </Empty>
        ) : (<>
          <ul className="card divide-y divide-line" aria-label={t("Customers")}>
            {rows.map((c) => (
              <li key={c.id}>
                <Link to={`/app/contacts/${c.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-fg/[.025]">
                  <Avatar name={c.full_name || c.email} size={30} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-[14px] font-medium"><span className="truncate">{c.full_name || c.email}</span>{c.is_blocked && <Blocked />}</span>
                    <span className="block truncate text-[12.5px] text-mute">{[c.full_name && c.email, c.company].filter(Boolean).join(" · ")}</span>
                  </span>
                  <span className="shrink-0 text-right text-[12.5px] text-mute">
                    <span className="block tabular">{t((c.tickets[0]?.count ?? 0) === 1 ? "{n} request" : "{n} requests", { n: c.tickets[0]?.count ?? 0 })}</span>{ago(c.created_at)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {list.hasNextPage && <button type="button" className="btn btn-ghost mt-4" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>{list.isFetchingNextPage ? <Spinner /> : t("Load more")}</button>}
        </>)}
    </Page>
  );
}
export const Blocked = () => <span className="rounded-md bg-bad-soft px-1.5 py-0.5 text-[11.5px] font-medium text-bad">{t("Blocked")}</span>;
