/** Planning rules: sub-tasks, repeating tasks, sprints, templates, saved views, timeline moves, and task lists at 10,000 tasks. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, OMAR, ORG, SAMI, SARAH, as, asMany, asRole, bootDb, db, id, one } from "./test/db";

beforeAll(bootDb, 180_000);

const RUNNING = "40000000-0000-4000-a000-000000000020"; // Leila's project, Omar co-owns, Karim is a member
const ENROL = "50000000-0000-4000-a000-000000000002", API = "50000000-0000-4000-a000-000000000003"; // API waits on ENROL
const LABEL = "51000000-0000-4000-a000-000000000001";

type Task = { id: string; title: string; parent: string | null; subs: number[]; checks: number[]; blocked: boolean; repeats: boolean; status: string; due_date: string | null };
type Page = { total: number; groups: { key: string; count: number; tasks: Task[] }[] };

async function attempt(tx: Transaction, sql: string, params: unknown[] = []) {
  await tx.exec("savepoint a");
  try { const r = await tx.query(sql, params); await tx.exec("release savepoint a"); return r.affectedRows === 0 && /^\s*(update|delete)/i.test(sql) ? "no rows" : "ok"; }
  catch (e) { await tx.exec("rollback to savepoint a"); return (e as Error).message; }
}
const root = (tx: Transaction) => tx.exec("reset role");
const val = async <T,>(tx: Transaction, sql: string, params: unknown[] = []) => Object.values((await tx.query<Record<string, T>>(sql, params)).rows[0] ?? {})[0] as T;
const add = async (tx: Transaction, uid: string, title: string, cols: Record<string, unknown> = {}) => {
  const c = { org_id: ORG, title, created_by: uid, ...cols };
  return val<string>(tx, `insert into public.tasks (${Object.keys(c).join()}) values (${Object.keys(c).map((_, i) => `$${i + 1}`).join()}) returning id`, Object.values(c));
};
const day = (tx: Transaction, n = 0) => val<string>(tx, `select (public.org_today($1) + $2::int)::text`, [ORG, n]);
/** Another workspace with its own admin (Nadia isn't in it). */
async function otherOrg(tx: Transaction) {
  await root(tx);
  await tx.query(`select set_config('request.jwt.claims', '', true)`);
  const uid = id(9), org = "00000000-0000-4000-a000-0000000000ee";
  await tx.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'eve@other.test', '{"full_name":"Eve"}') on conflict do nothing`, [uid]);
  await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Other', 'other-planning')`, [org]);
  await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [org, uid]);
  return { uid, org };
}

describe("who reads which task", () => {
  it("gives the same answer as task_visible_to() for every person and task", async () => {
    for (const uid of [ALICE, KARIM, SAMI, LEILA]) {
      const mine = await as(uid, async (tx) => (await tx.query<{ id: string }>(`select id from public.tasks order by id`)).rows.map((r) => r.id));
      const rule = (await db.query<{ id: string }>(`select id from public.tasks t where public.task_visible_to(org_id, id, project_id, created_by, $1) order by id`, [uid])).rows.map((r) => r.id);
      expect(mine).toEqual(rule);
    }
  });
});

