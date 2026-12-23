import type { TicketStatus } from "../../lib/types";
import type { Approval } from "./data";

/** What public.approval_gate() says holds a ticket back. */
export type Gate = "pending" | "rejected" | null;
/** Moves tickets_approval_gate refuses while a gate is up (mirrors the trigger). */
export const GATED: TicketStatus[] = ["in_progress", "resolved", "closed"];
export const blocks = (gate: Gate | undefined, to: TicketStatus) => !!gate && GATED.includes(to);

/** Who can still be asked: never the requester, nor anyone pending or approved in the chain (a rejecter may be asked again). */
export function pickable<P extends { id: string }>(people: P[], chain: Pick<Approval, "approver_id" | "decision">[], requester: string) {
  const inChain = new Set(chain.filter((a) => a.decision !== "rejected").map((a) => a.approver_id));
  return people.filter((p) => p.id !== requester && !inChain.has(p.id));
}

/** The rejection that stopped the chain, if any. */
export const lastRejection = <A extends Pick<Approval, "decision" | "decided_at">>(chain: A[]) =>
  chain.filter((a) => a.decision === "rejected").sort((a, b) => (b.decided_at ?? "").localeCompare(a.decided_at ?? ""))[0];
