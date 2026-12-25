/** What the ticket page needs from approvals: the gate badge, which moves it blocks, and timeline wording. */
import { t } from "../../lib/prefs";
import { useChain } from "./data";
import type { Gate } from "./lib";

export { blocks } from "./lib";

export const useApprovalGate = (ticketId: string | undefined): Gate => useChain(ticketId ?? "", !!ticketId).data?.ticket?.approval_gate ?? null;

export const gateText = (gate: Gate) => (gate === "pending" ? t("Waiting for approval") : gate === "rejected" ? t("Approval rejected") : "");

export function GateBadge({ gate }: { gate: Gate }) {
  if (!gate) return null;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-rose/40 bg-rose/[.08] px-2.5 py-0.5 text-[12px] font-medium text-rose-ink">
      <span className="size-1.5 rounded-full bg-rose" />{gateText(gate)}
    </span>
  );
}

type Ev = { from_value: string | null; to_value: string | null };
/** ticket_events written by request_approval / decide_approval; the reason is stored as typed, the wording here. */
export const APPROVAL_EVENTS: Record<string, (e: Ev, name: (id: string | null) => string) => string> = {
  approval_requested: (e, n) => t("asked {x} to approve (step {n})", { x: n(e.to_value), n: e.from_value ?? "" }),
  approval_approved: (e) => (e.to_value ? t("approved: “{x}”", { x: e.to_value }) : t("approved the request")),
  approval_reassigned: (e, n) => t("moved the approval from {a} to {b}", { a: n(e.from_value), b: n(e.to_value) }),
  approval_delegated: (e, n) => t("asked {x} to approve in their place", { x: n(e.to_value) }),
  approval_withdrawn: (e, n) => t("withdrew the approval asked of {x}", { x: n(e.from_value) }),
  approval_rejected: (e) => t("rejected the request: “{x}”", { x: e.to_value ?? "" }),
};
