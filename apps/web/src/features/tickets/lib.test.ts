import { describe, expect, it } from "vitest";
import { applyFilters, fillVars, movesFor, prioritiesFor, readFilters, slashQuery, type TicketCore, type Viewer } from "./lib";

const agent: Viewer = { id: "a", isStaff: true, isLead: false }, lead: Viewer = { id: "l", isStaff: true, isLead: true }, asker: Viewer = { id: "r", isStaff: false, isLead: false };
const tk = (x: Partial<TicketCore>): TicketCore => ({ status: "assigned", assignee_id: "a", requester_id: "r", priority: "normal", closed_at: null, ...x });

describe("moves", () => {
  it("an owner resolves in one step, a colleague can't, a manager can also close", () => {
    expect(movesFor(tk({}), agent)).toEqual(["in_progress", "pending_user", "resolved", "queued"]);
    expect(movesFor(tk({ assignee_id: "b" }), agent)).toEqual([]);
    expect(movesFor(tk({ assignee_id: null, status: "queued" }), agent)).toContain("resolved");
    expect(movesFor(tk({ assignee_id: "b" }), lead)).toContain("closed");
  });
  it("a requester confirms, reopens within 14 days, or cancels", () => {
    expect(movesFor(tk({ status: "resolved" }), asker)).toEqual(["closed", "in_progress"]);
    const closed = (d: number) => movesFor(tk({ status: "closed", closed_at: new Date(Date.now() - d * 86_400_000).toISOString() }), asker);
    expect([closed(3), closed(20)]).toEqual([["in_progress"], []]);
    expect(movesFor(tk({ status: "resolved", merged_into: "x" }), lead)).toEqual([]);
  });
  it("only a manager lowers a priority", () => {
    expect(prioritiesFor(tk({}), agent)).toEqual(["normal", "high", "critical"]);
    expect(prioritiesFor(tk({}), lead)).toHaveLength(4);
    expect(prioritiesFor(tk({}), asker)).toEqual([]);
  });
});

describe("filters", () => {
  const read = (s: string) => readFilters(new URLSearchParams(s));
  it("sort due soonest first, finished tickets newest first", () => {
    expect(read("")).toMatchObject({ view: "open", sort: "resolution_due", asc: true });
    expect(read("view=done")).toMatchObject({ sort: "updated_at", asc: false });
    expect(read("sort=number.desc")).toMatchObject({ sort: "number", asc: false });
  });
  it("drop what isn't a known value", () => {
    expect(read("view=x&owner=1),or(status.eq.new&priority=zzz&status=foo&label=1&sort=body.asc&due=never"))
      .toMatchObject({ view: "open", owner: undefined, priority: undefined, status: undefined, label: undefined, sort: "resolution_due", due: undefined });
  });
  it("late leaves out tickets waiting on the requester; a search looks in every status", () => {
    const calls: unknown[][] = [];
    const q: any = new Proxy({}, { get: (_, k) => (...a: unknown[]) => { calls.push([k, ...a]); return q; } });
    applyFilters(q, read("view=mine&due=late"), agent, true);
    expect(calls.map((c) => c[0])).toEqual(["in", "lt"]);
    expect(calls[0]![2]).not.toContain("pending_user");
  });
});

describe("canned replies", () => {
  it("fill the three variables and nothing else", () => {
    expect(fillVars("Hi {requester}, {reference} {agent} {password}", { requester: "$& Ann", reference: "TCK-1", agent: "K" })).toBe("Hi $& Ann, TCK-1 K {password}");
  });
  it("open on a slash that starts a word, not inside a path", () => {
    expect(slashQuery("/res", 4)).toEqual({ start: 0, query: "res" });
    expect(slashQuery("see http://x", 12)).toBeNull();
    expect(slashQuery("and/or", 6)).toBeNull();
  });
});
