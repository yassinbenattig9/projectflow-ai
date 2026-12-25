/** The ticket's side panel: who has it and why, who follows it, what it is linked to. */
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { Avatar, Button, Dialog, IconButton, Menu, Select, useToast } from "../../components/ui";
import { X } from "../../components/icons";
import { ticketRef, usePeople, type Person } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { must, plural } from "../admin/kit";
import { useLinks, useRefreshTickets, useSimilar, type LinkKind, type LinkedTicket, type Row } from "./data";
import type { StatusRow } from "./lib";
import { TicketPicker } from "./pick";
import { StatusChip } from "./Status";

const Section = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <section className="mt-7"><div className="mb-1.5 flex min-h-8 items-center justify-between gap-2"><h2 className="eyebrow">{title}</h2>{action}</div>{children}</section>
);
interface Candidate { user_id: string; score: number; skill_level: number | null; load_pts: number; capacity: number; eligible: boolean }

function why(c: Candidate, p?: Person) {
  if (p && p.availability !== "available") return t(p.availability.replace("_", " "));
  if (c.skill_level == null) return t("no skill for this");
  if (c.load_pts >= c.capacity) return t("at capacity");
  return t("not eligible");
}
/** How routing scores each engineer for this ticket right now (same function the database routes with). */
export function Routing({ ticketId, ownerId }: { ticketId: string; ownerId: string | null }) {
  const me = useMe();
  const { data: people } = usePeople(me.orgId);
  const { data = [], isPending, error } = useQuery({
    queryKey: ["routing", ticketId, ownerId],
    queryFn: async () => (await must(supabase.rpc("routing_candidates", { p_ticket: ticketId })) as Candidate[]).map((c) => ({ ...c, score: Number(c.score) })),
  });
  const owner = data.find((c) => c.user_id === ownerId);
  const first = (id: string) => people?.get(id)?.full_name.split(" ")[0] ?? "—";
  return (
    <Section title={ownerId ? t("Why {name} has it", { name: first(ownerId) }) : t("Who could take it")}>
      <p className="mb-1 text-small text-mute">{t("Scored now on skill, load, past speed and recent work.")}</p>
      {isPending && <div className="skeleton h-28" />}
      {error && <p className="text-small text-mute">{t("Scores unavailable right now.")}</p>}
      <ul>
        {data.slice(0, 4).map((c) => {
          const win = c.user_id === ownerId;
          return (
            <li key={c.user_id} className={`grid min-h-9 grid-cols-[5.5em_minmax(0,1fr)_2.8em] items-center gap-2.5 border-b border-line ${c.eligible || win ? "" : "text-mute"}`}>
              <span className="truncate">{first(c.user_id)}</span>
              {c.eligible || win ? <span className="h-1 rounded-full bg-fg/15"><span className={`block h-full rounded-full ${win ? "bg-rose" : "bg-fg/70"}`} style={{ width: `${Math.min(100, c.score * 100)}%` }} /></span>
                : <span className="truncate text-small">{why(c, people?.get(c.user_id))}</span>}
              <span className="text-right tabular">{c.eligible || win ? c.score.toFixed(2) : "—"}</span>
            </li>
          );
        })}
      </ul>
      {owner && (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt className="text-mute">{t("Skill")}</dt><dd>{owner.skill_level != null ? t("Level {n} of 5", { n: owner.skill_level }) : "—"}</dd>
          <dt className="text-mute">{t("Load")}</dt><dd>{t("{n}% of capacity", { n: Math.round((owner.load_pts / owner.capacity) * 100) })}</dd>
        </dl>
      )}
    </Section>
  );
}

