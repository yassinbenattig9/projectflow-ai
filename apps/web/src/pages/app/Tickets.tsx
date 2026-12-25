import { keepPreviousData, useInfiniteQuery, useQueries, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Search, X } from "../../components/icons";
import { Button, Dialog, Empty, FilterMenu, IconButton, Menu, type MenuItem, Page, PageHeader, PriorityTag, QueryError, Skeleton, SlaText, Spinner, useConfirm, useNow, useToast } from "../../components/ui";
import { must, plural } from "../../features/admin/kit";
import { requesterName } from "../../features/contacts/name";
import { useTicketChanges } from "../../features/tickets/changes";
import { ROW, useStatuses, useViews, type Row, type SavedView } from "../../features/tickets/data";
import { FILTER_KEYS, VIEWS, afterRow, applyFilters, readFilters, saveTrail, type Filters, type Sort, type View } from "../../features/tickets/lib";
import { MergeDialog } from "../../features/tickets/Merge";
import { useDebounced } from "../../features/tickets/pick";
import { OwnerMenu, PriorityMenu, StatusChip, StatusMenu, openMenu, ownerItems, readStatus, statusItems, statusText, type Patch } from "../../features/tickets/Status";
import { LABEL_COLORS, useLabels } from "../../features/work/data";
import { PRIORITY, ago, ticketRef, useCatalog, useLive, usePeople } from "../../lib/data";
import { PAGE, flatten, nextCursor, type Cursor } from "../../lib/lists";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { useShortcuts } from "../../lib/shortcuts";
import { supabase } from "../../lib/supabase";
import type { Priority } from "../../lib/types";

const VIEW_LABEL: Record<View, () => string> = { open: () => t("Open"), mine: () => t("Mine"), queued: () => t("Queue"), done: () => t("Resolved##count"), all: () => t("All") };
const COLUMNS: { sort: Sort; label: () => string; width: string; first?: "desc" }[] = [
  { sort: "number", label: () => t("Reference"), width: "w-[92px]", first: "desc" },
  { sort: "status", label: () => t("Status"), width: "w-[164px]" },
  { sort: "priority", label: () => t("Priority"), width: "w-[96px]", first: "desc" },
  { sort: "resolution_due", label: () => t("Due"), width: "w-[106px]" },
];

/** A tickets query for these filters; `term` searches every status through the shared search index. */
function build(orgId: string, f: Filters, term: string, me: { id: string; isStaff: boolean; isLead: boolean }, head = false) {
  const select = ROW + (f.label ? ", picked:ticket_labels!inner(label_id)" : "");
  const cols = head ? (f.label ? "id, picked:ticket_labels!inner(label_id)" : "id") : select;
  let q: any = term.length > 1 // eslint-disable-line @typescript-eslint/no-explicit-any -- the builder's type changes with every filter
    ? supabase.rpc("search_tickets", { p_org: orgId, p_query: term }, { count: "exact", head }).select(cols)
    : supabase.from("tickets").select(cols, { count: "exact", head }).eq("org_id", orgId);
  q = applyFilters(q, f, me, term.length > 1);
  return f.label ? q.eq("picked.label_id", f.label) : q;
}

