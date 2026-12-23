import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { Lock, Sparkle, Star } from "../../components/icons";
import { AiBadge, Avatar, ErrorNote, Page, PriorityTag, SlaBar, Spinner, Split, StatusPill, useNow, useToast } from "../../components/ui";
import { PRIORITY, STATUS, ago, duration, ticketRef, useCatalog, useLive, usePeople, type Person } from "../../lib/data";
import { locale, t as tr } from "../../lib/prefs"; // `t` is the ticket in this file
import { useMe } from "../../lib/session";
import { FeaturePanels } from "../../features/Panels";
import { APPROVAL_EVENTS, GateBadge, blocks, gateText, useApprovalGate } from "../../features/approvals/gate";
import { TimeTracker } from "../../features/time/TimeTracker";
import { fieldEventText } from "../../features/fields";
import { api, errorText, supabase } from "../../lib/supabase";
import type { Priority, Ticket, TicketStatus } from "../../lib/types";

interface Comment { id: string; author_id: string; body: string; is_internal: boolean; created_at: string; automation?: string | null }
interface Event { id: number; actor_id: string | null; automation?: string | null; type: string; from_value: string | null; to_value: string | null; created_at: string }

// Mirrors public.ticket_transition_allowed — the database stays the source of truth.
function actionsFor(t: Ticket, me: { id: string; isStaff: boolean; isLead: boolean }) {
  const a: { to: TicketStatus; label: string; tone: "solid" | "ghost" | "rose" }[] = [];
  const mine = t.assignee_id === me.id;
  if (me.isStaff && (mine || me.isLead)) {
    if (t.status === "assigned") a.push({ to: "in_progress", label: tr("Start working"), tone: "rose" });
    if (t.status === "in_progress") a.push({ to: "resolved", label: tr("Mark resolved"), tone: "rose" }, { to: "pending_user", label: tr("Ask requester"), tone: "ghost" });
    if (t.status === "pending_user") a.push({ to: "in_progress", label: tr("Resume"), tone: "ghost" });
  }
  if (t.requester_id === me.id || me.isLead) {
    if (t.status === "resolved") a.push({ to: "closed", label: tr("Confirm it's fixed"), tone: "solid" }, { to: "in_progress", label: tr("Still broken"), tone: "ghost" });
    if (t.status === "pending_user" && t.requester_id === me.id) a.push({ to: "in_progress", label: tr("I've answered"), tone: "solid" });
    if (["new", "queued", "assigned"].includes(t.status)) a.push({ to: "cancelled", label: tr("Cancel request"), tone: "ghost" });
  }
  return a;
}

const EVENT_TEXT: Record<string, (e: Event, name: (id: string | null) => string) => string> = {
  field: (e) => fieldEventText(e.to_value),
  created: () => tr("opened the request"),
  status: (e) => tr("moved it to {x}", { x: STATUS[e.to_value as TicketStatus]?.label ?? e.to_value ?? "" }),
  assigned: (e, n) => tr("assigned it to {x}", { x: n(e.to_value) }),
  priority: (e) => tr("changed priority to {x}", { x: PRIORITY[e.to_value as Priority]?.label ?? e.to_value ?? "" }),
  comment: () => tr("replied"),
  note: () => tr("added an internal note"),
  ...APPROVAL_EVENTS,
};

// Routing runs inside the requester's own insert/update, so its events carry the requester as actor.
// A requester can't assign or queue by hand, so those events are the router's.
const routedBySystem = (e: Event, tk: { requester_id: string }) =>
  e.actor_id === tk.requester_id && (e.type === "assigned" || (e.type === "status" && (e.to_value === "assigned" || e.to_value === "queued")));

interface Candidate { user_id: string; score: number; skill_level: number | null; load_pts: number; capacity: number; eligible: boolean }

