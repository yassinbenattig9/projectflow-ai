/** A ticket's status under the workspace's own name and colour, and the menus that change status, owner and priority. */
import { Avatar, Menu, PriorityTag, type MenuItem } from "../../components/ui";
import { PRIORITY, STATUS, type Person } from "../../lib/data";
import { getLang, t } from "../../lib/prefs";
import type { Priority, TicketStatus } from "../../lib/types";
import type { Row } from "./data";
import { movesFor, prioritiesFor, type StatusRow, type Viewer } from "./lib";

const own = (s: StatusRow) => (getLang() === "fr" ? s.name_fr || s.name : s.name || s.name_fr);
/** `mine`: the reader is the requester, so "waiting" means waiting on them. */
export function statusText(core: TicketStatus, statusId: string | null | undefined, statuses: StatusRow[] | undefined, mine = false) {
  const row = statuses?.find((s) => s.id === statusId) ?? statuses?.find((s) => s.is_default && s.core === core);
  const label = (row && own(row)) || (core === "pending_user" ? (mine ? t("Waiting on you") : t("Waiting on requester")) : STATUS[core].label);
  return { label, tone: row ? `var(--color-dot-${row.color})` : STATUS[core].tone };
}

const Dot = ({ tone }: { tone: string }) => <span className="size-1.5 shrink-0 rounded-full" style={{ background: tone }} aria-hidden />;
export function StatusChip({ ticket, statuses, mine }: { ticket: { status: TicketStatus; status_id?: string | null }; statuses?: StatusRow[]; mine?: boolean }) {
  const s = statusText(ticket.status, ticket.status_id, statuses, mine);
  return <span className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-fg/[.06] px-2 py-0.5 text-small font-medium"><Dot tone={s.tone} /><span className="truncate">{s.label}</span></span>;
}

/** What to send to tickets_bulk(). */
export interface Patch { status?: TicketStatus; status_id?: string | null; assignee_id?: string | null; priority?: Priority; add_label?: string; remove_label?: string }

/** Menu rows for a set of core states, each followed by the workspace's own statuses inside it. Ids are "core" or "core:status_id". */
export function statusItems(cores: TicketStatus[], statuses: StatusRow[] | undefined, current?: { status: TicketStatus; status_id: string | null }): MenuItem[] {
  return [...new Set(cores)].flatMap((core) => {
    const row = (id: string | null): MenuItem => { const s = statusText(core, id, statuses); return { id: id ? `${core}:${id}` : core, label: s.label, icon: <Dot tone={s.tone} /> }; };
    return [row(null), ...(statuses ?? []).filter((s) => !s.is_default && s.core === core).map((s) => row(s.id))];
  }).filter((x) => !current || x.id !== (current.status_id ? `${current.status}:${current.status_id}` : current.status));
}
export const readStatus = (id: string): Patch => { const [status, status_id] = id.split(":"); return { status: status as TicketStatus, status_id: status_id ?? null }; };

const CELL = "inline-flex min-h-7 max-w-full items-center gap-1 rounded-md text-left hover:bg-fg/[.06] focus-visible:outline-2";
interface MenuProps { ticket: Row; me: Viewer; onChange: (p: Patch) => void; disabled?: boolean }

export function StatusMenu({ ticket, me, statuses, onChange, blocked }: MenuProps & { statuses?: StatusRow[]; blocked?: (s: TicketStatus) => string | undefined }) {
  const moves = movesFor(ticket, me);
  const same = me.isStaff && moves.length > 0 && statuses?.some((s) => !s.is_default && s.core === ticket.status) ? [ticket.status] : []; // between two names of one state
  const items = statusItems([...same, ...moves], statuses, ticket).map((x) => { const why = blocked?.(readStatus(x.id).status!); return why ? { ...x, disabled: true, hint: why } : x; });
  const chip = <StatusChip ticket={ticket} statuses={statuses} mine={ticket.requester_id === me.id} />;
  if (!items.length) return chip;
  return <span data-menu="status" className="inline-flex max-w-full"><Menu className={CELL} label={t("Change status")} button={chip} items={items} onSelect={(id) => onChange(readStatus(id))} /></span>;
}

export function PriorityMenu({ ticket, me, onChange }: MenuProps) {
  const items = prioritiesFor(ticket, me);
  const tag = <PriorityTag priority={ticket.priority} />;
  if (items.length < 2) return tag;
  return <span data-menu="priority" className="inline-flex"><Menu className={`${CELL} px-1`} label={t("Change priority")} button={tag} value={ticket.priority}
    items={items.map((p) => ({ id: p, label: PRIORITY[p].label }))} onSelect={(p) => onChange({ priority: p as Priority })} /></span>;
}

/** Everyone who can own a ticket, "me" first. */
export const ownerItems = (people: Map<string, Person> | undefined, meId: string): MenuItem[] =>
  [...(people?.values() ?? [])].filter((p) => p.role !== "requester").sort((a, b) => Number(b.id === meId) - Number(a.id === meId) || a.full_name.localeCompare(b.full_name))
    .map((p) => ({ id: p.id, label: p.id === meId ? t("{name} (me)", { name: p.full_name }) : p.full_name, icon: <Avatar name={p.full_name} color={p.avatar_color} size={18} />, hint: p.availability === "available" ? undefined : t(p.availability.replace("_", " ")) }));

export function OwnerMenu({ ticket, me, people, onChange }: MenuProps & { people?: Map<string, Person> }) {
  const p = ticket.assignee_id ? people?.get(ticket.assignee_id) : null;
  const face = p ? <span className="flex min-w-0 items-center gap-1.5"><Avatar name={p.full_name} color={p.avatar_color} size={20} /><span className="truncate">{p.full_name}</span></span> : <span className="text-mute">{t("Unassigned")}</span>;
  if (ticket.merged_into || !["new", "queued", "assigned", "in_progress", "pending_user"].includes(ticket.status)) return face;
  if (me.isLead) return (
    <span data-menu="owner" className="inline-flex max-w-full"><Menu className={`${CELL} px-1`} label={t("Change owner")} button={face} value={ticket.assignee_id ?? undefined} onSelect={(id) => onChange({ assignee_id: id === "none" ? null : id })}
      items={[...ownerItems(people, me.id), ...(["assigned", "in_progress"].includes(ticket.status) ? [{ id: "none", label: t("Back to the queue") }] : [])]} /></span>
  );
  if (me.isStaff && !p) return <span data-menu="owner"><button type="button" className={`${CELL} px-1 font-medium underline underline-offset-2`} onClick={() => onChange({ assignee_id: me.id })}>{t("Take it")}</button></span>;
  return face;
}
/** Opens the menu of that kind inside `root`, for a keyboard shortcut. */
export const openMenu = (kind: "status" | "owner" | "priority" | "label" | "canned", root: ParentNode | null = document) =>
  root?.querySelector<HTMLButtonElement>(`[data-menu="${kind}"] button`)?.click();
