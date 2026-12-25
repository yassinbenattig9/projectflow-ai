import { describe, expect, it } from "vitest";
import { blocks, canWithdraw, lastRejection, leadDue, pickable } from "./lib";

describe("approvals helpers", () => {
  it("blocks the moves the database gate refuses, only while a gate is up", () => {
    expect(blocks("pending", "in_progress")).toBe(true);
    expect(blocks("rejected", "resolved")).toBe(true);
    expect(blocks("pending", "cancelled")).toBe(false);
    expect(blocks("pending", "pending_user")).toBe(false);
    expect(blocks(null, "in_progress")).toBe(false);
  });
  it("never offers yourself, the requester or people already pending or approved", () => {
    const people = ["req", "me", "a", "b", "c"].map((id) => ({ id }));
    const chain = [{ approver_id: "a", decision: "pending" as const }, { approver_id: "b", decision: "approved" as const }, { approver_id: "c", decision: "rejected" as const }];
    expect(pickable(people, chain, "req", "me").map((p) => p.id)).toEqual(["c"]);
  });
  it("finds the latest rejection", () => {
    const chain = [
      { decision: "rejected" as const, decided_at: "2026-01-01T10:00:00Z", id: 1 },
      { decision: "approved" as const, decided_at: "2026-01-02T10:00:00Z", id: 2 },
      { decision: "rejected" as const, decided_at: "2026-01-03T10:00:00Z", id: 3 },
    ];
    expect(lastRejection(chain)?.id).toBe(3);
    expect(lastRejection([])).toBeUndefined();
  });
  it("asks for a manager after a rejection, and offers to withdraw only what the database lets go", () => {
    const people = new Map([["lead", { role: "manager" }], ["bob", { role: "requester" }]]);
    const no = { id: "1", approver_id: "bob", decision: "rejected" as const, decided_at: "2026-01-01T10:00:00Z", step: 1 };
    const ask = { id: "2", approver_id: "lead", decision: "pending" as const, decided_at: null, step: 2, requested_by: "me" };
    expect([leadDue([], people), leadDue([no], people), leadDue([no, ask], people), leadDue([no, ask], people, "2")]).toEqual([false, true, false, true]);
    const me = { id: "me", isLead: false }, free = { assignee_id: "x", released_by: null };
    expect(canWithdraw(ask, me, free, [ask], people)).toBe(true);
    expect(canWithdraw(ask, me, free, [no, ask], people)).toBe(false);
    expect(canWithdraw(ask, me, { ...free, assignee_id: "me" }, [ask], people)).toBe(false);
    expect(canWithdraw(ask, me, { ...free, released_by: "me" }, [ask], people)).toBe(false);
    expect(canWithdraw({ ...ask, requested_by: "x" }, me, free, [ask], people)).toBe(false);
    expect(canWithdraw(ask, { id: "z", isLead: true }, { ...free, assignee_id: "z" }, [no, ask], people)).toBe(true);
  });
});