export default function Tickets() {
  const me = useMe();
  const nav = useNavigate();
  const here = useLocation();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const f = useMemo(() => readFilters(params), [params]);
  const [q, setQ] = useState(params.get("q") ?? "");
  const term = useDebounced(q);
  const { data: people } = usePeople(me.orgId);
  const { data: catalog } = useCatalog(me.orgId);
  const { data: statuses } = useStatuses(me.orgId);
  const { data: labels = [] } = useLabels(me.orgId);
  const { data: views = [] } = useViews(me.orgId, me.isStaff);
  const changes = useTicketChanges();
  useNow(60_000);
  useLive("tickets", [["tickets", me.orgId]], `org_id=eq.${me.orgId}`);

  const set = (patch: Record<string, string | undefined>) => setParams((old) => {
    const p = new URLSearchParams(old);
    for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k);
    return p;
  }, { replace: true });
  useEffect(() => { if ((params.get("q") ?? "") !== term) set({ q: term || undefined }); }, [term]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useInfiniteQuery({
    queryKey: ["tickets", me.orgId, "list", f, term],
    initialPageParam: undefined as Cursor | undefined, placeholderData: keepPreviousData,
    queryFn: async ({ pageParam }) => {
      let query = build(me.orgId, f, term, me).order(f.sort, { ascending: f.asc, nullsFirst: false }).order("id", { ascending: f.asc }).limit(PAGE);
      if (pageParam) query = query.or(afterRow(f, pageParam));
      const { data, error, count } = await query;
      if (error) throw error;
      return { rows: data as Row[], count: count as number | null };
    },
    getNextPageParam: (last) => nextCursor(last.rows, (r) => (r[f.sort] == null ? null : String(r[f.sort]))),
  });
  const rows = flatten(list.data?.pages.map((p) => p.rows));
  const total = list.data?.pages[0]?.count ?? null;

  // ─── how many in each view: head requests, no rows
  const tabs = VIEWS.filter((v) => me.isStaff || (v !== "queued" && v !== "mine"));
  const counted: { key: string; filters: Filters }[] = [
    ...tabs.filter((v) => v !== "done" && v !== "all").map((v) => ({ key: v, filters: readFilters(new URLSearchParams({ view: v })) })),
    ...views.slice(0, 12).map((v) => ({ key: v.id, filters: readFilters(new URLSearchParams(v.filters)) })),
  ];
  const counts = useQueries({ queries: counted.map((c) => ({
    queryKey: ["tickets", me.orgId, "count", c.filters], staleTime: 30_000,
    queryFn: async () => { const { count, error } = await build(me.orgId, c.filters, "", me, true); if (error) throw error; return count as number; },
  })) });
  const countOf = (key: string) => counts[counted.findIndex((c) => c.key === key)]?.data;

  // ─── selection and keyboard
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [cursor, setCursor] = useState(-1);
  const scope = JSON.stringify([f, term]);
  useEffect(() => { setPicked(new Set()); setCursor(-1); }, [scope]);
  const selected = rows.filter((r) => picked.has(r.id));
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  const table = useRef<HTMLDivElement>(null);
  const move = (d: 1 | -1) => setCursor((c) => {
    const n = Math.max(0, Math.min(rows.length - 1, c + d));
    table.current?.querySelector<HTMLElement>(`[data-row="${n}"]`)?.scrollIntoView({ block: "nearest" });
    return n;
  });
  const trail = () => saveTrail(rows.map((r) => r.id), here.pathname + here.search);
  const go = (id: string) => { trail(); nav(`/app/tickets/${id}`); };
  const act = (kind: "status" | "owner" | "priority" | "label") => openMenu(kind, picked.size ? document.getElementById("bulk-bar") : table.current?.querySelector(`[data-row="${cursor}"]`));
  useShortcuts([
    { keys: "j", label: t("Next ticket"), run: () => move(1) }, { keys: "k", label: t("Previous ticket"), run: () => move(-1) },
    { keys: "Enter", label: t("Open the ticket"), run: () => { const r = rows[cursor]; if (r) go(r.id); } },
    ...(me.isStaff ? [
      { keys: "x", label: t("Select the ticket"), run: () => { const r = rows[cursor]; if (r) toggle(r.id); } },
      { keys: "s", label: t("Change status"), run: () => act("status") }, { keys: "a", label: t("Change owner"), run: () => act("owner") },
      { keys: "p", label: t("Change priority"), run: () => act("priority") },
    ] : []),
  ]);
  const [confirm, confirmDialog] = useConfirm();
  const [merging, setMerging] = useState(false);
  const bulk = async (p: Patch) => {
    if (p.status === "closed" && !(await confirm({ title: plural(selected.length, t("Close {n} ticket?", { n: selected.length }), t("Close {n} tickets?", { n: selected.length })), body: t("Their requesters are told they are closed. You can undo it right after."), action: t("Close") }))) return;
    if (await changes.change(selected.map((r) => r.id), p)) setPicked(new Set());
  };

  // ─── saved views
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);
  const activeView = views.find((v) => FILTER_KEYS.every((k) => (v.filters[k] ?? "") === (params.get(k) ?? "")) && Object.keys(v.filters).length > 0);
  const extra = ["due", "owner", "priority", "status", "label", "app"].filter((k) => params.get(k));
  const removeView = async (v: SavedView) => {
    if (!(await confirm({ title: t("Delete the view “{name}”?", { name: v.name }), body: v.shared ? t("It disappears for the whole team. No ticket changes.") : t("No ticket changes."), action: t("Delete view"), danger: true }))) return;
    try { await must(supabase.from("ticket_views").delete().eq("id", v.id)); setParams({}); qc.invalidateQueries({ queryKey: ["ticket-views"] }); } catch (e) { toast((e as Error).message, "bad"); }
  };

  const filterMenu = (key: "due" | "owner" | "priority" | "status" | "label" | "app", label: string, items: MenuItem[]) => (
    <FilterMenu label={label} value={params.get(key) ?? ""} items={items} onSelect={(id) => set({ [key]: id || undefined })} />
  );
  const allCores = ["new", "queued", "assigned", "in_progress", "pending_user", "resolved", "closed", "cancelled"] as const;
  const heading = (c: { sort: Sort; label: () => string; width: string; first?: "desc" }, className?: string) => {
    const on = f.sort === c.sort, asc = on ? !f.asc : c.first !== "desc";
    return (
      <th key={c.sort} scope="col" className={clsx("px-2 font-normal", c.width, className)} aria-sort={on ? (f.asc ? "ascending" : "descending") : undefined}>
        <button type="button" className={clsx("inline-flex min-h-8 items-center gap-1 hover:text-fg", on && "font-medium text-fg")} onClick={() => set({ sort: `${c.sort}.${asc ? "asc" : "desc"}` })}>
          {c.label()}<span aria-hidden className={clsx("text-micro", !on && "opacity-0")}>{f.asc ? "↑" : "↓"}</span>
        </button>
      </th>
    );
  };
  const appOf = (id: string | null) => catalog?.apps.find((a) => a.id === id);
  const chips = (r: Row) => r.ticket_labels.flatMap((x) => labels.find((l) => l.id === x.label_id) ?? []);
  const labelDots = (r: Row) => chips(r).map((l) => (
    <span key={l.id} className="inline-flex max-w-24 shrink-0 items-center gap-1 text-small text-mute"><span className="size-1.5 shrink-0 rounded-full" style={{ background: LABEL_COLORS[l.color] }} aria-hidden /><span className="truncate">{l.name}</span></span>
  ));

  return (
    <Page wide>
      <PageHeader title={me.isStaff ? t("Tickets") : t("My requests")}
        actions={me.isStaff && <Link to="/app/tickets/satisfaction" className="btn btn-quiet btn-sm">{t("Satisfaction")}</Link>}
        tabs={
          <nav className="flex items-center gap-1" aria-label={t("Ticket views")}>
            {tabs.map((v) => {
              const on = !activeView && f.view === v;
              return <button key={v} type="button" aria-current={on ? "page" : undefined} onClick={() => setParams({ view: v })}
                className={clsx("inline-flex min-h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-body font-medium", on ? "bg-fg/[.08] text-fg" : "text-mute hover:text-fg")}>
                {VIEW_LABEL[v]()}{countOf(v) != null && <span className="text-small font-normal text-mute tabular">{countOf(v)}</span>}
              </button>;
            })}
            {views.map((v) => (
              <span key={v.id} className={clsx("inline-flex min-h-8 items-center rounded-lg", activeView?.id === v.id ? "bg-fg/[.08] text-fg" : "text-mute hover:text-fg")}>
                <button type="button" aria-current={activeView?.id === v.id ? "page" : undefined} className="inline-flex min-h-8 items-center gap-1.5 whitespace-nowrap px-2.5 text-body font-medium"
                  title={v.shared ? t("Shared with the team by {name}", { name: people?.get(v.owner_id)?.full_name ?? t("former member") }) : t("Only you see this view")} onClick={() => setParams(v.filters)}>
                  {v.name}{countOf(v.id) != null && <span className="text-small font-normal text-mute tabular">{countOf(v.id)}</span>}
                </button>
                {activeView?.id === v.id && (v.owner_id === me.id || (v.shared && me.isLead)) && <IconButton label={t("Delete view")} size="sm" onClick={() => removeView(v)}><X size={13} /></IconButton>}
              </span>
            ))}
          </nav>
        } />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="relative w-full sm:w-64">
          <span className="sr-only">{t("Search tickets")}</span>
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-mute" />
          <input type="search" className="field !pl-8" placeholder={me.isStaff ? t("Title, TCK-… or requester") : t("Search title or TCK-…")} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        {me.isStaff && filterMenu("due", t("Due"), [{ id: "late", label: t("Late") }, { id: "today", label: t("Due today") }])}
        {me.isStaff && filterMenu("owner", t("Owner"), [{ id: "me", label: t("Me") }, { id: "none", label: t("Unassigned") }, ...ownerItems(people, me.id).filter((x) => x.id !== me.id)])}
        {filterMenu("status", t("Status"), allCores.flatMap((c) => statusItems([c], statuses).map((x) => ({ ...x, id: x.id.split(":")[1] ?? x.id }))))}
        {filterMenu("priority", t("Priority"), (Object.keys(PRIORITY) as Priority[]).map((p) => ({ id: p, label: PRIORITY[p].label })))}
        {(catalog?.apps.length ?? 0) > 0 && filterMenu("app", t("Application"), catalog!.apps.map((a) => ({ id: a.id, label: a.name })))}
        {me.isStaff && labels.length > 0 && filterMenu("label", t("Label"), labels.map((l) => ({ id: l.id, label: l.name })))}
        {extra.length > 0 && <Button variant="quiet" size="sm" onClick={() => setParams({ view: f.view })}>{t("Clear filters")}</Button>}
        {me.isStaff && !activeView && (extra.length > 0 || params.get("sort")) && <Button variant="quiet" size="sm" onClick={() => setSaving(true)}>{t("Save view")}</Button>}
        <span className="ml-auto text-small text-mute tabular" aria-live="polite">{total != null && (term.length > 1 ? t("{n} found in all statuses", { n: total }) : plural(total, t("{n} ticket", { n: total }), t("{n} tickets", { n: total })))}</span>
      </div>

      {list.isError && !list.data ? <QueryError error={list.error} onRetry={() => list.refetch()} />
        : list.isPending ? <Skeleton rows={10} className="h-10" />
        : rows.length === 0 ? (
          <Empty title={term ? t("No ticket matches “{q}”", { q: term }) : extra.length ? t("No ticket matches these filters") : t("Nothing here")}
            action={extra.length > 0 && !term ? <Button variant="ghost" onClick={() => setParams({ view: f.view })}>{t("Clear filters")}</Button> : undefined}>
            {term ? t("Try another word or clear the filters.") : extra.length ? undefined : f.view === "queued" ? t("The queue is empty: every ticket has an owner.") : t("Tickets will show up here as soon as they're created.")}
          </Empty>
        ) : (
          <div ref={table} className={clsx(list.isPlaceholderData && "opacity-60")}>
            {/* phones: one card per ticket */}
            <ul className="card divide-y divide-line md:hidden" aria-label={t("Ticket list")}>
              {rows.map((r) => {
                const owner = r.assignee_id ? people?.get(r.assignee_id) : null;
                return (
                  <li key={r.id} className="flex items-start">
                    {me.isStaff && <label className="grid min-h-11 min-w-11 place-items-center"><input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r.id)} aria-label={t("Select {ref}", { ref: ticketRef(r.number) })} /></label>}
                    <Link to={`/app/tickets/${r.id}`} onClick={trail} className={clsx("block min-w-0 flex-1 py-3 pr-4", !me.isStaff && "pl-4")}>
                      <span className="flex items-baseline gap-2"><span className="min-w-0 flex-1 truncate font-medium">{r.title}</span><SlaText ticket={r} /></span>
                      <span className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-small text-mute">
                        <span className="tabular">{ticketRef(r.number)}</span><StatusChip ticket={r} statuses={statuses} mine={r.requester_id === me.id} />
                        {r.priority !== "normal" && <PriorityTag priority={r.priority} />}
                        <span>{owner ? owner.full_name : t("Unassigned")}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>

            <div className="card hidden md:block">
              <table className="w-full table-fixed text-left text-body">
                <thead className="border-b border-line text-small text-mute">
                  <tr className="h-9">
                    {me.isStaff && <th scope="col" className="w-10 pl-3"><input type="checkbox" aria-label={t("Select all loaded tickets")} checked={selected.length === rows.length} ref={(el) => { if (el) el.indeterminate = selected.length > 0 && selected.length < rows.length; }}
                      onChange={() => setPicked(selected.length === rows.length ? new Set() : new Set(rows.map((r) => r.id)))} /></th>}
                    {heading(COLUMNS[0]!, me.isStaff ? undefined : "pl-4")}
                    <th scope="col" className="px-2 font-normal">{t("Title")}</th>
                    {COLUMNS.slice(1).map((c) => heading(c))}
                    <th scope="col" className="hidden w-[136px] px-2 font-normal min-[1400px]:table-cell">{t("Application")}</th>
                    <th scope="col" className="w-[150px] px-2 font-normal">{t("Owner")}</th>
                    {heading({ sort: "updated_at", label: () => t("Updated"), width: "w-[104px]", first: "desc" }, "hidden lg:table-cell")}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const app = appOf(r.application_id), one = (p: Patch) => void changes.change([r.id], p);
                    return (
                      <tr key={r.id} data-row={i} aria-current={i === cursor || undefined}
                        className={clsx(me.isStaff ? "h-13" : "h-11", "border-b border-line last:border-0", picked.has(r.id) ? "bg-fg/[.05]" : "hover:bg-fg/[.025]", i === cursor && "outline outline-2 -outline-offset-2 outline-focus")}>
                        {me.isStaff && <td className="pl-3"><input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r.id)} aria-label={t("Select {ref}", { ref: ticketRef(r.number) })} /></td>}
                        <td className={clsx("whitespace-nowrap px-2 text-small text-mute tabular", !me.isStaff && "pl-4")}>{ticketRef(r.number)}</td>
                        <td className="px-2">
                          <span className="flex items-baseline gap-2">
                            <Link to={`/app/tickets/${r.id}`} onClick={trail} className="min-w-0 truncate font-medium hover:underline" title={r.title}>{r.title}</Link>
                            {labelDots(r)}
                          </span>
                          {me.isStaff && <span className="block truncate text-small text-mute">{requesterName(r, people)}</span>}
                        </td>
                        <td className="px-2"><StatusMenu ticket={r} me={me} statuses={statuses} onChange={one} /></td>
                        <td className="px-2"><PriorityMenu ticket={r} me={me} onChange={one} /></td>
                        <td className="px-2"><SlaText ticket={r} /></td>
                        <td className="hidden px-2 text-mute min-[1400px]:table-cell">{app && <span className="flex items-center gap-1.5"><span className="size-1.5 shrink-0 rounded-full" style={{ background: app.color }} /><span className="truncate">{app.name}</span></span>}</td>
                        <td className="px-2"><OwnerMenu ticket={r} me={me} people={people} onChange={one} /></td>
                        <td className="hidden px-2 text-small text-mute lg:table-cell">{ago(r.updated_at)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {list.hasNextPage && (
              <div className="mt-3 flex items-center justify-center gap-3">
                {list.isFetchNextPageError && <span role="alert" className="text-bad">{t("We couldn't load this.")}</span>}
                <button type="button" className="btn btn-ghost" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>{list.isFetchingNextPage ? <Spinner /> : list.isFetchNextPageError ? t("Try again") : t("Load more")}</button>
              </div>
            )}
          </div>
        )}

      {selected.length > 0 && (
        <div id="bulk-bar" role="region" aria-label={t("Selected tickets")} className="fixed inset-x-0 bottom-[calc(var(--bottombar,0px)+1rem)] z-30 mx-auto flex w-fit max-w-[calc(100%-1.5rem)] flex-wrap items-center justify-center gap-1.5 rounded-xl border border-line-strong bg-surface p-2 shadow-dialog">
          <span className="px-2 font-medium tabular" aria-live="polite">{t("{n} selected", { n: selected.length })}</span>
          <span data-menu="status"><Menu label={t("Status")} button={t("Status")} className="btn btn-ghost btn-sm" onSelect={(id) => void bulk(readStatus(id))} items={statusItems(["in_progress", "pending_user", "resolved"], statuses)} /></span>
          <span data-menu="owner"><Menu label={t("Owner")} button={t("Owner")} className="btn btn-ghost btn-sm" onSelect={(id) => void bulk({ assignee_id: id === "none" ? null : id })}
            items={me.isLead ? [...ownerItems(people, me.id), { id: "none", label: t("Back to the queue") }] : [{ id: me.id, label: t("Take them") }]} /></span>
          <span data-menu="priority"><Menu label={t("Priority")} button={t("Priority")} className="btn btn-ghost btn-sm" onSelect={(p) => void bulk({ priority: p as Priority })} items={(Object.keys(PRIORITY) as Priority[]).map((p) => ({ id: p, label: PRIORITY[p].label }))} /></span>
          {labels.length > 0 && <span data-menu="label"><Menu label={t("Label")} button={t("Label")} className="btn btn-ghost btn-sm" onSelect={(id) => void bulk(selected.every((r) => r.ticket_labels.some((l) => l.label_id === id)) ? { remove_label: id } : { add_label: id })}
            items={labels.map((l) => ({ id: l.id, label: l.name, hint: selected.every((r) => r.ticket_labels.some((x) => x.label_id === l.id)) ? t("Remove") : undefined, icon: <span className="size-2 rounded-full" style={{ background: LABEL_COLORS[l.color] }} /> }))} /></span>}
          {selected.length > 1 && <Button variant="ghost" size="sm" onClick={() => setMerging(true)}>{t("Merge")}</Button>}
          {me.isLead && <Button variant="ghost" size="sm" loading={changes.busy} onClick={() => void bulk({ status: "closed", status_id: null })}>{t("Close")}</Button>}
          <IconButton label={t("Clear selection")} size="sm" onClick={() => setPicked(new Set())}><X size={14} /></IconButton>
        </div>
      )}
      <MergeDialog key={selected.map((r) => r.id).join()} open={merging} onClose={() => setMerging(false)} drops={selected} among={selected} changes={changes} onMerged={() => setPicked(new Set())} />
      <SaveView open={saving} onClose={() => setSaving(false)} orgId={me.orgId} filters={Object.fromEntries(FILTER_KEYS.flatMap((k) => (params.get(k) ? [[k, params.get(k)!]] : [])))}
        text={extra.map((k) => (k === "status" ? statusText((allCores as readonly string[]).includes(f.status!) ? (f.status as "new") : statuses?.find((s) => s.id === f.status)?.core ?? "new", f.status, statuses).label : "")).filter(Boolean).join(", ")} />
      {changes.bar}
      {confirmDialog}
    </Page>
  );
}

function SaveView({ open, onClose, orgId, filters, text }: { open: boolean; onClose: () => void; orgId: string; filters: Record<string, string>; text: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setName(text); setShared(false); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    setBusy(true);
    try { await must(supabase.from("ticket_views").insert({ org_id: orgId, name: name.trim(), filters, shared })); await qc.invalidateQueries({ queryKey: ["ticket-views"] }); onClose(); }
    catch (e) { toast((e as Error).message, "bad"); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title={t("Save view")} footer={<><Button variant="ghost" onClick={onClose}>{t("Cancel")}</Button><Button disabled={!name.trim()} loading={busy} onClick={save}>{t("Save view")}</Button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void save(); }}>
        <div><label className="label" htmlFor="view-name">{t("Name")}</label><input id="view-name" className="field" autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("e.g. Late network tickets")} /></div>
        <label className="flex min-h-8 cursor-pointer items-center gap-2"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> {t("Share with the whole support team")}</label>
      </form>
    </Dialog>
  );
}