export function Watchers({ ticket }: { ticket: Row }) {
  const me = useMe();
  const toast = useToast();
  const refresh = useRefreshTickets();
  const { data: people } = usePeople(me.orgId);
  const { data: ids } = useQuery({
    queryKey: ["ticket-watchers", ticket.id],
    queryFn: async () => (await must(supabase.from("ticket_watchers").select("user_id").eq("ticket_id", ticket.id).order("created_at"))).map((x) => x.user_id as string),
  });
  if (!ids || (!me.isStaff && !ids.length)) return null;
  const run = async (p: PromiseLike<{ data: unknown; error: unknown }>) => { try { await must(p); refresh(); } catch (e) { toast((e as Error).message, "bad"); } };
  const add = (id: string) => run(supabase.from("ticket_watchers").insert({ ticket_id: ticket.id, user_id: id }));
  const mine = ids.includes(me.id);
  return (
    <Section title={t("Followers")} action={me.isStaff && (
      <span className="flex gap-1">
        {!mine && <Button variant="quiet" size="sm" onClick={() => void add(me.id)}>{t("Follow##verb")}</Button>}
        <Menu align="end" search label={t("Add a follower")} button={t("Add")} className="btn btn-quiet btn-sm" onSelect={(id) => void add(id)}
          items={[...(people?.values() ?? [])].filter((p) => !ids.includes(p.id) && p.id !== ticket.requester_id && p.id !== ticket.assignee_id)
            .map((p) => ({ id: p.id, label: p.full_name, hint: p.title ?? undefined, icon: <Avatar name={p.full_name} color={p.avatar_color} size={18} /> }))} />
      </span>
    )}>
      {!ids.length ? <p className="text-small text-mute">{t("Nobody yet. A follower can open the ticket and hears about replies.")}</p> : (
        <ul>
          {ids.map((id) => (
            <li key={id} className="flex min-h-9 items-center gap-2"><Avatar name={people?.get(id)?.full_name} color={people?.get(id)?.avatar_color} size={22} /><span className="min-w-0 flex-1 truncate">{people?.get(id)?.full_name ?? t("Someone")}</span>
              {(me.isStaff || id === me.id) && <IconButton size="sm" label={id === me.id ? t("Stop following") : t("Remove {name}", { name: people?.get(id)?.full_name ?? "" })}
                onClick={() => void run(supabase.from("ticket_watchers").delete().eq("ticket_id", ticket.id).eq("user_id", id))}><X size={13} /></IconButton>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

const KIND: Record<LinkKind, [out: () => string, back: () => string]> = {
  incident: [() => t("Incident of"), () => t("Incident")], blocks: [() => t("Blocks"), () => t("Blocked by")],
  duplicate: [() => t("Duplicate of"), () => t("Duplicated by")], related: [() => t("Related to"), () => t("Related to")],
};
export function Links({ ticket, statuses }: { ticket: Row; statuses?: StatusRow[] }) {
  const me = useMe();
  const toast = useToast();
  const refresh = useRefreshTickets();
  const { data: links = [] } = useLinks(ticket.id, me.isStaff);
  const { data: similar = [] } = useSimilar(me.orgId, ticket.title, ticket.id, me.isStaff && !["resolved", "closed", "cancelled"].includes(ticket.status));
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<"related" | "blocks" | "blocked" | "duplicate" | "incident" | "problem">("related");
  const [other, setOther] = useState<LinkedTicket | null>(null);
  const [busy, setBusy] = useState(false);
  const link = async (x: LinkedTicket | { id: string }, k: typeof kind) => {
    const back = k === "blocked" || k === "problem"; // the same link, written from the other ticket
    const row = { ticket_id: back ? x.id : ticket.id, other_id: back ? ticket.id : x.id, kind: k === "blocked" ? "blocks" : k === "problem" ? "incident" : k };
    setBusy(true);
    try {
      const { error } = await supabase.from("ticket_links").insert(row);
      if (error?.code === "23505") throw new Error(row.kind === "incident" ? t("This incident already belongs to a problem.") : t("These tickets are already linked."));
      await must(Promise.resolve({ data: null, error }));
      setAdding(false); setOther(null); refresh();
    } catch (e) { toast((e as Error).message, "bad"); }
    finally { setBusy(false); }
  };
  const unlink = async (l: { ticket_id: string; other_id: string; kind: string }) => {
    try { await must(supabase.from("ticket_links").delete().match({ ticket_id: l.ticket_id, other_id: l.other_id, kind: l.kind })); refresh(); } catch (e) { toast((e as Error).message, "bad"); }
  };
  if (!me.isStaff) return null;
  return (
    <Section title={t("Linked tickets")} action={<Button variant="quiet" size="sm" onClick={() => setAdding(true)}>{t("Link##verb")}</Button>}>
      {!links.length && !similar.length && <p className="text-small text-mute">{t("No linked ticket.")}</p>}
      <ul>
        {links.map((l) => (
          <li key={l.kind + l.ticket.id} className="flex items-center gap-2 border-b border-line py-1.5 last:border-0">
            <span className="min-w-0 flex-1"><span className="block text-small text-mute">{KIND[l.kind][l.out ? 0 : 1]()}</span>
              <Link to={`/app/tickets/${l.ticket.id}`} className="block truncate font-medium hover:underline"><span className="font-normal text-mute tabular">{ticketRef(l.ticket.number)}</span> {l.ticket.title}</Link></span>
            <StatusChip ticket={l.ticket} statuses={statuses} />
            <IconButton size="sm" label={t("Remove the link to {ref}", { ref: ticketRef(l.ticket.number) })} onClick={() => void unlink(l)}><X size={13} /></IconButton>
          </li>
        ))}
      </ul>
      {similar.length > 0 && (
        <div className="mt-2 rounded-lg bg-warn-soft px-3 py-2">
          <p className="font-medium text-warn">{plural(similar.length, t("Maybe a duplicate"), t("Maybe duplicates"))}</p>
          {similar.map((x) => (
            <p key={x.id} className="mt-1 flex items-center gap-2"><Link to={`/app/tickets/${x.id}`} className="min-w-0 flex-1 truncate hover:underline"><span className="text-mute tabular">{ticketRef(x.number)}</span> {x.title}</Link>
              <button type="button" className="text-small font-medium underline underline-offset-2" aria-label={t("Link as a duplicate of {ref}", { ref: ticketRef(x.number) })} title={t("Link as a duplicate of {ref}", { ref: ticketRef(x.number) })} onClick={() => void link(x, "duplicate")}>{t("Link##verb")}</button></p>
          ))}
        </div>
      )}
      {/* out of the dark side panel, whose colours a dialog would inherit */}
      {createPortal(
      <Dialog open={adding} onClose={() => setAdding(false)} title={t("Link {ref} to another ticket", { ref: ticketRef(ticket.number) })}
        footer={<><Button variant="ghost" onClick={() => setAdding(false)}>{t("Cancel")}</Button><Button disabled={!other} loading={busy} onClick={() => other && void link(other, kind)}>{t("Link##verb")}</Button></>}>
        <div className="space-y-4">
          <div><label className="label" htmlFor="link-kind">{t("This ticket")}</label>
            <Select id="link-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="related">{t("is related to")}</option><option value="duplicate">{t("is a duplicate of")}</option><option value="blocks">{t("blocks")}</option><option value="blocked">{t("is blocked by")}</option>
              <option value="incident">{t("is an incident of the problem")}</option><option value="problem">{t("is the problem behind")}</option>
            </Select></div>
          {adding && <TicketPicker not={[ticket.id]} value={other} onPick={setOther} />}
          <p className="text-mute">{t("Only your team sees links.")}</p>
        </div>
      </Dialog>,
      document.body)}
    </Section>
  );
}

/** Shown on a ticket that has incidents: one message and one click solve them all. */
export function ProblemBar({ ticket }: { ticket: Row }) {
  const me = useMe();
  const toast = useToast();
  const refresh = useRefreshTickets();
  const { data: links = [] } = useLinks(ticket.id, me.isStaff);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const incidents = links.filter((l) => l.kind === "incident" && !l.out);
  const waiting = incidents.filter((l) => !["resolved", "closed", "cancelled"].includes(l.ticket.status));
  if (!incidents.length) return null;
  const run = async () => {
    setBusy(true);
    try {
      const r = await must(supabase.rpc("problem_resolve", { p_problem: ticket.id, p_message: message })) as { done: number; skipped: number[] };
      toast(r.skipped.length ? t("{list} still waits for an approval", { list: r.skipped.map(ticketRef).join(", ") }) : plural(r.done, t("{n} incident resolved", { n: r.done }), t("{n} incidents resolved", { n: r.done })), r.skipped.length ? "bad" : "ok");
      setOpen(false); setMessage(""); refresh();
    } catch (e) { toast((e as Error).message, "bad"); }
    finally { setBusy(false); }
  };
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2">
      <p className="min-w-0 flex-1"><strong className="font-medium">{t("Problem##ticket")}</strong> <span className="text-mute">{plural(incidents.length, t("{n} incident, {open} open", { n: incidents.length, open: waiting.length }), t("{n} incidents, {open} open", { n: incidents.length, open: waiting.length }))}</span></p>
      {waiting.length > 0 && (me.isLead || ticket.assignee_id === me.id) && <Button size="sm" onClick={() => setOpen(true)}>{t("Resolve all")}</Button>}
      <Dialog open={open} onClose={() => setOpen(false)} title={t("Resolve the problem and its incidents")}
        footer={<><Button variant="ghost" onClick={() => setOpen(false)}>{t("Cancel")}</Button><Button disabled={!message.trim()} loading={busy} onClick={run}>{t("Send and resolve all")}</Button></>}>
        <label className="label" htmlFor="problem-msg">{t("Message to each requester")}</label>
        <textarea id="problem-msg" className="field min-h-28" maxLength={20000} value={message} onChange={(e) => setMessage(e.target.value)} />
        <p className="mt-2 text-mute">{plural(waiting.length, t("Sent on {n} open incident and on this ticket, then they are resolved.", { n: waiting.length }), t("Sent on {n} open incidents and on this ticket, then they are resolved.", { n: waiting.length }))}</p>
      </Dialog>
    </div>
  );
}
