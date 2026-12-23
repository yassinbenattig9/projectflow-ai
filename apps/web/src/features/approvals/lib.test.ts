import { describe, expect, it } from "vitest";
import { blocks, lastRejection, pickable } from "./lib";

describe("approvals helpers", () => {
  it("blocks the moves the database gate refuses, only while a gate is up", () => {
    expect(blocks("pending", "in_progress")).toBe(true);
    expect(blocks("rejected", "resolved")).toBe(true);
    expect(blocks("pending", "cancelled")).toBe(false);
    expect(blocks("pending", "pending_user")).toBe(false);
    expect(blocks(null, "in_progress")).toBe(false);
  });
  it("never offers the requester or people already pending or approved", () => {
    const people = ["req", "a", "b", "c"].map((id) => ({ id }));
    const chain = [{ approver_id: "a", decision: "pending" as const }, { approver_id: "b", decision: "approved" as const }, { approver_id: "c", decision: "rejected" as const }];
    expect(pickable(people, chain, "req").map((p) => p.id)).toEqual(["c"]);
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
});
