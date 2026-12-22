import { describe, expect, it } from "vitest";
import { applyFilters, barSpan, blockedIds, leaveNote, bucketOf, dependents, extractMentions, mentionQuery, monthGrid, progress, readFilters, sortTasks, type WorkTaskLike } from "./lib";

const task = (over: Partial<WorkTaskLike>): WorkTaskLike => ({
  id: "t", title: "Task", status: "todo", priority: "normal", project_id: null, due_date: null, rank: 0, created_at: "2026-01-01", ...over,
});
const TODAY = "2026-06-17"; // a Wednesday

describe("filters", () => {
  it("reads only valid values from the URL", () => {
    expect(readFilters(new URLSearchParams("priority=urgent&status=done&due=week&from=2026-01-01&to=nope&q=%20vpn%20"))).toEqual(
      { status: "done", due: "week", from: "2026-01-01", q: "vpn" });
  });
  it("filters by assignee, label, project and due range", () => {
    const tasks = [
      task({ id: "a", task_assignees: [{ user_id: "me" }], due_date: "2026-06-16", task_labels: [{ label_id: "L" }], project_id: "P" }),
      task({ id: "b", due_date: "2026-06-21" }),
      task({ id: "c", due_date: "2026-06-22", status: "done" }),
      task({ id: "d" }),
    ];
    const ids = (f: Parameters<typeof applyFilters>[1]) => applyFilters(tasks, f, "me", TODAY).map((t) => t.id);
    expect(ids({ assignee: "me" })).toEqual(["a"]);
    expect(ids({ assignee: "none" })).toEqual(["b", "c", "d"]);
    expect(ids({ label: "L", project: "P" })).toEqual(["a"]);
    expect(ids({ project: "none" })).toEqual(["b", "c", "d"]);
    expect(ids({ due: "overdue" })).toEqual(["a"]);
    expect(ids({ due: "week" })).toEqual(["b"]); // through Sunday
    expect(ids({ due: "none" })).toEqual(["d"]);
    expect(ids({ due: "range", from: "2026-06-20", to: "2026-06-22" })).toEqual(["b", "c"]);
  });
});

describe("dates", () => {
  it("buckets due dates for My work", () => {
    expect(["2026-06-01", TODAY, "2026-06-21", "2026-06-22", null].map((d) => bucketOf(d, TODAY))).toEqual(["overdue", "today", "week", "later", "none"]);
  });
  it("builds a Monday-first month grid", () => {
    const g = monthGrid(2026, 5); // June 2026 starts on a Monday
    expect(g).toHaveLength(42);
    expect(g[0]).toBe("2026-06-01");
    expect(monthGrid(2026, 6)[0]).toBe("2026-06-29"); // July 1st is a Wednesday
  });
  it("spans timeline bars from start to due", () => {
    expect(barSpan({ start_date: "2026-01-02", due_date: "2026-01-05" })).toEqual({ start: "2026-01-02", end: "2026-01-05" });
    expect(barSpan({ due_date: "2026-01-05" })).toEqual({ start: "2026-01-05", end: "2026-01-05" });
    expect(barSpan({ due_date: null })).toBeNull();
  });
});

describe("details", () => {
  it("counts checklist progress", () => {
    expect(progress([{ done: true }, { done: false }])).toEqual({ done: 1, total: 2, ratio: 0.5 });
    expect(progress(undefined).ratio).toBe(0);
  });
  it("excludes tasks that wait on this one from its possible blockers", () => {
    const deps = [{ task_id: "b", blocked_by: "a" }, { task_id: "c", blocked_by: "b" }, { task_id: "x", blocked_by: "y" }];
    expect([...dependents(deps, "a")].sort()).toEqual(["a", "b", "c"]);
  });
  it("finds mentions and the one being typed", () => {
    const people = [{ id: "1", full_name: "Karim Haddad" }, { id: "2", full_name: "Sarah Benali" }];
    expect(extractMentions("thanks @Karim Haddad and @Karim Haddad", people)).toEqual(["1"]);
    expect(mentionQuery("hi @Kar", 7)).toEqual({ start: 3, query: "Kar" });
    expect(mentionQuery("mail me@corp", 12)).toBeNull();
  });
  it("sorts with undated tasks last", () => {
    const list = [task({ id: "a", due_date: null }), task({ id: "b", due_date: "2026-02-01" }), task({ id: "c", due_date: "2026-01-01" })];
    expect(sortTasks(list, "due", 1).map((t) => t.id)).toEqual(["c", "b", "a"]);
    expect(sortTasks(list, "due", -1).map((t) => t.id)).toEqual(["b", "c", "a"]);
  });
});

describe("wave 2", () => {
  it("marks tasks whose blocker isn't done, ignoring blockers you can't see", () => {
    const tasks = [{ id: "a", status: "todo" }, { id: "b", status: "done" }, { id: "c", status: "todo" }];
    const deps = [{ task_id: "c", blocked_by: "a" }, { task_id: "a", blocked_by: "b" }, { task_id: "b", blocked_by: "hidden" }];
    expect([...blockedIds(deps, tasks)]).toEqual(["c"]);
  });
  it("puts critical first on the first priority sort", () => {
    const rows = [task({ id: "l", priority: "low" }), task({ id: "c", priority: "critical" }), task({ id: "h", priority: "high" })];
    expect(sortTasks(rows, "priority", 1).map((x) => x.id)).toEqual(["c", "h", "l"]);
  });
});

describe("leave warning", () => {
  // 2026-12-24 is a Thursday: leave Thu, Fri, then Mon 28 (the weekend isn't listed)
  const leave = new Map([["u|2026-12-24", false], ["u|2026-12-25", false], ["u|2026-12-28", true], ["v|2027-01-04", false]]);
  it("says until when, across a weekend", () => expect(leaveNote(leave, "u", "2026-12-24", null)).toEqual({ kind: "until", day: "2026-12-28" }));
  it("warns about the due date", () => expect(leaveNote(leave, "v", "2026-12-24", "2027-01-04")).toEqual({ kind: "due" }));
  it("says nothing otherwise", () => expect(leaveNote(leave, "v", "2026-12-24", "2027-01-05")).toBeNull());
});

it("keeps done tasks at the bottom whatever the sort", () => {
  const rows = [task({ id: "d", status: "done", due_date: "2026-01-01" }), task({ id: "a", due_date: "2026-02-01" }), task({ id: "b" })];
  expect(sortTasks(rows, "due", 1).map((x) => x.id)).toEqual(["a", "b", "d"]);
  expect(sortTasks(rows, "due", -1).map((x) => x.id)).toEqual(["a", "b", "d"]);
});
