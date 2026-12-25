/** Ticket rules the screens need before asking the database, which stays the source of truth. Pure, so they are tested. */
import { PRIORITY } from "../../lib/data";
import { after, type Cursor } from "../../lib/lists";
import type { Priority, Ticket, TicketStatus } from "../../lib/types";

export interface Viewer { id: string; isStaff: boolean; isLead: boolean }
export interface StatusRow { id: string; core: TicketStatus; is_default: boolean; name: string; name_fr: string; color: string; position: number }
export type TicketCore = Pick<Ticket, "status" | "assignee_id" | "requester_id" | "priority" | "closed_at"> & { merged_into?: string | null };

const OPEN: TicketStatus[] = ["new", "queued", "assigned", "in_progress", "pending_user"];
const DAY = 86_400_000;

/** Where this person may move the ticket: mirrors public.ticket_transition_allowed(). */
export function movesFor(t: TicketCore, me: Viewer, now = Date.now()): TicketStatus[] {
  if (t.merged_into) return [];
  const out: TicketStatus[] = [];
  const open = OPEN.includes(t.status), mine = t.assignee_id === me.id, asked = t.requester_id === me.id;
  if (me.isStaff && open && (mine || me.isLead || !t.assignee_id)) {
    out.push(...(["in_progress", "pending_user", "resolved"] as const).filter((s) => s !== t.status));
    if (t.assignee_id && (t.status === "assigned" || t.status === "in_progress")) out.push("queued");
  }
  if (asked || me.isLead) {
    if (t.status === "pending_user" && !out.includes("in_progress")) out.push("in_progress");
    if (t.status === "resolved") out.push("closed", "in_progress");
    if (t.status === "closed" && t.closed_at && now - Date.parse(t.closed_at) < 14 * DAY) out.push("in_progress");
    if (["new", "queued", "assigned"].includes(t.status)) out.push("cancelled");
  }
  if (me.isLead && open) out.push("closed");
  return out;
}

/** Priorities this person may set: an owner can raise one, only a manager can lower it. */
export function prioritiesFor(t: TicketCore, me: Viewer): Priority[] {
  if (!OPEN.includes(t.status) || !(me.isLead || (me.isStaff && t.assignee_id === me.id))) return [];
  return (Object.keys(PRIORITY) as Priority[]).filter((p) => me.isLead || PRIORITY[p].weight >= PRIORITY[t.priority].weight);
}

// ─── the list: everything on screen is in the address, so a view can be linked, saved and reopened
export const VIEWS = ["open", "mine", "queued", "done", "all"] as const;
export type View = (typeof VIEWS)[number];
export const SORTS = ["resolution_due", "updated_at", "created_at", "number", "priority", "status"] as const;
export type Sort = (typeof SORTS)[number];
export interface Filters { view: View; due?: "late" | "today"; owner?: string; priority?: Priority; status?: string; label?: string; app?: string; sort: Sort; asc: boolean }
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const CORES = [...OPEN, "resolved", "closed", "cancelled"] as string[];
export const FILTER_KEYS = ["view", "due", "owner", "priority", "status", "label", "app", "sort"] as const;

/** Reads the address (or a saved view), dropping anything that isn't a value we know: it goes into a database filter. */
export function readFilters(p: { get(k: string): string | null }): Filters {
  const id = (k: string) => { const v = p.get(k); return v && UUID.test(v) ? v : undefined; };
  const view = VIEWS.find((v) => v === p.get("view")) ?? "open";
  const due = p.get("due"), priority = p.get("priority"), status = p.get("status"), owner = p.get("owner");
  const [key, dir] = (p.get("sort") ?? "").split(".");
  const sort = SORTS.find((s) => s === key);
  const finished = view === "done" || view === "all"; // a deadline orders work to do; what is finished reads newest first
  return {
    view, due: due === "late" || due === "today" ? due : undefined, owner: owner === "none" || owner === "me" ? owner : id("owner"),
    priority: priority && priority in PRIORITY ? (priority as Priority) : undefined, status: status && CORES.includes(status) ? status : id("status"),
    label: id("label"), app: id("app"), sort: sort ?? (finished ? "updated_at" : "resolution_due"), asc: sort ? dir !== "desc" : !finished,
  };
}

interface Query<Q> { eq(c: string, v: string): Q; is(c: string, v: null): Q; in(c: string, v: readonly string[]): Q; lt(c: string, v: string): Q; gte(c: string, v: string): Q; or(f: string): Q }
/** Adds the filters to a tickets query. With a search, the view gives way (words are looked up in every status); what was picked on purpose stays. */
export function applyFilters<Q extends Query<Q>>(query: Q, f: Filters, me: Viewer, searching = false, now = new Date()): Q {
  let q = query;
  if (!searching) {
    if (f.view === "open") q = q.in("status", OPEN);
    if (f.view === "mine") q = me.isStaff ? q.eq("assignee_id", me.id).in("status", OPEN) : q.eq("requester_id", me.id);
    if (f.view === "queued") q = q.in("status", ["new", "queued"]);
    if (f.view === "done") q = q.in("status", ["resolved", "closed"]);
  }
  if (f.due) {
    // waiting on the requester isn't late: the ball is in their court
    q = q.in("status", ["new", "queued", "assigned", "in_progress"]);
    const end = new Date(now); end.setHours(24, 0, 0, 0);
    q = f.due === "late" ? q.lt("resolution_due", now.toISOString()) : q.gte("resolution_due", now.toISOString()).lt("resolution_due", end.toISOString());
  }
  if (f.owner) q = f.owner === "none" ? q.is("assignee_id", null) : q.eq("assignee_id", f.owner === "me" ? me.id : f.owner);
  if (f.priority) q = q.eq("priority", f.priority);
  if (f.status) q = UUID.test(f.status) ? q.eq("status_id", f.status) : q.eq("status", f.status);
  if (f.app) q = q.eq("application_id", f.app);
  return q;
}
export const afterRow = (f: Filters, c: Cursor) => after(f.sort, f.asc, c);

// ─── canned replies
/** {requester}, {reference} and {agent}, as typed in a canned reply. Anything else in braces is left alone. */
export const fillVars = (text: string, v: { requester: string; reference: string; agent: string }) =>
  text.replace(/\{(requester|reference|agent)\}/g, (_, k: keyof typeof v) => v[k]);
/** The "/word" being typed at the start of a line or after a space, right before the caret. */
export function slashQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)\/([\p{L}\p{N} _-]{0,40})$/u.exec(text.slice(0, caret));
  return m ? { start: caret - m[2]!.length - 1, query: m[2]! } : null;
}

// ─── previous / next: the list you came from, kept for this tab
interface Trail { ids: string[]; back: string }
const TRAIL = "pf-ticket-trail";
export function saveTrail(ids: string[], back: string) { try { sessionStorage.setItem(TRAIL, JSON.stringify({ ids, back })); } catch { /* private mode: no arrows */ } }
export function readTrail(id: string): { back: string; at: number; total: number; prev?: string; next?: string } | null {
  try {
    const t = JSON.parse(sessionStorage.getItem(TRAIL) ?? "null") as Trail | null;
    const at = t?.ids.indexOf(id) ?? -1;
    return t && at >= 0 ? { back: t.back, at, total: t.ids.length, prev: t.ids[at - 1], next: t.ids[at + 1] } : null;
  } catch { return null; }
}
