import { describe, expect, it } from "vitest";
import { barSpan, bucketOf, burndown, criticalPath, dragDates, extractMentions, leaveNote, mentionQuery, monthGrid, patchPage, priorValues, progress, readFilters, readView, spreadWork, viewPath, withoutTasks } from "./lib";
import { builtIns } from "./templates";

const TODAY = "2026-06-17"; // a Wednesday

describe("filters", () => {
  it("reads only valid values from the URL", () => {
    expect(readFilters(new URLSearchParams("priority=urgent&status=done&due=week&from=2026-01-01&to=nope&q=%20vpn%20"))).toEqual(
      { status: "done", due: "week", from: "2026-01-01", q: "vpn" });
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
  it("finds mentions and the one being typed", () => {
    const people = [{ id: "1", full_name: "Karim Haddad" }, { id: "2", full_name: "Sarah Benali" }];
    expect(extractMentions("thanks @Karim Haddad and @Karim Haddad", people)).toEqual(["1"]);
    expect(mentionQuery("hi @Kar", 7)).toEqual({ start: 3, query: "Kar" });
    expect(mentionQuery("mail me@corp", 12)).toBeNull();
  });
});

describe("leave warning", () => {
  // 2026-12-24 is a Thursday: leave Thu, Fri, then Mon 28 (the weekend isn't listed)
  const leave = new Map([["u|2026-12-24", false], ["u|2026-12-25", false], ["u|2026-12-28", true], ["v|2027-01-04", false]]);
  it("says until when, across a weekend", () => expect(leaveNote(leave, "u", "2026-12-24", null)).toEqual({ kind: "until", day: "2026-12-28" }));
  it("warns about the due date", () => expect(leaveNote(leave, "v", "2026-12-24", "2027-01-04")).toEqual({ kind: "due" }));
  it("says nothing otherwise", () => expect(leaveNote(leave, "v", "2026-12-24", "2027-01-05")).toBeNull());
});

describe("views", () => {
  it("reads only what it knows from the URL", () => {
    expect(readView(new URLSearchParams("group=assignee&sort=rank;drop&dir=desc&cols=due,nope,points&subs=hide"))).toEqual({ group: "assignee", sort: "due", desc: true, cols: ["due", "points"], hideSubs: true });
  });
  it("gives the same view one address, without the open task", () => {
    expect(viewPath("/app/board", "?task=1&q=a&due=week")).toBe(viewPath("/app/board", "?due=week&q=a"));
    expect(viewPath("/app/board", "?task=1")).toBe("/app/board");
  });
});

describe("pages of tasks", () => {
  const row = (id: string, status: string, rank: number, parent_id: string | null = null) => ({ id, status, rank, parent_id });
  const page = { total: 60, groups: [{ key: "todo", count: 58, tasks: [row("a", "todo", 1), row("b", "todo", 2, "a")] }, { key: "done", count: 2, tasks: [row("c", "done", 5), row("d", "done", 9)] }] };
  const show = (p: typeof page) => p.groups.map((g) => [g.key, g.count, g.tasks.map((x) => x.id).join("")]);
  it("moves a card to its new column with the counts", () => {
    expect(show(patchPage(page, ["a"], { status: "done", rank: 7 }, "status", true))).toEqual([["todo", 57, "b"], ["done", 3, "cad"]]);
    expect(show(patchPage(page, ["a"], { status: "blocked" }, "status", true))).toEqual([["todo", 57, "b"], ["done", 2, "cd"], ["blocked", 1, "a"]]);
    expect(show(patchPage(page, ["a"], { rank: 3 }, "status", true))).toEqual([["todo", 58, "ba"], ["done", 2, "cd"]]);
  });
  it("hides a deleted task and its sub-tasks", () => {
    const p = withoutTasks(page, new Set(["a"]));
    expect([p.total, show(p)]).toEqual([58, [["todo", 56, ""], ["done", 2, "cd"]]]);
  });
  it("remembers what an undo puts back", () => {
    expect(priorValues([row("a", "todo", 1), row("b", "done", 1), row("c", "todo", 9)], ["status"])).toEqual([{ ids: ["a", "c"], patch: { status: "todo" } }, { ids: ["b"], patch: { status: "done" } }]);
  });
});

describe("planning", () => {
  const work = new Set([1, 2, 3, 4, 5]);
  it("moves and stretches a bar without crossing its ends", () => {
    const x = { start_date: "2027-01-04", due_date: "2027-01-06" };
    expect(dragDates(x, "move", 2)).toEqual({ start_date: "2027-01-06", due_date: "2027-01-08" });
    expect(dragDates(x, "end", -9)).toEqual({ start_date: "2027-01-04", due_date: "2027-01-04" });
    expect(dragDates(x, "start", 9)).toEqual({ start_date: "2027-01-06", due_date: "2027-01-06" });
    expect(dragDates({ start_date: null, due_date: "2027-01-06" }, "move", 1)).toEqual({ start_date: null, due_date: "2027-01-07" });
  });
  it("finds the critical path across a weekend", () => {
    const tasks = [["a", "2027-01-04", "2027-01-08"], ["b", "2027-01-11", "2027-01-13"], ["side", "2027-01-04", "2027-01-05"]].map(([id, s, d]) => ({ id: id!, start_date: s!, due_date: d! }));
    const deps = [{ task_id: "b", blocked_by: "a" }, { task_id: "b", blocked_by: "side" }];
    expect([...criticalPath(tasks, deps, work)].sort()).toEqual(["a", "b"]);
  });
  it("burns down from recorded events", () => {
    const e = (at: string, points: number, done_points: number) => ({ at: `${at}T12:00:00`, tasks: 0, done_tasks: 0, points, done_points });
    const b = burndown([e("2027-01-01", 10, 0), e("2027-01-05", 0, 4), e("2027-01-06", 3, 0)], { starts_on: "2027-01-04", ends_on: "2027-01-08" }, "2027-01-06");
    expect(b.unit).toBe("points");
    expect(b.days.map((d) => d.left)).toEqual([10, 6, 9, null, null]);
    expect(b.days.map((d) => d.ideal)).toEqual([10, 7.5, 5, 2.5, 0]);
  });
  it("shares and spreads effort, late work first", () => {
    const x = (id: string, start: string | null, due: string, h: number, users: string[]) => ({ id, start_date: start, due_date: due, estimate_hours: h, estimate_points: null, task_assignees: users.map((user_id) => ({ user_id })) });
    // Thursday to Tuesday = 4 working days, two per week, two people
    const m = spreadWork([x("t", "2027-01-07", "2027-01-12", 16, ["u", "v"]), x("late", null, "2026-12-01", 5, [])], "hours", work, "2027-01-06");
    expect([m.get("u|2027-01-04")?.load, m.get("v|2027-01-11")?.load, m.get("none|2027-01-04")?.load]).toEqual([4, 4, 5]);
  });
});

describe("built-in templates", () => {
  it.each(["en", "fr"] as const)("are complete and in order (%s)", (lang) => {
    const all = builtIns(lang);
    expect(all).toHaveLength(6);
    for (const { id, body } of all) {
      const seen = new Set<string>(), keys = new Set(body.tasks.map((x) => x.key));
      expect(keys.size, id).toBe(body.tasks.length);
      for (const x of body.tasks) {
        if (x.parent) expect(seen.has(x.parent), `${id}/${x.key}`).toBe(true); // project_create() needs the parent first
        for (const a of x.after ?? []) { expect(keys.has(a), `${id}/${x.key} after ${a}`).toBe(true); expect(body.tasks.find((y) => y.key === a)!.due!, `${id}/${x.key} after ${a}`).toBeLessThanOrEqual(x.start!); }
        expect(x.start!).toBeLessThanOrEqual(x.due!);
        seen.add(x.key!);
      }
    }
  });
});
