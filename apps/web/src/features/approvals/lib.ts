import type { TicketStatus } from "../../lib/types";
import type { Approval } from "./data";

/** What public.approval_gate() says holds a ticket back. */
export type Gate = "pending" | "rejected" | null;
/** Moves tickets_approval_gate refuses while a gate is up (mirrors the trigger). */
export const GATED: TicketStatus[] = ["in_progress", "resolved", "closed"];
export const blocks = (gate: Gate | undefined, to: TicketStatus) => !!gate && GATED.includes(to);

/** Who can still be asked: never yourself, the requester, nor anyone pending or approved in the chain (a rejecter may be asked again). */
export function pickable<P extends { id: string }>(people: P[], chain: Pick<Approval, "approver_id" | "decision">[], requester: string | null, me: string) {
  const inChain = new Set(chain.filter((a) => a.decision !== "rejected").map((a) => a.approver_id));
  return people.filter((p) => p.id !== me && p.id !== requester && !inChain.has(p.id));
}

/** The rejection that stopped the chain, if any. */
export const lastRejection = <A extends Pick<Approval, "decision" | "decided_at">>(chain: A[]) =>
  chain.filter((a) => a.decision === "rejected").sort((a, b) => (b.decided_at ?? "").localeCompare(a.decided_at ?? ""))[0];

const manages = (role: string | undefined) => role === "manager" || role === "admin";
/** Rejected, and no manager has approved since nor is asked to (mirrors approval_lead_due). `except`: as if that approval were gone. */
export function leadDue(chain: Pick<Approval, "id" | "approver_id" | "decision" | "decided_at" | "step">[], people: Map<string, { role: string }> | undefined, except?: string) {
  const r = lastRejection(chain);
  return !!r && !chain.some((a) => a.id !== except && manages(people?.get(a.approver_id)?.role)
    && (a.decision === "pending" || (a.decision === "approved" && (a.decided_at ?? "") > (r.decided_at ?? ""))));
}
/** Mirrors withdraw_approval: a manager, or whoever asked for it unless they work on the ticket. */
export function canWithdraw(a: Pick<Approval, "id" | "approver_id" | "requested_by">, me: { id: string; isLead: boolean }, ticket: { assignee_id: string | null; released_by: string | null },
  chain: Parameters<typeof leadDue>[0], people: Parameters<typeof leadDue>[1]) {
  if (me.isLead) return true;
  return a.requested_by === me.id && ticket.assignee_id !== me.id && ticket.released_by !== me.id
    && !(manages(people?.get(a.approver_id)?.role) && leadDue(chain, people, a.id));
}