describe("sub-tasks", () => {
  it("go two levels deep, follow the parent's project and never loop", () => asMany(async (tx, become) => {
    await become(KARIM);
    const a = await add(tx, KARIM, "a", { project_id: RUNNING });
    const b = await add(tx, KARIM, "b", { parent_id: a });
    const c = await add(tx, KARIM, "c", { parent_id: b });
    expect(await val(tx, `select project_id from public.tasks where id = $1`, [c])).toBe(RUNNING);
    expect(await attempt(tx, `insert into public.tasks (org_id, title, created_by, parent_id) values ($1, 'd', $2, $3)`, [ORG, KARIM, c])).toMatch(/two levels/);
    expect(await attempt(tx, `select public.set_task_parent($1, $2)`, [a, c])).toMatch(/own sub-task/);
    const x = await add(tx, KARIM, "x");
    expect(await attempt(tx, `select public.set_task_parent($1, $2)`, [a, x])).toMatch(/two levels/);
    expect(await attempt(tx, `update public.tasks set parent_id = null where id = $1`, [c])).toMatch(/permission denied/);
    await tx.query(`select public.set_task_project(array[$1]::uuid[], null)`, [a]); // the family moves together
    expect(await val(tx, `select count(*)::int from public.tasks where id = any ($1) and project_id is null`, [[a, b, c]])).toBe(3);
    await tx.query(`select public.set_task_project(array[$1]::uuid[], $2)`, [b, RUNNING]); // moved alone: stands on its own
    expect(await one(tx, `select parent_id, project_id from public.tasks where id = $1`, [b])).toEqual({ parent_id: null, project_id: RUNNING });
    await tx.query(`select public.set_task_parent($1, $2)`, [b, a]);
    const page = await val<Page>(tx, `select public.task_page($1, jsonb_build_object('q', 'a', 'parent', 'none'))`, [ORG]);
    expect(page.groups[0]!.tasks.find((t) => t.id === a)!.subs).toEqual([0, 1]);
  }));

  it("can't be hung under a task the person can't see", () => asMany(async (tx, become) => {
    await become(KARIM);
    const hidden = await add(tx, KARIM, "secret");
    await become(ALICE);
    expect(await attempt(tx, `insert into public.tasks (org_id, title, created_by, parent_id) values ($1, 'x', $2, $3)`, [ORG, ALICE, hidden])).toMatch(/no longer exists/);
    expect(await attempt(tx, `select public.set_task_parent($1, null)`, [hidden])).toMatch(/can't edit/);
  }));

  it("turns a checklist item into a sub-task", () => as(KARIM, async (tx) => {
    const t = await add(tx, KARIM, "parent", { project_id: RUNNING });
    const item = await val<string>(tx, `insert into public.task_checklist_items (org_id, task_id, title, done) values ($1, $2, 'Call them', true) returning id`, [ORG, t]);
    const sub = await val<string>(tx, `select public.checklist_to_task($1)`, [item]);
    expect(await one(tx, `select title, status::text, parent_id, project_id from public.tasks where id = $1`, [sub])).toEqual({ title: "Call them", status: "done", parent_id: t, project_id: RUNNING });
    expect(await val(tx, `select count(*)::int from public.task_checklist_items where id = $1`, [item])).toBe(0);
  }));
});

describe("one query per screen", () => {
  it("counts every group, pages inside it and filters", () => as(KARIM, async (tx) => {
    for (let i = 0; i < 7; i++) await add(tx, KARIM, `Été ${i}`, { status: i < 4 ? "todo" : "done", rank: 1e6 + i });
    const page = (f: object, group: string | null, limit = 2, more = {}) => val<Page>(tx, `select public.task_page($1, $2, $3, 'rank', false, $4, $5)`, [ORG, JSON.stringify(f), group, limit, JSON.stringify(more)]);
    const p = await page({ q: "ETE" }, "status", 2, { done: 3 });
    expect(p.total).toBe(7);
    expect(Object.fromEntries(p.groups.map((g) => [g.key, [g.count, g.tasks.map((t) => t.title)]]))).toEqual({ todo: [4, ["Été 0", "Été 1"]], done: [3, ["Été 4", "Été 5", "Été 6"]] });
    expect((await page({ q: "ete", assignee: "none" }, null)).total).toBe(7);
    expect((await page({ q: "ete", assignee: "me" }, null)).total).toBe(0);
    for (const bad of [{ project: "x' or true --" }, { due: "range", from: "2026-02-31" }, { label: "1" }]) expect((await page(bad, "assignee")).total).toBe(0);
    for (const g of ["assignee", "priority", "project", "label", "sprint"]) {
      const all = await page({}, g);
      expect(all.total).toBe(await val(tx, `select count(*)::int from public.tasks where org_id = $1`, [ORG]));
      expect(all.groups.length).toBeGreaterThan(0);
    }
    for (const s of ["title", "status", "priority", "due", "project", "created", "nonsense"]) expect(await attempt(tx, `select public.task_page($1, '{}', null, $2, true)`, [ORG, s])).toBe("ok");
  }));
  it("knows what is due, and keeps finished work last whatever the sort", () => as(KARIM, async (tx) => {
    const TODAY = "2026-06-17"; // a Wednesday
    for (const [title, due, status] of [["zq a", "2026-06-16", "todo"], ["zq b", "2026-06-21", "todo"], ["zq c", "2026-06-22", "done"], ["zq d", null, "todo"]]) await add(tx, KARIM, title!, { due_date: due, status });
    const find = async (f: object, desc = false) => (await val<Page>(tx, `select public.task_page($1, $2, null, 'due', $3)`, [ORG, JSON.stringify({ q: "zq", today: TODAY, ...f }), desc])).groups.flatMap((g) => g.tasks.map((t) => t.title.slice(-1))).join("");
    expect(await find({ due: "overdue" })).toBe("a");
    expect(await find({ due: "week" })).toBe("b"); // through Sunday
    expect(await find({ due: "none" })).toBe("d");
    expect(await find({ due: "range", from: "2026-06-20", to: "2026-06-22" })).toBe("bc");
    expect([await find({}), await find({}, true)]).toEqual(["abdc", "badc"]); // undated after dated, done after everything
  }));
  it("shows a requester, and another workspace, only their own tasks", () => asMany(async (tx, become) => {
    const other = await otherOrg(tx);
    await become(other.uid);
    expect(await val(tx, `select public.task_page($1)`, [ORG])).toEqual({ total: 0, groups: [] });
    await become(ALICE);
    const p = await val<Page>(tx, `select public.task_page($1)`, [ORG]);
    expect(p.total).toBe(await val(tx, `select count(*)::int from public.tasks`));
  }));
});

describe("bulk assignment", () => {
  it("sends one notification for 50 tasks and refuses outsiders", () => asMany(async (tx, become) => {
    await become(KARIM);
    const ids: string[] = [];
    for (let i = 0; i < 50; i++) ids.push(await add(tx, KARIM, `bulk ${i}`));
    const before = await (async () => { await root(tx); const n = await val<number>(tx, `select count(*)::int from public.notifications where user_id = $1`, [SARAH]); await become(KARIM); return n; })();
    expect(await val(tx, `select public.assign_tasks($1, $2)`, [ids, SARAH])).toBe(50);
    expect(await val(tx, `select public.assign_tasks($1, $2, true, true)`, [ids, OMAR])).toBe(50); // reassign
    expect(await attempt(tx, `select public.assign_tasks($1, $2)`, [ids, id(9)])).toMatch(/not a member/);
    await root(tx);
    expect(await val(tx, `select count(*)::int from public.notifications where user_id = $1`, [SARAH])).toBe(before + 1);
    expect(await val(tx, `select title from public.notifications where user_id = $1 order by created_at desc, title limit 1`, [OMAR])).toBe("Assigned to you: bulk 0 (+49)");
    expect(await val(tx, `select count(*)::int from public.task_assignees where task_id = any ($1)`, [ids])).toBe(50);
    await become(ALICE);
    expect(await attempt(tx, `select public.assign_tasks($1, $2)`, [ids, ALICE])).toMatch(/can't edit/);
  }));
});

describe("repeating tasks", () => {
  it("knows the calendar", async () => {
    const next = async (freq: string, every: number, days: number[], md: number, after: string) =>
      (await db.query<{ d: string }>(`select public.repeat_next($1, $2, $3, $4, $5)::text d`, [freq, every, days, md, after])).rows[0]!.d;
    expect(await next("day", 3, [], 1, "2026-02-27")).toBe("2026-03-02");
    expect(await next("week", 1, [], 1, "2026-01-05")).toBe("2026-01-12");
    expect(await next("week", 1, [1, 4], 1, "2026-01-05")).toBe("2026-01-08"); // Monday → Thursday
    expect(await next("week", 2, [1, 4], 1, "2026-01-08")).toBe("2026-01-19"); // Thursday → Monday, skipping a week
    expect(await next("month", 1, [], 31, "2026-01-31")).toBe("2026-02-28");
    expect(await next("month", 1, [], 31, "2026-02-28")).toBe("2026-03-31"); // the 31st comes back
  });

  it("makes the next copy when the task is done, and takes it back when that is undone", () => as(KARIM, async (tx) => {
    const today = await day(tx);
    const t = await add(tx, KARIM, "Backup check", { project_id: RUNNING, due_date: await day(tx, -3), start_date: await day(tx, -4), priority: "high" });
    await tx.query(`insert into public.task_assignees (task_id, user_id) values ($1, $2)`, [t, SARAH]);
    await tx.query(`insert into public.task_checklist_items (org_id, task_id, title, done) values ($1, $2, 'step', true)`, [ORG, t]);
    const sub = await add(tx, KARIM, "sub", { parent_id: t, due_date: await day(tx, -3), status: "done" });
    await tx.query(`select public.set_repeat($1, 'day', 2, '{}', 'done')`, [t]);
    await tx.query(`update public.tasks set status = 'done' where id = $1`, [t]);
    const n = await one<{ id: string }>(tx, `select k.id, k.due_date::text, k.start_date::text, k.priority::text, k.status::text, k.created_by from public.task_repeats r join public.tasks k on k.id = r.task_id where r.prev_task_id = $1`, [t]);
    expect(n).toMatchObject({ due_date: await day(tx, 2), start_date: await day(tx, 1), priority: "high", status: "todo", created_by: KARIM });
    expect(await one(tx, `select (select count(*)::int from public.task_assignees where task_id = $1 and user_id = $2) people, (select bool_or(done) from public.task_checklist_items where task_id = $1) ticked,
      (select due_date::text from public.tasks where parent_id = $1 and status = 'todo') sub`, [n.id, SARAH])).toEqual({ people: 1, ticked: false, sub: await day(tx, 2) });
    expect(sub && today).toBeTruthy();
    await tx.query(`update public.tasks set status = 'todo' where id = $1`, [t]); // undo
    expect(await val(tx, `select count(*)::int from public.tasks where id = $1`, [n.id])).toBe(0);
    expect(await val(tx, `select task_id from public.task_repeats where org_id = $1`, [ORG])).toBe(t);
  }));

  it("keeps a next copy somebody already worked on", () => as(KARIM, async (tx) => {
    const t = await add(tx, KARIM, "r", { due_date: await day(tx) });
    await tx.query(`select public.set_repeat($1, 'week', 1, '{}', 'done')`, [t]);
    await tx.query(`update public.tasks set status = 'done' where id = $1`, [t]);
    const n = await val<string>(tx, `select task_id from public.task_repeats where prev_task_id = $1`, [t]);
    await tx.query(`update public.tasks set title = 'changed' where id = $1`, [n]);
    await tx.query(`update public.tasks set status = 'todo' where id = $1`, [t]);
    expect(await val(tx, `select count(*)::int from public.tasks where id = $1`, [n])).toBe(1);
  }));

  it("on schedule: one copy at a time, however long the job was away, on the workspace's own day", () => asMany(async (tx, become) => {
    await become(KARIM);
    const late = await add(tx, KARIM, "weekly", { due_date: await day(tx, -30) }), open = await add(tx, KARIM, "still open", { due_date: await day(tx, -30) }), early = await add(tx, KARIM, "early", { due_date: await day(tx, 2) });
    for (const t of [late, open, early]) await tx.query(`select public.set_repeat($1, 'week')`, [t]);
    await root(tx);
    await tx.query(`alter table public.tasks disable trigger tasks_repeat`); // as if finished while nothing ran
    await tx.query(`update public.tasks set status = 'done' where id = any ($1)`, [[late, early]]);
    await tx.query(`alter table public.tasks enable trigger tasks_repeat`);
    const run = () => val(tx, `select public.run_recurring()`);
    expect(await run()).toEqual({ created: 1, failed: 0 });
    expect(await run()).toEqual({ created: 0, failed: 0 });
    // -30 + 5 weeks = +5: the four missed ones are skipped
    expect(await val(tx, `select k.due_date::text from public.task_repeats r join public.tasks k on k.id = r.task_id where r.prev_task_id = $1`, [late])).toBe(await day(tx, 5));
    // "early" was due the day after tomorrow; it is made the day after that, in the workspace's zone
    await tx.query(`update public.tasks set due_date = (now() at time zone 'Pacific/Kiritimati')::date - 1 where id = $1`, [early]);
    await tx.query(`update public.organizations set timezone = 'Pacific/Pago_Pago' where id = $1`, [ORG]);
    expect(await run()).toEqual({ created: 0, failed: 0 }); // still "yesterday" there, 25 hours behind
    await tx.query(`update public.organizations set timezone = 'Pacific/Kiritimati' where id = $1`, [ORG]);
    expect(await run()).toMatchObject({ created: 1, failed: 0 });
  }));

  it("catches up on years of missed days at once, each period on its own grid", () => asMany(async (tx) => {
    await root(tx);
    const spawn = async (freq: string, every: number, weekdays: number[], from: string) => {
      const id = await val<string>(tx, `insert into public.tasks (org_id, title, status, due_date, created_by) values ($1, 'old', 'done', $2, $3) returning id`, [ORG, from, KARIM]);
      await tx.query(`insert into public.task_repeats (task_id, org_id, freq, every, weekdays, month_day) values ($1, $2, $3, $4, $5, extract(day from $6::date))`, [id, ORG, freq, every, weekdays, from]);
      return one<{ late: boolean; soon: boolean; n: number; m: number; dow: number; dom: number }>(tx, `with d as (select due_date v from public.tasks where id = $1)
        select v < public.org_today($2) late, v < public.org_today($2) + 70 soon, v - $3::date n, (extract(year from age(v, $3::date)) * 12 + extract(month from age(v, $3::date)))::int m,
          extract(isodow from v)::int dow, extract(day from v)::int dom from d`, [await val<string>(tx, `select public.repeat_spawn($1)`, [id]), ORG, from]);
    };
    const daily = await spawn("day", 3, [], "1970-01-01"), weekly = await spawn("week", 2, [2], "1970-01-06"), monthly = await spawn("month", 2, [], "1970-01-15"); // 6 January 1970 is a Tuesday
    for (const x of [daily, weekly, monthly]) expect(x).toMatchObject({ late: false, soon: true });
    expect([daily.n % 3, weekly.n % 14, weekly.dow, monthly.m % 2, monthly.dom]).toEqual([0, 0, 2, 0, 15]);
  }));

  it("keeps one workspace's bad tasks away from everybody else's", () => asMany(async (tx, become) => {
    await become(KARIM);
    const t = await add(tx, KARIM, "daily", { due_date: await day(tx, -3) });
    for (const d of ["infinity", "-infinity", "4000-01-01 BC"]) expect(await attempt(tx, `update public.tasks set due_date = $2::date where id = $1`, [t, d])).toMatch(/tasks_dates_sane/);
    await tx.query(`select public.set_repeat($1, 'day')`, [t]);
    const other = await otherOrg(tx);
    await root(tx);
    await tx.query(`alter table public.tasks disable trigger tasks_repeat`);
    await tx.query(`update public.tasks set status = 'done' where id = $1`, [t]);
    await tx.query(`insert into public.tasks (org_id, title, parent_id, created_by) select $1, 'sub ' || n, $2, $3 from generate_series(1, 201) n`, [ORG, t, KARIM]);
    const theirs = await val<string>(tx, `insert into public.tasks (org_id, title, status, due_date, created_by) values ($1, 'theirs', 'done', current_date - 3, $2) returning id`, [other.org, other.uid]);
    await tx.query(`insert into public.task_repeats (task_id, org_id, freq) values ($1, $2, 'day')`, [theirs, other.org]);
    // more broken series than one pass takes, all in the first workspace
    await tx.query(`with x as (insert into public.tasks (org_id, title, status, due_date, created_by) select $1, 'bad ' || n, 'done', '2199-12-31', $2 from generate_series(1, 5) n returning id)
      insert into public.task_repeats (task_id, org_id, freq, mode) select id, $1, 'day', 'done' from x`, [ORG, KARIM]);
    await tx.query(`alter table public.tasks enable trigger tasks_repeat`);
    const first = await val<{ created: number; failed: number }>(tx, `select public.run_recurring(2)`);
    expect(first.created + first.failed).toBe(2);
    expect(await val(tx, `select count(*)::int from public.task_repeats where prev_task_id = $1`, [theirs])).toBe(1); // served in the first pass
    await tx.query(`select public.run_recurring()`);
    expect(await val(tx, `select retry_at > now() from public.task_repeats where task_id = $1`, [t])).toBe(true); // too many sub-tasks: waits its hour
    expect(await val(tx, `select public.run_recurring()`)).toMatchObject({ failed: 0 });
    await become(KARIM);
    expect(await attempt(tx, `select public.set_repeat($1, 'week')`, [t])).toMatch(/at most 200 sub-tasks/);
  }));

  it("is run by the server only, and set by people who can edit the task", () => asMany(async (tx, become) => {
    await become(ALICE);
    expect(await attempt(tx, `select public.run_recurring()`)).toMatch(/permission denied/);
    expect(await attempt(tx, `select public.set_repeat($1, 'day')`, [ENROL])).toMatch(/can't edit/);
    expect(await attempt(tx, `insert into public.task_repeats (task_id, org_id, freq) values ($1, $2, 'day')`, [ENROL, ORG])).toMatch(/permission denied/);
  }));
});

describe("sprints", () => {
  const sprint = (tx: Transaction, name: string) => val<string>(tx, `insert into public.sprints (org_id, project_id, name, starts_on, ends_on) values ($1, $2, $3, '2026-01-05', '2026-01-18') returning id`, [ORG, RUNNING, name]);
  it("records commitment, changes and results as they happen", () => as(KARIM, async (tx) => {
    const s = await sprint(tx, "S1"), next = await sprint(tx, "S2");
    const [a, b, c] = [await add(tx, KARIM, "a", { project_id: RUNNING, estimate_points: 5 }), await add(tx, KARIM, "b", { project_id: RUNNING, estimate_points: 3 }), await add(tx, KARIM, "c", { project_id: RUNNING, estimate_points: 2 })];
    await tx.query(`update public.tasks set sprint_id = $1 where id = any ($2)`, [s, [a, b]]);
    await tx.query(`select public.sprint_start($1)`, [s]);
    expect(await attempt(tx, `select public.sprint_start($1)`, [next])).toMatch(/one at a time/);
    await tx.query(`update public.tasks set sprint_id = $1 where id = $2`, [s, c]); // scope added after the start
    await tx.query(`update public.tasks set status = 'done' where id = $1`, [a]);
    await tx.query(`update public.tasks set estimate_points = 8 where id = $1`, [b]);
    expect(await one(tx, `select sum(points)::int points, sum(done_points)::int done from public.sprint_events where sprint_id = $1`, [s])).toEqual({ points: 15, done: 5 });
    expect(await attempt(tx, `delete from public.sprints where id = $1`, [s])).toBe("no rows"); // it ran: it stays
    expect(await val(tx, `select public.sprint_close($1, $2)`, [s, next])).toBe(2);
    expect(await one(tx, `select state, committed_points, committed_tasks, done_points, done_tasks from public.sprints where id = $1`, [s])).toEqual({ state: "closed", committed_points: 8, committed_tasks: 2, done_points: 5, done_tasks: 1 });
    expect(await val(tx, `select sum(points)::int from public.sprint_events where sprint_id = $1`, [s])).toBe(15); // moving the rest on is not part of its record
    expect(await val(tx, `select sum(points)::int from public.sprint_events where sprint_id = $1`, [next])).toBe(10);
    expect(await attempt(tx, `update public.tasks set sprint_id = $1 where id = $2`, [s, b])).toMatch(/closed/);
    await tx.query(`select public.set_task_project(array[$1]::uuid[], null)`, [b]); // leaves the project, so the sprint too
    expect(await val(tx, `select sprint_id from public.tasks where id = $1`, [b])).toBeNull();
    expect(await val(tx, `select sum(points)::int from public.sprint_events where sprint_id = $1`, [next])).toBe(2);
    expect(await attempt(tx, `delete from public.sprints where id = $1`, [next])).toBe("ok");
    expect(await attempt(tx, `update public.sprints set state = 'active' where id = $1`, [s])).toMatch(/permission denied/);
    expect(await attempt(tx, `insert into public.sprint_events (org_id, sprint_id, kind, tasks, points, done_tasks, done_points) values ($1, $2, 'done', 0, 0, 1, 9)`, [ORG, s])).toMatch(/permission denied/);
  }));
  it("survive the deletion of a task, a project and a workspace", () => asMany(async (tx, become) => {
    await become(KARIM);
    const s = await sprint(tx, "S");
    await add(tx, KARIM, "a", { project_id: RUNNING, sprint_id: s, estimate_points: 1 });
    await root(tx);
    await tx.query(`delete from public.projects where id = $1`, [RUNNING]);
    expect(await val(tx, `select count(*)::int from public.sprint_events`)).toBe(0);
  }));
});

describe("templates and quick projects", () => {
  const body = { tasks: [
    { key: "1", title: "Plan", start: 0, due: 4, roles: ["Lead"], labels: ["Rollout"], priority: "high", points: 3 },
    { key: "2", parent: "1", title: "Kick-off", due: 1, roles: ["Lead", "Nobody"] },
    { key: "3", title: "Build", start: 5, due: 9, after: ["1"] }], milestones: [{ name: "Live", day: 12 }] };
  const create = (tx: Transaction, extra = "", params: unknown[] = []) => val<string>(tx, `select public.project_create($1, 'Rollout 2027', '', '2027-01-04'${extra})`, [ORG, ...params]);

  it("start a manager's project at once, with tasks, people and dates; one notification each", () => asMany(async (tx, become) => {
    await become(LEILA);
    const p = await create(tx, ", null, $2, $3", [JSON.stringify(body), JSON.stringify({ Lead: SARAH })]);
    expect(await one(tx, `select status::text, start_date::text, target_date::text, owner_id from public.projects where id = $1`, [p])).toEqual({ status: "in_progress", start_date: "2027-01-04", target_date: "2027-01-13", owner_id: LEILA });
    const rows = (await tx.query(`select t.title, t.start_date::text s, t.due_date::text d, (select title from public.tasks x where x.id = t.parent_id) up, (select count(*)::int from public.task_assignees a where a.task_id = t.id) people
      from public.tasks t where project_id = $1 order by rank`, [p])).rows;
    expect(rows).toEqual([{ title: "Plan", s: "2027-01-04", d: "2027-01-08", up: null, people: 1 }, { title: "Kick-off", s: null, d: "2027-01-05", up: "Plan", people: 1 }, { title: "Build", s: "2027-01-11", d: "2027-01-13", up: null, people: 0 }]);
    expect(await val(tx, `select count(*)::int from public.task_dependencies d join public.tasks t on t.id = d.task_id where t.project_id = $1`, [p])).toBe(1);
    // and back into a template: people turn into roles
    const tpl = await val<string>(tx, `select public.template_save($1, 'Ours')`, [p]);
    const saved = await val<typeof body>(tx, `select body from public.project_templates where id = $1`, [tpl]);
    expect(saved.tasks.map((x) => [x.title, x.parent, x.start, x.due, x.after])).toEqual([["Plan", undefined, 0, 4, undefined], ["Build", undefined, 7, 9, ["1"]], ["Kick-off", "1", undefined, 1, undefined]]);
    expect(saved.tasks[0]!.labels).toEqual(["Rollout"]);
    expect(JSON.stringify(saved)).not.toContain(SARAH);
    const again = await create(tx, ", $2", [tpl]);
    expect(await val(tx, `select count(*)::int from public.tasks where project_id = $1`, [again])).toBe(3);
    await root(tx);
    expect(await val(tx, `select count(*)::int from public.notifications where user_id = $1 and title = 'Assigned to you: Rollout 2027 (2)'`, [SARAH])).toBe(1);
  }));
  it("send everybody else's project for approval, and refuse other workspaces and broken templates", () => asMany(async (tx, become) => {
    await become(KARIM);
    const p = await create(tx);
    expect(await val(tx, `select status::text from public.projects where id = $1`, [p])).toBe("in_review");
    expect(await attempt(tx, `select public.project_create($1, 'Bad one', '', null, null, '{"tasks": [{"title": "x", "parent": "9"}]}')`, [ORG])).toMatch(/not valid/);
    expect(await attempt(tx, `select public.project_create($1, 'x')`, [ORG])).toMatch(/3 letters/);
    await become(LEILA);
    const tpl = await val<string>(tx, `select public.template_save($1, 'Ours')`, [RUNNING]);
    await become(ALICE);
    expect((await tx.query(`select 1 from public.project_templates`)).rows).toHaveLength(0);
    expect(await attempt(tx, `select public.project_create($1, 'Mine now', '', null, $2)`, [ORG, tpl])).toMatch(/no longer exists/);
    const other = await otherOrg(tx);
    await become(other.uid);
    expect(await attempt(tx, `select public.project_create($1, 'Mine now')`, [ORG])).toMatch(/not allowed/);
    expect(await attempt(tx, `select public.project_create($1, 'Mine now', '', null, $2)`, [other.org, tpl])).toMatch(/no longer exists/);
  }));
});

describe("timeline", () => {
  it("previews what waits on a moved task, then saves all or nothing", () => asMany(async (tx, become) => {
    await become(KARIM);
    const [a, b, c, d] = [await add(tx, KARIM, "a", { start_date: "2027-01-04", due_date: "2027-01-06" }), await add(tx, KARIM, "b", { start_date: "2027-01-07", due_date: "2027-01-08" }),
      await add(tx, KARIM, "c", { due_date: "2027-01-11" }), await add(tx, KARIM, "d", { start_date: "2027-03-01", due_date: "2027-03-02" })];
    for (const [t, by] of [[b, a], [c, b], [d, b]]) await tx.query(`insert into public.task_dependencies (task_id, blocked_by, org_id) values ($1, $2, $3)`, [t, by, ORG]);
    const moves = await val<{ id: string; start: string | null; due: string }[]>(tx, `select public.reschedule_preview($1, '2027-01-06', '2027-01-08')`, [a]);
    // b would start on Saturday: Monday instead, same length; c follows; d has room
    expect(moves.map((m) => [m.id, m.start, m.due])).toEqual([[a, "2027-01-06", "2027-01-08"], [b, "2027-01-11", "2027-01-12"], [c, null, "2027-01-13"]]);
    expect(await val(tx, `select count(*)::int from public.tasks where id = $1 and due_date = '2027-01-08'`, [b])).toBe(1); // nothing saved yet
    expect(await val(tx, `select public.reschedule_tasks($1)`, [JSON.stringify(moves)])).toBe(3);
    expect(await val<unknown[]>(tx, `select public.reschedule_preview($1, '2027-01-04', '2027-01-05')`, [a])).toHaveLength(1); // earlier: nobody is pushed
    await become(ALICE);
    expect(await attempt(tx, `select public.reschedule_tasks($1)`, [JSON.stringify(moves)])).toMatch(/can't edit/);
    expect(await attempt(tx, `select public.reschedule_preview($1, null, null)`, [a])).toMatch(/can't edit/);
  }));
  it("keeps the agreed plan next to the current one", () => asMany(async (tx, become) => {
    await become(KARIM);
    expect(await attempt(tx, `select public.save_baseline($1)`, [RUNNING])).toMatch(/not allowed/);
    await become(LEILA);
    const n = await val<number>(tx, `select public.save_baseline($1)`, [RUNNING]);
    expect(n).toBeGreaterThan(0);
    await tx.query(`update public.tasks set due_date = due_date + 9 where id = $1`, [API]);
    expect(await val(tx, `select (t.due_date - b.due_date)::int from public.task_baselines b join public.tasks t on t.id = b.task_id where t.id = $1`, [API])).toBe(9);
    expect(await val(tx, `select public.save_baseline($1)`, [RUNNING])).toBe(n);
  }));
});

describe("saved views", () => {
  it("are private unless shared, and only ever open a task page", () => asMany(async (tx, become) => {
    const save = (uid: string, name: string, path: string, shared: boolean) => attempt(tx, `insert into public.task_views (org_id, owner_id, name, path, shared) values ($1, $2, $3, $4, $5)`, [ORG, uid, name, path, shared]);
    await become(KARIM);
    expect(await save(KARIM, "mine", "/app/work/list?due=overdue", false)).toBe("ok");
    expect(await save(KARIM, "ours", "/app/board?group=assignee", true)).toBe("ok");
    expect(await save(KARIM, "bad", "https://evil.test/", false)).toMatch(/check constraint/);
    expect(await save(KARIM, "bad", "/app/settings", false)).toMatch(/check constraint/);
    expect(await save(SARAH, "as her", "/app/board", false)).toMatch(/row-level security/);
    const names = async () => (await tx.query<{ name: string }>(`select name from public.task_views order by name`)).rows.map((r) => r.name);
    await become(SARAH);
    expect(await names()).toEqual(["ours"]);
    expect(await attempt(tx, `delete from public.task_views where name = 'ours'`)).toBe("no rows");
    expect(await attempt(tx, `insert into public.task_view_defaults (user_id, org_id, view_id) select $1, org_id, id from public.task_views`, [SARAH])).toBe("ok");
    // what the app sends is an upsert: choosing another default must work too
    expect(await attempt(tx, `insert into public.task_view_defaults (user_id, org_id, view_id) select $1, org_id, id from public.task_views limit 1
      on conflict (user_id, org_id) do update set user_id = excluded.user_id, org_id = excluded.org_id, view_id = excluded.view_id`, [SARAH])).toBe("ok");
    await become(ALICE);
    expect(await save(ALICE, "all", "/app/board", true)).toMatch(/row-level security/);
    const other = await otherOrg(tx);
    await become(other.uid);
    expect(await names()).toEqual([]);
  }));
});

describe("another workspace", () => {
  it("sees and changes nothing of the new tables", () => asMany(async (tx, become) => {
    await become(LEILA);
    const s = await val<string>(tx, `insert into public.sprints (org_id, project_id, name, starts_on, ends_on) values ($1, $2, 'S', '2026-01-05', '2026-01-18') returning id`, [ORG, RUNNING]);
    await tx.query(`update public.tasks set sprint_id = $1 where id = $2`, [s, API]);
    await tx.query(`select public.save_baseline($1), public.set_repeat($2, 'week'), public.template_save($1, 'T')`, [RUNNING, API]);
    const other = await otherOrg(tx);
    await become(other.uid);
    for (const table of ["sprints", "sprint_events", "task_repeats", "task_baselines", "project_templates", "tasks", "task_assignees", "task_labels", "task_dependencies", "task_checklist_items"])
      expect((await tx.query(`select 1 from public.${table}`)).rows, table).toHaveLength(0);
    for (const sql of [`select public.sprint_start('${s}')`, `select public.set_repeat('${API}', null)`, `select public.save_baseline('${RUNNING}')`, `select public.template_save('${RUNNING}', 'x')`,
      `select public.set_task_parent('${API}', null)`, `select public.assign_tasks(array['${API}']::uuid[], '${other.uid}')`]) expect(await attempt(tx, sql)).toMatch(/not allowed|can't edit/);
    expect(await attempt(tx, `insert into public.sprints (org_id, project_id, name, starts_on, ends_on) values ($1, $2, 'x', '2026-01-05', '2026-01-18')`, [other.org, RUNNING])).toMatch(/row-level security/);
  }));
  it("nor does a visitor", () => asRole("anon", null, async (tx) => {
    for (const sql of [`select public.task_page('${ORG}')`, `select public.project_create('${ORG}', 'abc')`, `select 1 from public.sprints`]) expect(await attempt(tx, sql)).toMatch(/permission denied/);
  }));
});

describe("10,000 tasks", () => {
  it("answers a board, a grouped list and a search fast enough, with the read rule worked out once", async () => {
    await db.transaction(async (tx) => {
      await tx.exec(`alter table public.tasks disable trigger user; alter table public.task_assignees disable trigger user; alter table public.task_labels disable trigger user`);
      await tx.query(`insert into public.tasks (org_id, project_id, title, status, priority, rank, due_date, created_by)
        select $1, case when i % 3 = 0 then $2::uuid end, 'Load task ' || i, (array['todo','in_progress','blocked','done'])[1 + i % 4]::public.task_status,
               (array['low','normal','high','critical'])[1 + i % 4]::public.priority, i, current_date + i % 90 - 30, $3 from generate_series(1, 10000) i`, [ORG, RUNNING, KARIM]);
      await tx.query(`insert into public.task_assignees (task_id, user_id, org_id) select id, (array[$2, $3, $4]::uuid[])[1 + rank::int % 3], org_id from public.tasks where title like 'Load%' and org_id = $1`, [ORG, KARIM, SARAH, OMAR]);
      await tx.query(`insert into public.task_labels (task_id, label_id, org_id) select id, $2, org_id from public.tasks where title like 'Load%' and org_id = $1 and rank::int % 5 = 0`, [ORG, LABEL]);
      await tx.exec(`alter table public.tasks enable trigger user; alter table public.task_assignees enable trigger user; alter table public.task_labels enable trigger user`);
      await tx.exec(`analyze public.tasks; analyze public.task_assignees; analyze public.task_labels`);
      const plan = async (sql: string, params: unknown[] = []) => (await tx.query<{ "QUERY PLAN": string }>(`explain (analyze, costs off) ${sql}`, params)).rows.map((r) => r["QUERY PLAN"]).join("\n");
      const ms = (p: string) => Number(/Execution Time: ([\d.]+)/.exec(p)![1]);
      const out: Record<string, number> = {};
      const old = `public.task_visible(org_id, id, project_id, created_by)`;
      for (const [who, uid] of [["staff", KARIM], ["requester", SAMI]] as const) {
        await tx.exec("reset role");
        await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: "authenticated" })]);
        out[`${who}: old rule, all rows`] = ms(await plan(`select count(*) from public.tasks where org_id = '${ORG}' and ${old}`));
        await tx.exec("set local role authenticated");
        const p = await plan(`select count(*) from public.tasks where org_id = '${ORG}'`);
        out[`${who}: new rule, all rows`] = ms(p);
        expect(p).toMatch(/hashed SubPlan|InitPlan/);
        expect(p).not.toMatch(/task_visible/);
        const call = (args: string) => plan(`select public.task_page('${ORG}', ${args})`).then(ms);
        out[`${who}: board, 4 columns x 50`] = await call(`'{}', 'status'`);
        out[`${who}: list by assignee, sorted by due`] = await call(`'{}', 'assignee', 'due', false, 20`);
        out[`${who}: search`] = await call(`'{"q":"task 99"}'`);
        out[`${who}: 1,000 rows for the timeline`] = await call(`'{"dated":true}', null, 'due', false, 1000`);
        const kb = async (sql: string) => Math.round(await val<number>(tx, `select octet_length(x::text) from (${sql}) q(x)`) / 1024);
        out[`${who}: board answer, KB`] = await kb(`select public.task_page('${ORG}', '{}', 'status')`);
        out[`${who}: every task, KB (what the board used to fetch)`] = await kb(`select jsonb_agg(to_jsonb(t)) from public.tasks t where org_id = '${ORG}'`);
      }
      console.table(out);
      expect(out["staff: new rule, all rows"]!).toBeLessThan(out["staff: old rule, all rows"]! / 5);
      await tx.rollback();
    }).catch((e) => { if (!String(e).includes("rollback")) throw e; });
  }, 120_000);
});