/** "4:12" left, "38m late", or how long it took: the resolution deadline in plain words. */
function Clock({ t, now }: { t: Ticket; now: number }) {
  if (t.resolved_at) return <><p className="eyebrow mb-1">{tr("Resolved in")}</p><p className="text-[40px] font-medium leading-none tracking-[-0.04em] tabular">{duration((Date.parse(t.resolved_at) - Date.parse(t.created_at)) / 60000)}</p></>;
  if (!t.resolution_due || ["closed", "cancelled"].includes(t.status)) return null;
  const left = Math.round((Date.parse(t.resolution_due) - now) / 60000);
  // a weekday alone is ambiguous more than 6 days away
  const due = new Date(t.resolution_due).toLocaleString(locale(), { weekday: "short", ...(Math.abs(left) > 6 * 1440 && { day: "numeric", month: "short" }), hour: "2-digit", minute: "2-digit" });
  if (left < 0) return <><p className="eyebrow mb-1">{tr("Deadline missed")}</p><p className="text-[40px] font-medium leading-none tracking-[-0.04em] text-rose tabular">{tr("{x} late", { x: duration(-left) })}</p><p className="mt-2 text-[14px] text-mute">{tr("Was due {due}. Managers have been alerted.", { due })}</p></>;
  const h = Math.floor(left / 60), m = left % 60;
  return (
    <>
      <p className="eyebrow mb-1">{tr("Time left")}</p>
      <p className="text-[44px] font-medium leading-none tracking-[-0.04em] tabular" aria-label={tr("{h} hours {m} minutes left", { h, m })}>
        {h >= 48 ? duration(left) : <>{h}<span className="text-rose">:</span>{String(m).padStart(2, "0")}</>}
      </p>
      <p className="mt-2 text-[14px] text-mute">{tr("Due {due}. Managers are alerted if it's still open then.", { due })}</p>
    </>
  );
}

function why(c: Candidate, p?: Person) {
  if (p && p.availability !== "available") return tr(p.availability.replace("_", " "));
  if (c.skill_level == null) return tr("no skill for this");
  if (c.load_pts >= c.capacity) return tr("at capacity");
  return tr("not eligible");
}

/** How routing scores each engineer for this ticket right now (same function the database routes with). */
function Routing({ ticketId, ownerId, people }: { ticketId: string; ownerId: string | null; people?: Map<string, Person> }) {
  const { data = [], isPending, error } = useQuery({
    queryKey: ["routing", ticketId, ownerId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("routing_candidates", { p_ticket: ticketId });
      if (error) throw error;
      return (data as Candidate[]).map((c) => ({ ...c, score: Number(c.score) }));
    },
  });
  const owner = data.find((c) => c.user_id === ownerId);
  const first = (id: string) => people?.get(id)?.full_name.split(" ")[0] ?? "—";
  return (
    <section className="mt-8" aria-label={tr("Routing decision")}>
      <p className="eyebrow mb-1">{ownerId ? tr("Why {name} has it", { name: first(ownerId) }) : tr("Who could take it")}</p>
      <p className="mb-2 text-[13px] text-mute">{tr("Scored now on skill, load, past speed and recent work.")}</p>
      {isPending && <div className="skeleton h-28" />}
      {error && <p className="text-[13px] text-mute">{tr("Scores unavailable right now.")}</p>}
      <ul>
        {data.slice(0, 4).map((c) => {
          const win = c.user_id === ownerId;
          return (
            <li key={c.user_id} className={`grid grid-cols-[5.5em_minmax(0,1fr)_2.8em] items-center gap-2.5 border-b border-line py-2.5 text-[14px] ${c.eligible || win ? "" : "text-mute"}`}>
              <span className="truncate">{first(c.user_id)}</span>
              {c.eligible || win
                ? <span className="h-1 rounded-full bg-fg/15"><span className={`block h-full rounded-full ${win ? "bg-rose" : "bg-[#e9ece6]"}`} style={{ width: `${Math.min(100, c.score * 100)}%` }} /></span>
                : <span className="truncate text-[12.5px]">{why(c, people?.get(c.user_id))}</span>}
              <span className="text-right tabular">{c.eligible || win ? c.score.toFixed(2) : "—"}</span>
            </li>
          );
        })}
      </ul>
      {owner && (
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[14px]">
          <dt className="text-mute">{tr("Skill")}</dt><dd>{owner.skill_level != null ? tr("Level {n} of 5", { n: owner.skill_level }) : "—"}</dd>
          <dt className="text-mute">{tr("Load")}</dt><dd>{tr("{n}% of capacity", { n: Math.round((owner.load_pts / owner.capacity) * 100) })}</dd>
        </dl>
      )}
    </section>
  );
}

