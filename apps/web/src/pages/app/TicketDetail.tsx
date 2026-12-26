import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Lock, Sparkle, Star } from "../../components/icons";
import { Avatar, Button, Dialog, IconButton, Menu, Page, Skeleton, SlaText, Spinner, Split, useNow, useToast } from "../../components/ui";
import { FeaturePanels } from "../../features/Panels";
import { must } from "../../features/admin/kit";
import { APPROVAL_EVENTS, GateBadge, blocks, gateText, useApprovalGate } from "../../features/approvals/gate";
import { contactName, type ContactName } from "../../features/contacts/name";
import { fieldEventText } from "../../features/fields";
import { downloadUrl, type Attachment } from "../../features/files/data";
import { Chevron, Paperclip } from "../../features/files/icons";
import { Composer, type ComposerHandle } from "../../features/tickets/Composer";
import { MergeDialog } from "../../features/tickets/Merge";
import { Links, ProblemBar, Routing, Watchers } from "../../features/tickets/Side";
import { OwnerMenu, PriorityMenu, StatusMenu, openMenu, statusText } from "../../features/tickets/Status";
import { useTicketChanges } from "../../features/tickets/changes";
import { usePresence, useRefreshTickets, useStatuses, type Row } from "../../features/tickets/data";
import { readTrail } from "../../features/tickets/lib";
import { TimeTracker } from "../../features/time/TimeTracker";
import { LABEL_COLORS, useLabels } from "../../features/work/data";
import { PRIORITY, ago, duration, ticketRef, useCatalog, useLive, usePeople } from "../../lib/data";
import { locale, t as tr } from "../../lib/prefs"; // `t` is the ticket in this file
import { useMe } from "../../lib/session";
import { useShortcuts } from "../../lib/shortcuts";
import { api, errorText, supabase } from "../../lib/supabase";
import type { Priority, TicketStatus } from "../../lib/types";
import { hasModule } from "../../features/modules";

type TicketRow = Omit<Row, "contacts"> & { contacts: (ContactName & { lang?: string | null }) | null };
interface Comment { id: string; ticket_id: string; author_id: string | null; contact_id: string | null; body: string; is_internal: boolean; created_at: string; automation?: string | null; imported_by?: string | null; mentions?: string[] }
interface Event { id: number; ticket_id: string; actor_id: string | null; contact_id: string | null; automation?: string | null; type: string; from_value: string | null; to_value: string | null; created_at: string }
type Merged = Pick<Row, "id" | "number" | "title" | "description" | "created_at" | "requester_id" | "contact_id" | "contacts">;

const EVENT_TEXT: Record<string, (e: Event, name: (id: string | null) => string, mine: boolean) => string> = {
  field: (e) => fieldEventText(e.to_value),
  created: () => tr("opened the request"),
  status: (e, _n, mine) => tr("moved it to {x}", { x: statusText(e.to_value as TicketStatus, null, undefined, mine).label }),
  assigned: (e, n) => tr("assigned it to {x}", { x: n(e.to_value) }),
  priority: (e) => tr("changed priority to {x}", { x: PRIORITY[e.to_value as Priority]?.label ?? e.to_value ?? "" }),
  merged: (e) => tr("merged it into {ref}", { ref: ticketRef(Number(e.to_value)) }),
  ...APPROVAL_EVENTS,
};

// Routing runs inside the requester's own insert/update, so its events carry the requester as actor.
// A requester can't assign or queue by hand, so those events are the router's.
const routedBySystem = (e: Event, tk: { requester_id: string | null }) =>
  !e.contact_id && e.actor_id === tk.requester_id && (e.type === "assigned" || (e.type === "status" && (e.to_value === "assigned" || e.to_value === "queued")));

/** Rows for many ids, in slices: a long conversation would not fit in one address. */
async function inChunks<T>(ids: string[], get: (part: string[]) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const parts = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, i * 100 + 100));
  return (await Promise.all(parts.map(async (p) => await must(get(p)) as T[]))).flat();
}

export default function TicketDetail() {
  const { id = "" } = useParams();
  return <Ticket key={id} id={id} />; // each ticket starts fresh: draft, files and dialogs never carry over to the next one
}

