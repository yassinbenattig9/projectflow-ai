import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Plus, Search } from "../../components/icons";
import { Avatar, Empty, PageHeader, PriorityTag, QueryError, SlaBar, Spinner, Split, StatusPill } from "../../components/ui";
import { OPEN_STATUSES, PRIORITY, ago, duration, ticketRef, useCatalog, useLive, usePeople } from "../../lib/data";
import { PAGE, after, flatten, likeText, nextCursor, ticketNumber, type Cursor } from "../../lib/lists";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { Priority, Ticket } from "../../lib/types";

const VIEWS = [
  { id: "open", get label() { return t("Open"); } },
  { id: "mine", get label() { return t("Mine"); } },
  { id: "queued", get label() { return t("Queue"); } },
  { id: "done", get label() { return t("Resolved"); } },
  { id: "all", get label() { return t("All"); } },
] as const;
type View = (typeof VIEWS)[number]["id"];

/** Tickets nobody has yet, oldest first: what routing will place as soon as someone qualified frees up. */
function QueueRail({ orgId }: { orgId: string }) {
  const { data: catalog } = useCatalog(orgId);
  const { data = [], isPending, isError, error, refetch } = useQuery({
    queryKey: ["tickets", orgId, "queue-rail"],
    queryFn: async () => {
      const { data, error } = await supabase.from("tickets").select("*").eq("org_id", orgId).eq("status", "queued").order("created_at").limit(8);
      if (error) throw error;
      return data as Ticket[];
    },
  });
  if (isError) return <><p className="eyebrow mb-2">{t("Up next in the queue")}</p><QueryError error={error} onRetry={() => refetch()} compact /></>;
  return (
    <>
      <p className="eyebrow mb-2">{t("Up next in the queue")}</p>
      <h2 className="text-[22px] font-medium tracking-[-0.03em]">{isPending ? "…" : data.length ? t("{n} waiting for a free engineer", { n: data.length }) : t("The queue is empty")}</h2>
      <p className="mt-1 text-[14px] text-mute">{data.length ? t("Each one goes to the best qualified engineer the moment one is free.") : t("Every open ticket already has an owner.")}</p>
      <ul className="mt-4">
        {data.map((x) => (
          <li key={x.id}>
            <Link to={`/app/tickets/${x.id}`} className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 border-b border-line py-3 text-[14px] hover:bg-fg/[.03]">
              <span className="grid size-7 place-items-center rounded-full bg-fg/10 text-[12px] font-semibold" aria-hidden>?</span>
              <span className="min-w-0">
                <span className="block truncate font-medium">{x.title}</span>
                <span className="block truncate text-[12.5px] text-mute">{catalog?.types.find((y) => y.id === x.intervention_type_id)?.name ?? t("Any engineer")} · {PRIORITY[x.priority].label} · {t("queued {x}", { x: ago(x.created_at) })}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

export default function Tickets() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const view = (params.get("view") as View) ?? "open";
  const [q, setQ] = useState("");
  const [prio, setPrio] = useState<Priority | "">("");
  const { data: people } = usePeople(me.orgId);
  const { data: catalog } = useCatalog(me.orgId);
  // the search runs in the database (all pages, not just the loaded ones), a beat after typing stops
  const [term, setTerm] = useState("");
  useEffect(() => { const h = setTimeout(() => setTerm(q.trim()), 250); return () => clearTimeout(h); }, [q]);
  useLive("tickets", [["tickets", me.orgId]], `org_id=eq.${me.orgId}`);

  const list = useInfiniteQuery({
    queryKey: ["tickets", me.orgId, view, prio, term],
    initialPageParam: undefined as Cursor | undefined,
    placeholderData: keepPreviousData,
    queryFn: async ({ pageParam }) => {
      // exact count on the first page only: the filtered set is index-backed (org_id, status, priority)
      let query = supabase.from("tickets").select("*", { count: pageParam ? undefined : "exact" }).eq("org_id", me.orgId)
        .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(PAGE);
      if (view === "open") query = query.in("status", OPEN_STATUSES);
      if (view === "mine") query = me.isStaff ? query.eq("assignee_id", me.id).in("status", OPEN_STATUSES) : query.eq("requester_id", me.id);
      if (view === "queued") query = query.eq("status", "queued");
      if (view === "done") query = query.in("status", ["resolved", "closed"]);
      if (prio) query = query.eq("priority", prio);
      const n = ticketNumber(term);
      if (n !== null) query = query.eq("number", n);
      else if (term) query = query.ilike("title", likeText(term));
      if (pageParam) query = query.or(after("created_at", false, pageParam));
      const { data, error, count } = await query;
      if (error) throw error;
      return { rows: data as Ticket[], count };
    },
    getNextPageParam: (last) => nextCursor(last.rows, (r) => r.created_at),
  });
  const rows = flatten(list.data?.pages.map((p) => p.rows));
  const total = list.data?.pages[0]?.count ?? null;
  const needle = term;
  const appName = (id: string | null) => catalog?.apps.find((a) => a.id === id);

  return (
    <Split railLabel={t("Up next in the queue")} rail={<QueueRail orgId={me.orgId} />}>
      <PageHeader eyebrow={t("Service desk")} title={me.isStaff ? t("Tickets") : t("My requests")}
        actions={<Link to="/app/tickets/new" className="btn btn-solid"><Plus size={15} /> {t("New request")}</Link>} />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex rounded-full border border-line bg-surface p-0.5" role="tablist" aria-label={t("Ticket views")}>
          {VIEWS.filter((v) => me.isStaff || v.id !== "queued").map((v) => (
            <button key={v.id} role="tab" aria-selected={view === v.id} onClick={() => setParams({ view: v.id })}
              className={clsx("rounded-full px-3.5 py-1.5 text-[13.5px] font-medium transition-colors", view === v.id ? "bg-ink text-on-ink" : "text-mute hover:text-fg")}>
              {v.label}
            </button>
          ))}
        </div>
        <label className="relative w-full sm:ml-auto sm:w-auto">
          <span className="sr-only">{t("Search tickets")}</span>
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dim" />
          <input className="field !h-9 !w-full !rounded-full !py-0 !pl-8 text-[14px] sm:!w-60" placeholder={t("Search title or TCK-…")} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <label>
          <span className="sr-only">{t("Priority")}</span>
          <select className="field !h-9 !w-36 !rounded-full !py-0 text-[14px]" value={prio} onChange={(e) => setPrio(e.target.value as Priority | "")}>
            <option value="">{t("All priorities")}</option>
            {(Object.keys(PRIORITY) as Priority[]).map((p) => <option key={p} value={p}>{PRIORITY[p].label}</option>)}
          </select>
        </label>
      </div>

      {list.isError && !list.data ? (
        <QueryError error={list.error} onRetry={() => list.refetch()} />
      ) : list.isPending ? (
        <div className="space-y-2">{Array.from({ length: 8 }, (_, i) => <div key={i} className="skeleton h-14" />)}</div>
      ) : rows.length === 0 ? (
        <Empty title={needle ? t("No ticket matches “{q}”", { q }) : t("Nothing here")} action={<Link to="/app/tickets/new" className="btn btn-ghost">{t("Create a request")}</Link>}>
          {needle ? t("Try another word or clear the filters.") : view === "queued" ? t("The queue is empty: every ticket has an owner.") : t("Tickets will show up here as soon as they're created.")}
        </Empty>
      ) : (
        <>
        {/* phones: one card per ticket; the table needs room */}
        <ul className="card divide-y divide-line md:hidden" aria-label={t("Ticket list")}>
          {rows.map((x) => {
            const owner = x.assignee_id ? people?.get(x.assignee_id) : null;
            return (
              <li key={x.id}>
                <Link to={`/app/tickets/${x.id}`} className="block px-4 py-3 hover:bg-fg/[.025]">
                  <span className="block truncate font-medium"><span className="mr-2 text-[12.5px] font-normal text-mute">{ticketRef(x.number)}</span>{x.title}</span>
                  <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12.5px]">
                    <StatusPill status={x.status} /><PriorityTag priority={x.priority} />
                    <span className="text-mute">{owner ? owner.full_name.split(" ")[0] : t("Unassigned")}</span>
                    <span className="ml-auto text-dim">{ago(x.created_at)}</span>
                  </span>
                  <span className="mt-2 block"><SlaBar ticket={x} /></span>
                </Link>
              </li>
            );
          })}
        </ul>
        <div className="card hidden overflow-x-auto md:block">
          <table className="w-full min-w-[860px] text-left text-[14px]">
            <thead className="border-b border-line text-[12.5px] text-mute">
              <tr>
                <th className="px-4 py-3 font-normal">{t("Ticket")}</th>
                <th className="px-3 py-3 font-normal">{t("Status")}</th>
                <th className="px-3 py-3 font-normal">{t("Priority")}</th>
                <th className="px-3 py-3 font-normal">{t("Application")}</th>
                <th className="px-3 py-3 font-normal">{t("Owner")}</th>
                <th className="px-3 py-3 font-normal">{t("Estimate")}</th>
                <th className="px-3 py-3 font-normal">SLA</th>
                <th className="px-4 py-3 text-right font-normal">{t("Created")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x, i) => {
                const owner = x.assignee_id ? people?.get(x.assignee_id) : null;
                const app = appName(x.application_id);
                return (
                  <tr key={x.id} className="group border-b border-line last:border-0 hover:bg-fg/[.025]" style={{ animation: i < 20 ? `fade .4s ${i * 0.02}s both` : undefined }}>
                    <td className="max-w-[380px] px-4 py-3">
                      <Link to={`/app/tickets/${x.id}`} className="block truncate font-medium hover:underline">
                        <span className="mr-2 text-[12.5px] font-normal text-mute">{ticketRef(x.number)}</span>{x.title}
                      </Link>
                    </td>
                    <td className="px-3 py-3"><StatusPill status={x.status} /></td>
                    <td className="px-3 py-3"><PriorityTag priority={x.priority} /></td>
                    <td className="whitespace-nowrap px-3 py-3 text-mute">{app ? <span className="flex items-center gap-2"><span className="size-1.5 rounded-full" style={{ background: app.color }} />{app.name}</span> : "—"}</td>
                    <td className="px-3 py-3">{owner ? <span className="flex items-center gap-2"><Avatar name={owner.full_name} color={owner.avatar_color} size={22} /><span className="text-mute">{owner.full_name.split(" ")[0]}</span></span> : <span className="text-dim">{t("Unassigned")}</span>}</td>
                    <td className="px-3 py-3 tabular text-mute">{duration(x.estimated_minutes)}</td>
                    <td className="px-3 py-3"><SlaBar ticket={x} compact /></td>
                    <td className="px-4 py-3 text-right text-dim">{ago(x.created_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-[13px] text-mute">
          <span className="tabular" aria-live="polite">{total != null && t("{n} of {total} tickets", { n: rows.length, total })}</span>
          {list.isFetchNextPageError && <span role="alert" className="text-bad">{t("We couldn't load this.")}</span>}
          {list.hasNextPage && (
            <button type="button" className="btn btn-ghost" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>
              {list.isFetchingNextPage ? <Spinner /> : list.isFetchNextPageError ? t("Try again") : t("Load more")}
            </button>
          )}
        </div>
        </>
      )}
    </Split>
  );
}