export default function TicketDetail() {
  const { id = "" } = useParams();
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: people } = usePeople(me.orgId);
  const { data: catalog } = useCatalog(me.orgId);
  const now = useNow();
  const name = (uid: string | null) => (uid ? people?.get(uid)?.full_name ?? tr("Someone") : "ProjectFlow");

  const tKey = ["ticket", id], cKey = ["comments", id], eKey = ["events", id];
  useLive("tickets", [tKey], `id=eq.${id}`);
  useLive("ticket_comments", [cKey, eKey], `ticket_id=eq.${id}`);
  useLive("ticket_events", [eKey], `ticket_id=eq.${id}`);
  const gate = useApprovalGate(id);

  const { data: t, isPending, error } = useQuery({
    queryKey: tKey,
    queryFn: async () => {
      const { data, error } = await supabase.from("tickets").select("*").eq("id", id).maybeSingle();
      if (error) throw error;
      return data as Ticket | null;
    },
  });
  const { data: comments = [] } = useQuery({
    queryKey: cKey,
    queryFn: async () => (await supabase.from("ticket_comments").select("*").eq("ticket_id", id).order("created_at")).data as Comment[],
  });
  const { data: events = [] } = useQuery({
    queryKey: eKey,
    queryFn: async () => (await supabase.from("ticket_events").select("*").eq("ticket_id", id).order("created_at")).data as Event[],
  });

  const [body, setBody] = useState("");
  const [internal, setInternal] = useState(false);
  const [draftSource, setDraftSource] = useState<string | null>(null);

  const transition = useMutation({
    mutationFn: async (to: TicketStatus) => {
      const { error } = await supabase.from("tickets").update({ status: to }).eq("id", id);
      if (error) throw new Error(errorText(error));
    },
    onSuccess: (_d, to) => { qc.invalidateQueries({ queryKey: tKey }); toast(tr("Moved to {x}", { x: STATUS[to].label })); },
    onError: (e) => toast(e.message, "bad"),
  });
  const patch = useMutation({
    mutationFn: async (values: Partial<Ticket>) => {
      const { error } = await supabase.from("tickets").update(values).eq("id", id);
      if (error) throw new Error(errorText(error));
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: tKey }); toast(tr("Saved")); },
    onError: (e) => toast(e.message, "bad"),
  });
  const send = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from("ticket_comments").insert({ ticket_id: id, author_id: me.id, body: body.trim(), is_internal: internal });
      if (error) throw new Error(errorText(error));
    },
    onSuccess: () => { setBody(""); setDraftSource(null); qc.invalidateQueries({ queryKey: cKey }); },
  });
  const summarize = useMutation({
    mutationFn: () => api<{ summary: string }>(`/ai/tickets/${id}/summary`),
    onSuccess: () => qc.invalidateQueries({ queryKey: tKey }),
    onError: (e) => toast(e.message, "bad"),
  });
  const draft = useMutation({
    mutationFn: () => api<{ reply: string; source: string }>(`/ai/tickets/${id}/reply`),
    onSuccess: (r) => { setBody(r.reply); setInternal(false); setDraftSource(r.source); },
    onError: (e) => toast(e.message, "bad"),
  });

  if (isPending) return <Page><div className="space-y-3"><div className="skeleton h-10 w-2/3" /><div className="skeleton h-64" /></div></Page>;
  if (error || !t) return <Page><div className="card p-10 text-center"><p className="font-medium">{tr("This ticket doesn't exist or you can't see it.")}</p><Link to="/app/tickets" className="btn btn-ghost mt-5">{tr("Back to tickets")}</Link></div></Page>;

  const app = catalog?.apps.find((a) => a.id === t.application_id);
  const type = catalog?.types.find((x) => x.id === t.intervention_type_id);
  const assignee = t.assignee_id ? people?.get(t.assignee_id) : null;
  const requester = people?.get(t.requester_id);
  const actions = actionsFor(t, me);
  const agents = [...(people?.values() ?? [])].filter((p) => p.role !== "requester"); // any staff can own a ticket; routing only picks agents
  const canComment = !["closed", "cancelled"].includes(t.status);

  const feed = [
    ...comments.map((c) => ({ kind: "comment" as const, at: c.created_at, c })),
    ...events.filter((e) => e.type !== "comment" && e.type !== "note").map((e) => ({ kind: "event" as const, at: e.created_at, e })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const submit = (e: FormEvent) => { e.preventDefault(); if (body.trim()) send.mutate(); };

  const rail = (
    <>
      <Clock t={t} now={now} />
      <p className="mt-3 text-[13px] text-mute">{t.first_response_at ? tr("First reply {x}", { x: ago(t.first_response_at) }) : tr("First reply due {x}", { x: ago(t.first_response_due) })}</p>
      {me.isStaff && <Routing ticketId={t.id} ownerId={t.assignee_id} people={people} />}
      {me.isStaff && <div className="mt-8"><TimeTracker entity="ticket" id={t.id} orgId={t.org_id} /></div>}
      <FeaturePanels where="rail" entity="ticket" id={t.id} orgId={t.org_id} className="mt-8" />
      <div className="mt-8 divide-y divide-line border-t border-line text-[14px]">
        <div className="py-4">
          <p className="eyebrow mb-2">{tr("Owner")}</p>
          {me.isLead && !["resolved", "closed", "cancelled"].includes(t.status) ? (<>
            <select aria-label={tr("Reassign")} className="field !py-2 text-[14px]" value={t.assignee_id ?? ""} onChange={(e) => e.target.value && patch.mutate({ assignee_id: e.target.value })}>
              <option value="" disabled>{tr("Unassigned")}</option>
              {agents.map((a) => <option key={a.id} value={a.id}>{a.full_name}</option>)}
            </select>
            {t.status === "queued" && <p className="mt-2 text-[12.5px] text-mute">{tr("Automatic routing only picks agents with a matching skill.")} <Link to="/app/settings/skills" className="underline underline-offset-2 hover:text-fg">{tr("Set up skills")}</Link></p>}</>
          ) : assignee ? (
            <span className="flex items-center gap-2.5"><Avatar name={assignee.full_name} color={assignee.avatar_color} size={28} /><span>{assignee.full_name}<span className="block text-[12.5px] text-mute">{assignee.title}</span></span></span>
          ) : me.isStaff && t.status === "queued" ? (
            <button className="btn btn-solid btn-sm w-full" onClick={() => patch.mutate({ assignee_id: me.id })}>{tr("Take it")}</button>
          ) : <span className="text-mute">{tr("Waiting for the next free engineer")}</span>}
        </div>
        <div className="py-4">
          <div className="mb-2 flex items-center justify-between"><p className="eyebrow">{tr("Estimate")}</p>{t.ai_confidence != null && <AiBadge confidence={t.ai_confidence} />}</div>
          <p className="text-[24px] font-medium tracking-[-0.03em] tabular">{duration(t.estimated_minutes)}</p>
          {me.isStaff && t.ai_reasoning && <p className="mt-1.5 text-[13px] leading-relaxed text-mute">{t.ai_reasoning}</p>}
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 py-4">
          <dt className="text-mute">{tr("Application")}</dt><dd>{app?.name ?? "—"}</dd>
          <dt className="text-mute">{tr("Type")}</dt><dd>{type?.name ?? tr("Other")}</dd>
          <dt className="text-mute">{tr("Priority")}</dt>
          <dd>{(me.isLead || t.assignee_id === me.id) && !["resolved", "closed", "cancelled"].includes(t.status) ? (
            <select aria-label={tr("Priority")} className="rounded bg-transparent text-fg" value={t.priority} onChange={(e) => patch.mutate({ priority: e.target.value as Priority })}>
              {(Object.keys(PRIORITY) as Priority[]).filter((p) => me.isLead || PRIORITY[p].weight >= PRIORITY[t.priority].weight).map((p) => <option key={p} value={p}>{PRIORITY[p].label}</option>)}
            </select>) : PRIORITY[t.priority].label}</dd>
          <dt className="text-mute">{tr("Reference")}</dt><dd>{ticketRef(t.number)}</dd>
          <dt className="text-mute">{tr("SLA used")}</dt><dd><SlaBar ticket={t} /></dd>
        </dl>
      </div>
    </>
  );

  return (
    <Split railLabel={tr("Deadline and routing")} rail={rail}>
        <nav className="mb-4 text-[13px] text-mute" aria-label={tr("Breadcrumb")}><Link to="/app/tickets" className="hover:text-fg hover:underline">{tr("Tickets")}</Link> / {ticketRef(t.number)}{app ? ` · ${app.name}` : ""}</nav>
        <div className="animate-rise">
          <div className="mb-3 flex flex-wrap items-center gap-2"><StatusPill status={t.status} /><PriorityTag priority={t.priority} /><GateBadge gate={gate} />{t.reopen_count > 0 && <span className="text-[12px] font-medium text-rose-ink">{tr("Reopened ×{n}", { n: t.reopen_count })}</span>}</div>
          <h1 className="text-[clamp(26px,3vw,32px)] font-medium leading-[1.1] tracking-[-0.035em]">{t.title}</h1>
          <p className="mt-2 text-[14px] text-mute">{tr("Opened by {name}", { name: requester?.full_name ?? "—" })} · {ago(t.created_at)}</p>
        </div>

        {actions.length > 0 && (
          <div className="mt-6 flex flex-wrap gap-2">
            {actions.map((a) => (
              <button key={a.to + a.label} className={`btn btn-${a.tone}`} disabled={transition.isPending || blocks(gate, a.to)}
                title={blocks(gate, a.to) ? gateText(gate) : undefined} onClick={() => transition.mutate(a.to)}>
                {transition.isPending && transition.variables === a.to ? <Spinner /> : a.label}
              </button>
            ))}
          </div>
        )}

        {me.isStaff && (
          <section className="card mt-6 p-5" aria-label={tr("AI summary")}>
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="flex items-center gap-2 text-[14px] font-medium"><Sparkle size={14} /> {tr("Summary")}</p>
              <button className="btn btn-quiet btn-sm" onClick={() => summarize.mutate()} disabled={summarize.isPending}>{summarize.isPending ? <Spinner size={12} /> : t.ai_summary ? tr("Refresh") : tr("Summarize")}</button>
            </div>
            <p className="whitespace-pre-line text-[15px] leading-relaxed text-fg/80">{t.ai_summary ?? tr("One click to get the context, what's been done and the next step.")}</p>
          </section>
        )}

        <section className="mt-6" aria-label={tr("Conversation")}>
          <article className="card p-5">
            <div className="mb-3 flex items-center gap-2.5"><Avatar name={requester?.full_name} color={requester?.avatar_color} size={26} /><span className="text-[14px] font-medium">{requester?.full_name}</span><span className="text-[12.5px] text-mute">{ago(t.created_at)}</span></div>
            <p className="whitespace-pre-line text-[15px] leading-relaxed">{t.description || tr("No description.")}</p>
            <FeaturePanels where="main" entity="ticket" id={t.id} orgId={t.org_id} className="mt-4 border-t border-line pt-4" />
          </article>

          <ol className="relative mt-4 space-y-3 before:absolute before:bottom-0 before:left-[17px] before:top-0 before:w-px before:bg-line">
            {feed.map((f) => f.kind === "event" ? (
              <li key={`e${f.e.id}`} className="relative flex items-center gap-3 pl-10 text-[13px] text-mute">
                <span className="absolute left-[13px] size-[9px] rounded-full border border-line-strong bg-paper" />
                <span><span className="font-medium text-fg">{f.e.automation ? tr("Automation: {x}", { x: f.e.automation }) : routedBySystem(f.e, t) ? tr("Routing") : name(f.e.actor_id)}</span> {EVENT_TEXT[f.e.type]?.(f.e, name) ?? f.e.type}</span>
                <span className="ml-auto shrink-0">{ago(f.e.created_at)}</span>
              </li>
            ) : (
              <li key={f.c.id} className="relative pl-10">
                <span className="absolute left-1 top-4">{f.c.automation
                  ? <span className="grid size-[26px] place-items-center rounded-full bg-ink text-on-ink ring-2 ring-paper" aria-hidden="true"><Sparkle size={13} /></span>
                  : <Avatar name={name(f.c.author_id)} color={people?.get(f.c.author_id)?.avatar_color} size={26} ring />}</span>
                <article className={clsx("card p-4", f.c.is_internal && "border-dashed !border-rose/40 !bg-rose/[.05]")}>
                  <div className="mb-2 flex items-center gap-2 text-[13px]">
                    <span className="font-medium">{f.c.automation ? tr("Automation: {x}", { x: f.c.automation }) : name(f.c.author_id)}</span>
                    {f.c.is_internal && <span className="inline-flex items-center gap-1 font-medium text-rose-ink"><Lock size={11} /> {tr("Internal note")}</span>}
                    <span className="ml-auto text-mute">{ago(f.c.created_at)}</span>
                  </div>
                  <p className="whitespace-pre-line text-[15px] leading-relaxed">{f.c.body}</p>
                </article>
              </li>
            ))}
          </ol>

          {canComment && (
            <form onSubmit={submit} className="card mt-5 p-4">
              <label htmlFor="reply" className="sr-only">{tr("Reply")}</label>
              <textarea id="reply" className="field min-h-[110px] resize-y border-0 !bg-transparent !p-1 !shadow-none" placeholder={internal ? tr("Note for the team only…") : tr("Write a reply…")} value={body} onChange={(e) => setBody(e.target.value)} maxLength={20000} />
              <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                {me.isStaff && (
                  <>
                    <label className="flex cursor-pointer items-center gap-2 text-[13.5px] text-mute">
                      <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} className="accent-[#ff4f6d]" /> {tr("Internal note")}
                    </label>
                    <button type="button" className="btn btn-quiet btn-sm" onClick={() => draft.mutate()} disabled={draft.isPending}>
                      {draft.isPending ? <Spinner size={12} /> : <Sparkle size={13} />} {tr("Draft reply")}
                    </button>
                    {draftSource && <AiBadge source={draftSource} />}
                  </>
                )}
                <button className="btn btn-solid btn-sm ml-auto" disabled={!body.trim() || send.isPending}>{send.isPending ? <Spinner size={12} /> : internal ? tr("Add note") : tr("Send reply")}</button>
              </div>
              <ErrorNote error={send.error} />
            </form>
          )}

          {t.status === "closed" && t.requester_id === me.id && (
            <div className="card mt-5 flex flex-wrap items-center gap-4 p-5">
              <p className="text-[14px]">{t.rating ? tr("Thanks for the feedback.") : tr("How did we do?")}</p>
              <div className="flex gap-1" role="radiogroup" aria-label={tr("Rate the resolution")}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <button key={n} role="radio" aria-checked={t.rating === n} aria-label={tr(n > 1 ? "{n} stars" : "{n} star", { n })} onClick={() => patch.mutate({ rating: n })}
                    className={clsx("transition-colors", (t.rating ?? 0) >= n ? "text-[#e0a13a]" : "text-dim hover:text-[#e0a13a]")}>
                    <Star size={22} filled={(t.rating ?? 0) >= n} />
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
    </Split>
  );
}