function Ticket({ id }: { id: string }) {
  const me = useMe();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = useRefreshTickets();
  const { data: people } = usePeople(me.orgId);
  const { data: catalog } = useCatalog(me.orgId);
  const { data: statuses } = useStatuses(me.orgId);
  const { data: labels = [] } = useLabels(me.orgId);
  useNow();
  const changes = useTicketChanges();
  const gate = useApprovalGate(id);
  const composer = useRef<ComposerHandle>(null);
  const [typing, setTyping] = useState(false);
  const others = usePresence(id, me, me.isStaff, typing);
  const trail = useMemo(() => readTrail(id), [id]);
  const [wide, setWide] = useState(false);
  const [merging, setMerging] = useState(false);
  const [split, setSplit] = useState<Comment | null>(null);
  const [splitTitle, setSplitTitle] = useState("");

  const tKey = ["ticket", id], cKey = ["comments", id], eKey = ["events", id];
  useLive("tickets", [tKey], `id=eq.${id}`);
  useLive("ticket_comments", [cKey, eKey], `ticket_id=eq.${id}`);
  useLive("ticket_events", [eKey], `ticket_id=eq.${id}`);

  const { data: t, isPending, error, refetch } = useQuery({
    queryKey: tKey,
    queryFn: async () => {
      const { data, error } = await supabase.from("tickets").select("*, contacts!tickets_contact_id_fkey(full_name, email, lang), ticket_labels(label_id)").eq("id", id).maybeSingle();
      if (error) throw error;
      return data as unknown as TicketRow | null;
    },
  });
  // the tickets merged here speak in the same conversation; row security still hides what the reader may not see
  const talk = useQuery({
    queryKey: cKey,
    queryFn: async () => {
      const family = (await must(supabase.rpc("ticket_family", { p_ticket: id }))) as unknown as string[];
      const dropped = family.filter((x) => x !== id);
      const [comments, merged] = await Promise.all([
        must(supabase.from("ticket_comments").select("*").in("ticket_id", family).order("created_at")) as Promise<Comment[]>,
        inChunks<Merged>(dropped, (p) => supabase.from("tickets").select("id, number, title, description, created_at, requester_id, contact_id, contacts!tickets_contact_id_fkey(full_name, email)").in("id", p)),
      ]);
      const [a, b] = await Promise.all([
        inChunks<Attachment>(comments.map((c) => c.id), (p) => supabase.from("attachments").select("*").eq("entity_type", "comment").in("entity_id", p)),
        inChunks<Attachment>(dropped, (p) => supabase.from("attachments").select("*").eq("entity_type", "ticket").in("entity_id", p)),
      ]);
      return { comments, merged, files: [...a, ...b] };
    },
  });
  // what I just sent lands under the composer: bring it into view
  const end = useRef<HTMLDivElement>(null), seen = useRef<string>(undefined);
  const newest = talk.data?.comments.at(-1);
  useEffect(() => {
    if (seen.current && newest && newest.id !== seen.current && newest.author_id === me.id) end.current?.scrollIntoView({ block: "end" });
    if (talk.data) seen.current = newest?.id ?? "none";
  }, [newest?.id, !!talk.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data: events = [] } = useQuery({
    queryKey: eKey,
    queryFn: async () => (await must(supabase.from("ticket_events").select("*").eq("ticket_id", id).order("created_at"))) as Event[],
  });
  const { data: parent } = useQuery({
    queryKey: ["ticket", id, "parent", t?.merged_into], enabled: !!t?.merged_into,
    queryFn: async () => (await must(supabase.from("tickets").select("id, number, title").eq("id", t!.merged_into!).maybeSingle())) as { id: string; number: number; title: string } | null,
  });

  /** The requester's own moves: confirm, reopen, cancel, rate. Staff go through changes.change, which can be undone. */
  const own = useMutation({
    mutationFn: async (values: { status?: TicketStatus; rating?: number; rating_comment?: string | null }) => {
      const { error } = await supabase.from("tickets").update(values).eq("id", id);
      if (error) throw new Error(errorText(error));
    },
    onSuccess: refresh, onError: (e) => toast(e.message, "bad"),
  });
  const summarize = useMutation({
    mutationFn: () => api<{ summary: string }>(`/ai/tickets/${id}/summary`),
    onSuccess: () => { setWide(true); qc.invalidateQueries({ queryKey: tKey }); }, onError: (e) => toast(e.message, "bad"),
  });
  const doSplit = useMutation({
    mutationFn: async () => (await must(supabase.rpc("ticket_split", { p_comment: split!.id, p_title: splitTitle.trim() }))) as string,
    onSuccess: (to) => { setSplit(null); refresh(); toast(tr("New ticket created and linked to this one.")); nav(`/app/tickets/${to}`); }, onError: (e) => toast(e.message, "bad"),
  });
  const unmerge = useMutation({
    mutationFn: async () => { const { error } = await supabase.rpc("ticket_unmerge", { p_ticket: id }); if (error) throw new Error(errorText(error)); },
    onSuccess: () => { refresh(); toast(tr("This ticket is on its own again.")); }, onError: (e) => toast(e.message, "bad"),
  });
  const download = async (a: Attachment) => { try { window.location.assign(await downloadUrl(a)); } catch (e) { toast(errorText(e), "bad"); } };

  const step = (to?: string) => { if (to) nav(`/app/tickets/${to}`); };
  useShortcuts([
    { keys: "r", label: tr("Reply"), run: () => composer.current?.focus(false) },
    ...(me.isStaff ? [
      { keys: "n", label: tr("Internal note"), run: () => composer.current?.focus(true) }, { keys: "s", label: tr("Change status"), run: () => openMenu("status") },
      { keys: "a", label: tr("Change owner"), run: () => openMenu("owner") }, { keys: "p", label: tr("Change priority"), run: () => openMenu("priority") },
    ] : []),
    ...(trail ? [{ keys: "j", label: tr("Next ticket"), run: () => step(trail.next) }, { keys: "k", label: tr("Previous ticket"), run: () => step(trail.prev) }] : []),
  ]);

  if (isPending) return <Page><Skeleton rows={4} className="h-16" /></Page>;
  if (error || !t) return <Page><div className="card p-10 text-center"><p className="font-medium">{error ? tr("We couldn't load this.") : tr("This ticket doesn't exist or you can't see it.")}</p>
    <div className="mt-5 flex justify-center gap-2">{error && <Button onClick={() => refetch()}>{tr("Try again")}</Button>}<Link to="/app/tickets" className="btn btn-ghost">{tr("Back to tickets")}</Link></div></div></Page>;

  const mine = t.requester_id === me.id;
  const name = (uid: string | null) => (uid ? people?.get(uid)?.full_name ?? tr("Someone") : "ProjectFlow");
  const app = catalog?.apps.find((a) => a.id === t.application_id), type = catalog?.types.find((x) => x.id === t.intervention_type_id);
  const contact = t.contacts && contactName(t.contacts);
  const asker = contact ?? (t.requester_id ? name(t.requester_id) : undefined);
  const { comments = [], merged = [], files = [] } = talk.data ?? {};
  /** Who wrote or did something: a member, or the contact of the ticket it was written on. */
  const by = (x: { contact_id: string | null; ticket_id: string }, uid: string | null) => {
    if (!x.contact_id) return name(uid);
    const c = x.ticket_id === id ? t.contacts : merged.find((m) => m.id === x.ticket_id)?.contacts;
    return c ? contactName(c) : tr("Someone");
  };
  const outside = <span className="rounded-md bg-warn-soft px-1.5 py-0.5 text-small font-medium text-warn">{tr("Customer")}</span>;
  const blocked = (s: TicketStatus) => (blocks(gate, s) ? gateText(gate) : undefined);
  const one = (p: Parameters<typeof changes.change>[1]) => {
    if (me.isStaff) void changes.change([id], p); else if (p.status) own.mutate({ status: p.status });
  };
  const open = !["resolved", "closed", "cancelled"].includes(t.status);
  const canWrite = t.merged_into ? mine : !["closed", "cancelled"].includes(t.status);
  const tags = t.ticket_labels.flatMap((x) => labels.find((l) => l.id === x.label_id) ?? []);
  const replying = others.filter((o) => o.typing);

  const fileList = (of: string) => {
    const list = files.filter((f) => f.entity_id === of);
    return list.length > 0 && <ul className="mt-2 flex flex-wrap gap-1.5">{list.map((f) => (
      <li key={f.id}><button type="button" onClick={() => void download(f)} className="inline-flex min-h-7 max-w-64 items-center gap-1.5 rounded-md border border-line px-2 text-small hover:bg-fg/[.04]"><Paperclip size={12} /><span className="truncate">{f.filename}</span></button></li>
    ))}</ul>;
  };
  const withMentions = (c: Comment) => {
    const names = (c.mentions ?? []).flatMap((m) => people?.get(m)?.full_name ?? []);
    if (!names.length) return c.body;
    const re = new RegExp(`(@(?:${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}))`);
    return c.body.split(re).map((part, i) => (i % 2 ? <strong key={i} className="font-semibold">{part}</strong> : part));
  };

  const feed = [
    ...comments.map((c) => ({ kind: "comment" as const, at: c.created_at, c })),
    ...merged.map((m) => ({ kind: "merged" as const, at: m.created_at, m })),
    ...events.filter((e) => e.type !== "comment" && e.type !== "note").map((e) => ({ kind: "event" as const, at: e.created_at, e })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const rail = (
    <div className="text-body">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2">
        <dt className="text-mute">{tr("First reply")}</dt><dd>{t.first_response_at ? ago(t.first_response_at) : <SlaText ticket={{ ...t, resolution_due: t.first_response_due, resolved_at: t.first_response_at }} />}</dd>
        <dt className="text-mute">{tr("Due")}</dt><dd>{t.resolution_due ? new Date(t.resolution_due).toLocaleString(locale(), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—"}</dd>
        <dt className="text-mute">{tr("Application")}</dt><dd>{app?.name ?? "—"}</dd>
        <dt className="text-mute">{tr("Type")}</dt><dd>{type?.name ?? tr("Other")}</dd>
        <dt className="text-mute">{tr("Estimate")}</dt><dd title={me.isStaff ? t.ai_reasoning ?? undefined : undefined}>{duration(t.estimated_minutes)}</dd>
      </dl>
      {me.isStaff && !t.merged_into && <Routing ticketId={t.id} ownerId={t.assignee_id} />}
      {me.isLead && t.status === "queued" && <p className="mt-2 text-small text-mute">{tr("Automatic routing only picks agents with a matching skill.")} <Link to="/app/settings/skills" className="underline underline-offset-2">{tr("Set up skills")}</Link></p>}
      <Watchers ticket={t} />
      <Links ticket={t} statuses={statuses} />
      {me.isStaff && hasModule(me, "time") && <div className="mt-7"><TimeTracker entity="ticket" id={t.id} orgId={t.org_id} /></div>}
      {!gate && <FeaturePanels where="main" entity="ticket" id={t.id} orgId={t.org_id} className="mt-7" />}
      <FeaturePanels where="rail" entity="ticket" id={t.id} orgId={t.org_id} className="mt-7" />
    </div>
  );

  return (
    <Split railLabel={tr("Ticket details")} rail={rail}>
      <div className="mx-auto max-w-[860px]">
        <div className="flex min-h-8 items-center gap-2 text-small text-mute">
          <Link to={trail?.back ?? "/app/tickets"} className="hover:text-fg hover:underline">{tr("Tickets")}</Link><span aria-hidden>/</span><span className="whitespace-nowrap tabular">{ticketRef(t.number)}</span>
          {trail && (
            <span className="ml-auto flex items-center gap-0.5"><span className="mr-1 whitespace-nowrap tabular">{tr("{n} of {total}", { n: trail.at + 1, total: trail.total })}</span>
              <IconButton label={tr("Previous ticket")} keys="k" size="sm" disabled={!trail.prev} onClick={() => step(trail.prev)}><Chevron dir="left" size={15} /></IconButton>
              <IconButton label={tr("Next ticket")} keys="j" size="sm" disabled={!trail.next} onClick={() => step(trail.next)}><Chevron size={15} /></IconButton></span>
          )}
          {me.isStaff && !t.merged_into && open && <span className={trail ? "" : "ml-auto"}><Button variant="quiet" size="sm" onClick={() => setMerging(true)}>{tr("Merge")}</Button></span>}
        </div>
        <h1 className="mt-1 text-title break-words">{t.title}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-body" role="group" aria-label={tr("Properties")}>
          <StatusMenu ticket={t} me={me} statuses={statuses} onChange={one} blocked={blocked} /><PriorityMenu ticket={t} me={me} onChange={one} />
          <OwnerMenu ticket={t} me={me} people={people} onChange={one} /><SlaText ticket={t} /><GateBadge gate={gate} />
          {t.reopen_count > 0 && <span className="text-small font-medium text-bad">{tr("Reopened ×{n}", { n: t.reopen_count })}</span>}
          {tags.map((l) => <span key={l.id} className="inline-flex items-center gap-1.5 text-small text-mute"><span className="size-1.5 rounded-full" style={{ background: LABEL_COLORS[l.color] }} />{l.name}</span>)}
          {me.isStaff && labels.length > 0 && <span data-menu="label"><Menu label={tr("Label")} button={<span className="text-small">+ {tr("Label")}</span>} className="btn btn-quiet btn-sm"
            items={labels.map((l) => ({ id: l.id, label: l.name, hint: tags.some((x) => x.id === l.id) ? tr("Remove") : undefined, icon: <span className="size-2 rounded-full" style={{ background: LABEL_COLORS[l.color] }} /> }))}
            onSelect={(l) => one(tags.some((x) => x.id === l) ? { remove_label: l } : { add_label: l })} /></span>}
        </div>

        {parent && (
          <p className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-fg/[.05] px-3 py-2 text-body">
            <span className="min-w-0 flex-1">{tr("Merged into")} <Link className="font-medium underline underline-offset-2" to={`/app/tickets/${parent.id}`}>{ticketRef(parent.number)} {parent.title}</Link></span>
            {me.isStaff && <Button variant="ghost" size="sm" loading={unmerge.isPending} onClick={() => unmerge.mutate()}>{tr("Separate again")}</Button>}
          </p>
        )}
        <ProblemBar ticket={t} />
        {me.isStaff && (t.ai_summary || comments.length > 1) && (
          <section className="mt-3 flex items-start gap-2 text-body" aria-label={tr("AI summary")}>
            <Sparkle size={14} className="mt-1 shrink-0 text-mute" />
            {t.ai_summary ? <>
              <p className={clsx("min-w-0 flex-1 text-mute", wide ? "whitespace-pre-line" : "truncate")}>{t.ai_summary}</p>
              <button type="button" className="shrink-0 text-small font-medium underline underline-offset-2" aria-expanded={wide} onClick={() => setWide(!wide)}>{wide ? tr("Less") : tr("More##expand")}</button>
              {wide && <button type="button" className="shrink-0 text-small underline underline-offset-2" onClick={() => summarize.mutate()}>{summarize.isPending ? <Spinner size={12} /> : tr("Refresh")}</button>}
            </> : <button type="button" className="font-medium underline underline-offset-2" onClick={() => summarize.mutate()}>{summarize.isPending ? <Spinner size={12} /> : tr("Summarize the conversation")}</button>}
          </section>
        )}
        {gate && <FeaturePanels where="main" entity="ticket" id={t.id} orgId={t.org_id} className="card mt-3 p-4" />}

        <section className="mt-4" aria-label={tr("Conversation")}>
          <article className="card p-4">
            <div className="mb-2 flex flex-wrap items-center gap-2"><Avatar name={asker} color={people?.get(t.requester_id ?? "")?.avatar_color} size={24} /><span className="text-body font-medium">{asker}</span>
              {contact && <>{outside}{me.isStaff ? <Link to={`/app/contacts/${t.contact_id}`} className="text-small text-mute underline underline-offset-2">{t.contacts!.email}</Link> : null}</>}
              <span className="text-small text-mute">{ago(t.created_at)}</span></div>
            <p className="whitespace-pre-line break-words text-reading">{t.description || tr("No description.")}</p>
          </article>
          {talk.isError && <p role="alert" className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-body text-warn">{tr("We couldn't load the messages.")} <button type="button" className="font-semibold underline" onClick={() => talk.refetch()}>{tr("Try again")}</button></p>}
          {mine && !t.merged_into && (t.status === "resolved" || t.status === "closed") && (t.resolved_at || t.rating) && <Rate ticket={t} busy={own.isPending} onSave={(v) => own.mutate(v)} />}
          {talk.isPending && <div className="mt-3"><Skeleton rows={2} className="h-20" /></div>}
          <ol className="mt-3 space-y-3">
            {feed.map((f) => f.kind === "event" ? (
              <li key={`e${f.e.id}`} className="flex items-baseline gap-2 px-4 text-small text-mute">
                <span className="min-w-0"><span className="font-medium text-fg">{f.e.automation ? tr("Automation: {x}", { x: f.e.automation }) : routedBySystem(f.e, t) ? tr("Routing") : by(f.e, f.e.actor_id)}</span> {EVENT_TEXT[f.e.type]?.(f.e, name, mine) ?? f.e.type}</span>
                <span className="ml-auto shrink-0">{ago(f.e.created_at)}</span>
              </li>
            ) : f.kind === "merged" ? (
              <li key={f.m.id} className="card p-4">
                <p className="mb-1 text-small text-mute">{tr("Merged from")} <Link className="font-medium text-fg underline underline-offset-2" to={`/app/tickets/${f.m.id}`}>{ticketRef(f.m.number)}</Link> · {f.m.contacts ? contactName(f.m.contacts) : name(f.m.requester_id)} · {ago(f.m.created_at)}</p>
                <p className="font-medium">{f.m.title}</p><p className="whitespace-pre-line break-words text-reading">{f.m.description}</p>{fileList(f.m.id)}
              </li>
            ) : (
              <li key={f.c.id} className="group">
                <article className={clsx("rounded-xl border p-4", f.c.is_internal ? "border-dashed border-warn/60 bg-warn-soft" : "border-line bg-surface")}>
                  <div className="mb-1.5 flex flex-wrap items-center gap-2 text-body">
                    {f.c.automation ? <span className="grid size-6 place-items-center rounded-full bg-ink text-on-ink" aria-hidden><Sparkle size={12} /></span> : <Avatar name={by(f.c, f.c.author_id)} color={people?.get(f.c.author_id ?? "")?.avatar_color} size={24} />}
                    <span className="font-medium">{f.c.automation ? tr("Automation: {x}", { x: f.c.automation }) : by(f.c, f.c.author_id)}</span>
                    {f.c.contact_id && outside}
                    {/* whoever the file names may never have written this here */}
                    {f.c.imported_by && <span className="rounded-md bg-fg/[.06] px-1.5 py-0.5 text-small text-mute">{tr("Imported by {name}", { name: people?.get(f.c.imported_by)?.full_name ?? tr("former member") })}</span>}
                    {f.c.is_internal && <span className="inline-flex items-center gap-1 text-small font-semibold text-warn"><Lock size={11} /> {tr("Internal note")}</span>}
                    {f.c.ticket_id !== id && <span className="text-small text-mute">{ticketRef(merged.find((m) => m.id === f.c.ticket_id)?.number ?? 0)}</span>}
                    <span className="text-small text-mute">{ago(f.c.created_at)}</span>
                    {me.isStaff && !f.c.automation && <button type="button" className="ml-auto text-small text-mute underline underline-offset-2 hover:text-fg focus-visible:opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100"
                      onClick={() => { setSplit(f.c); setSplitTitle(f.c.body.split("\n")[0]!.slice(0, 120)); }}>{tr("New ticket from this")}</button>}
                  </div>
                  <p className="whitespace-pre-line break-words text-reading">{withMentions(f.c)}</p>
                  {fileList(f.c.id)}
                </article>
              </li>
            ))}
          </ol>

          {me.isStaff && t.rating != null && !mine && (
            <div className="card mt-4 p-4 text-body"><p className="font-medium">{tr("{name} rated this {n} out of 5", { name: asker ?? tr("Someone"), n: t.rating })}</p>{t.rating_comment && <p className="mt-1 whitespace-pre-line text-mute">{t.rating_comment}</p>}</div>
          )}

          {canWrite && <Composer ref={composer} ticket={t} lang={t.contacts?.lang} people={people} statuses={statuses} blocked={blocked} onTyping={setTyping}
            notice={!others.length ? null : replying.length ? tr("{names} is writing on this ticket", { names: replying.map((o) => o.name).join(", ") }) : tr("{names} also has this ticket open", { names: others.map((o) => o.name).join(", ") })} urgent={replying.length > 0} />}
          <div ref={end} />
          {!canWrite && !t.merged_into && <p className="mt-4 text-center text-body text-mute">{t.status === "cancelled" ? tr("This request was cancelled.") : tr("This ticket is closed. Reopen it from its status, or open a new one after 14 days.")}</p>}
        </section>
      </div>
      <MergeDialog open={merging} onClose={() => setMerging(false)} drops={[t]} changes={changes} onMerged={(k) => nav(`/app/tickets/${k.id}`)} />
      <Dialog open={!!split} onClose={() => setSplit(null)} title={tr("New ticket from this message")}
        footer={<><Button variant="ghost" onClick={() => setSplit(null)}>{tr("Cancel")}</Button><Button disabled={splitTitle.trim().length < 3} loading={doSplit.isPending} onClick={() => doSplit.mutate()}>{tr("Create ticket")}</Button></>}>
        <label className="label" htmlFor="split-title">{tr("Short title")}</label><input id="split-title" className="field" maxLength={200} value={splitTitle} onChange={(e) => setSplitTitle(e.target.value)} />
        <p className="mt-3 text-mute">{split?.is_internal ? tr("This is an internal note: the new ticket is opened in your name and the requester doesn't see it.") : tr("The new ticket is opened for the person who wrote this message, and is linked to this one.")}</p>
      </Dialog>
      {changes.bar}
    </Split>
  );
}

/** One click on a star confirms the fix and rates it. */
function Rate({ ticket: t, busy, onSave }: { ticket: TicketRow; busy: boolean; onSave: (v: { status?: TicketStatus; rating?: number; rating_comment?: string | null }) => void }) {
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="card mt-4 p-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="text-body font-medium">{t.rating ? tr("Thanks for the feedback.") : t.status === "resolved" ? tr("Is it fixed? Rate it to close the request.") : tr("How did we do?")}</p>
        <div className="flex" role="radiogroup" aria-label={tr("Rate the resolution")}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" role="radio" disabled={busy} aria-checked={t.rating === n} aria-label={tr(n > 1 ? "{n} stars" : "{n} star", { n })} onClick={() => onSave({ rating: n, ...(t.status === "resolved" && { status: "closed" as const }) })}
              className={clsx("grid min-h-9 min-w-9 place-items-center", (t.rating ?? 0) >= n ? "text-dot-queued" : "text-mute hover:text-dot-queued")}><Star size={22} filled={(t.rating ?? 0) >= n} /></button>
          ))}
        </div>
        {t.status === "resolved" && <Button variant="ghost" size="sm" disabled={busy} onClick={() => onSave({ status: "in_progress" })}>{tr("Still broken")}</Button>}
      </div>
      {t.rating != null && (
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); onSave({ rating_comment: (note ?? t.rating_comment ?? "").trim() || null }); setNote(null); }}>
          <label htmlFor="rating-note" className="label w-full">{tr("What went well, or what could be better?")}</label>
          <input id="rating-note" className="field min-w-0 flex-1" maxLength={1000} value={note ?? t.rating_comment ?? ""} onChange={(e) => setNote(e.target.value)} />
          <Button type="submit" variant="ghost" disabled={busy || note === null}>{tr("Save comment")}</Button>
        </form>
      )}
    </div>
  );
}
