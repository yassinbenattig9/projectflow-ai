/** Reports: each aggregation on a small controlled dataset, who sees what, lead-only reports, saved views and pins. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, OMAR, ORG, SARAH, asMany, bootDb, fails, one } from "./test/db";

beforeAll(bootDb, 120_000);

// A separate org in Europe/Paris (UTC+1 in early March) so the numbers depend on nothing in the demo data.
const LAB = "00000000-0000-4000-a000-0000000000f8";
const TEAM = "81000000-0000-4000-a000-000000000001";
const PROJ = "81000000-0000-4000-a000-000000000002";
const CAT = "81000000-0000-4000-a000-000000000003";
const T = (n: number) => `81000000-0000-4000-a000-0000000001${String(n).padStart(2, "0")}`;
const TASK = (n: number) => `81000000-0000-4000-a000-0000000002${String(n).padStart(2, "0")}`;
const FROM = "2026-03-02", TO = "2026-03-08"; // Monday → Sunday; the previous period is 23 Feb → 1 Mar

type Become = (uid: string) => Promise<void>;

/** Insert the dataset as the superuser with triggers off, so every timestamp is exactly as written. */
async function lab(tx: Transaction) {
  await tx.exec("set session_replication_role = replica");
  await tx.query(`insert into public.organizations (id, name, slug, timezone) values ($1, 'Lab', 'lab-reports', 'Europe/Paris')`, [LAB]);
  await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'manager'), ($1, $3, 'agent'), ($1, $4, 'agent'), ($1, $5, 'requester')`,
    [LAB, LEILA, KARIM, SARAH, ALICE]);
  await tx.query(`insert into public.sla_policies (org_id, priority, first_response_minutes, resolution_minutes) values ($1, 'normal', 60, 480), ($1, 'high', 30, 240)`, [LAB]);
  await tx.query(`insert into public.teams (id, org_id, name) values ($1, $2, 'Apps')`, [TEAM, LAB]);
  await tx.query(`insert into public.team_members (org_id, team_id, user_id) values ($1, $2, $3)`, [LAB, TEAM, KARIM]);
  // number, priority, status, assignee, created, first response, resolved, response due, resolution due, rating, reopens
  const rows: [number, string, string, string, string, string | null, string | null, string, string, number | null, number][] = [
    [1, "normal", "closed", KARIM, "2026-03-02 09:00+01", "2026-03-02 09:30+01", "2026-03-02 10:00+01", "2026-03-02 10:00+01", "2026-03-02 17:00+01", 5, 0],
    [2, "normal", "closed", KARIM, "2026-03-03 10:00+01", "2026-03-03 11:30+01", "2026-03-03 20:00+01", "2026-03-03 11:00+01", "2026-03-03 18:00+01", 3, 1],
    [3, "high", "resolved", SARAH, "2026-03-04 14:00+01", "2026-03-04 14:10+01", "2026-03-04 16:00+01", "2026-03-04 14:30+01", "2026-03-04 18:00+01", 4, 0],
    [4, "normal", "in_progress", SARAH, "2026-03-05 08:00+01", null, null, "2026-03-05 09:00+01", "2026-03-05 16:00+01", null, 0],
    [5, "normal", "closed", KARIM, "2026-02-24 09:00+01", "2026-02-24 09:20+01", "2026-02-24 13:00+01", "2026-02-24 10:00+01", "2026-02-24 17:00+01", 4, 0],
    [6, "normal", "in_progress", KARIM, "2026-02-20 09:00+01", "2026-02-20 09:10+01", null, "2026-02-20 10:00+01", "2026-02-20 17:00+01", null, 0],
  ];
  for (const [n, prio, status, who, created, fr, res, frDue, resDue, rating, reopens] of rows) {
    await tx.query(`insert into public.tickets (id, org_id, number, title, priority, status, requester_id, assignee_id, created_at, first_response_at,
        resolved_at, closed_at, first_response_due, resolution_due, rating, reopen_count)
      values ($1, $2, $3::int, 'Lab ticket ' || $3::int, $4::public.priority, $5::public.ticket_status, $6, $7, $8, $9, $10, case when $5::text = 'closed' then $10::timestamptz end, $11, $12, $13, $14)`,
      [T(n), LAB, n, prio, status, ALICE, who, created, fr, res, frDue, resDue, rating, reopens]);
  }
  // a project with three tasks; two went in_progress → done (2 days and half a day)
  await tx.query(`insert into public.projects (id, org_id, title, status, owner_id) values ($1, $2, 'Lab project', 'in_progress', $3)`, [PROJ, LAB, LEILA]);
  for (const [n, est, created] of [[1, 10, "2026-03-02 10:00+01"], [2, 6, "2026-03-03 08:00+01"], [3, 4, "2026-03-04 08:00+01"]] as const) {
    await tx.query(`insert into public.tasks (id, org_id, project_id, title, status, estimate_hours, created_at) values ($1, $2, $3, 'Task ' || $4::int, $5::public.task_status, $6, $7)`,
      [TASK(n), LAB, PROJ, n, n === 3 ? "todo" : "done", est, created]);
  }
  for (const [task, to, at] of [[1, "in_progress", "2026-03-02 12:00+01"], [1, "done", "2026-03-04 12:00+01"], [2, "in_progress", "2026-03-03 09:00+01"], [2, "done", "2026-03-03 21:00+01"]] as const) {
    await tx.query(`insert into public.task_events (org_id, task_id, kind, data, created_at) values ($1, $2, 'updated', jsonb_build_object('field', 'status', 'from', 'x', 'to', $3::text), $4)`,
      [LAB, TASK(task), to, at]);
  }
  await tx.query(`insert into public.milestones (org_id, project_id, name, due_date, done, done_at) values
    ($1, $2, 'Late one', '2026-03-03', true, '2026-03-05 10:00+01'), ($1, $2, 'On time', '2026-03-06', true, '2026-03-06 09:00+01')`, [LAB, PROJ]);
  // time: Karim 2 h on a project task + 1 h meetings, Sarah 1 h 30 on a ticket
  await tx.query(`insert into public.time_categories (id, org_id, name, billable) values ($1, $2, 'Meetings', false)`, [CAT, LAB]);
  await tx.query(`insert into public.time_entries (org_id, user_id, task_id, ticket_id, category_id, work_date, started_at, ended_at, minutes, billable) values
    ($1, $2, $4, null, null, '2026-03-03', '2026-03-03 09:00+01', '2026-03-03 11:00+01', 120, true),
    ($1, $2, null, null, $5, '2026-03-03', '2026-03-03 14:00+01', '2026-03-03 15:00+01', 60, false),
    ($1, $3, null, $6, null, '2026-03-04', '2026-03-04 14:00+01', '2026-03-04 15:30+01', 90, true)`,
    [LAB, KARIM, SARAH, TASK(1), CAT, T(3)]);
  await tx.exec("set session_replication_role = origin");
}

const desk = (tx: Transaction, extra = "") =>
  one<{ r: Record<string, any> | null }>(tx, `select public.report_desk($1, $2, $3${extra}) r`, [LAB, FROM, TO]).then((x) => x.r);

/** Run with the lab dataset loaded, then as `who`. */
const inLab = <R>(who: string, fn: (tx: Transaction, become: Become) => Promise<R>) =>
  asMany(async (tx, become) => { await lab(tx); await become(who); return fn(tx, become); });

describe("service desk report", () => {
  it("computes volume, response and resolution times, SLA, reopen rate and CSAT", async () => {
    const r = await inLab(LEILA, (tx) => desk(tx));
    expect(r!.timezone).toBe("Europe/Paris");
    expect(r!.current).toMatchObject({
      created: 4, resolved: 3, backlog: 2,
      frt_median: 30, frt_p90: 78, frt_sla_pct: 66.7,
      res_median: 120, res_p90: 504, sla_pct: 66.7, sla_total: 3,
      reopened: 1, reopen_rate: 25, csat_n: 3, breaches: 2,
    });
    expect(Number(r!.current.csat_avg)).toBe(4);
    expect(r!.previous).toMatchObject({ created: 1, resolved: 1, res_median: 240, backlog: 1, breaches: 0 });
  });

  it("buckets by day in the org's zone with a running backlog", async () => {
    const r = await inLab(LEILA, (tx) => desk(tx));
    expect(r!.unit).toBe("day");
    expect(r!.series).toHaveLength(7);
    expect(r!.series.map((s: any) => [s.d, s.created, s.resolved, s.backlog])).toEqual([
      ["2026-03-02", 1, 1, 1], ["2026-03-03", 1, 1, 1], ["2026-03-04", 1, 1, 1], ["2026-03-05", 1, 0, 2],
      ["2026-03-06", 0, 0, 2], ["2026-03-07", 0, 0, 2], ["2026-03-08", 0, 0, 2],
    ]);
    expect(r!.csat_dist.map((x: any) => Number(x.n))).toEqual([0, 0, 1, 1, 1]);
  });

  it("breaks down by priority and team, lists breaches and applies filters", async () => {
    const r = await inLab(LEILA, async (tx) => ({
      all: await desk(tx),
      team: await desk(tx, `, null, null, null, '${TEAM}'`),
      high: await desk(tx, `, null, null, 'high'`),
    }));
    const row = (dim: string, key: string | null) => r.all!.breakdown.find((b: any) => b.dim === dim && b.key === key);
    expect(row("priority", "normal")).toMatchObject({ created: 3, resolved: 2, res_median: 330, sla_pct: 50 });
    expect(row("priority", "high")).toMatchObject({ created: 1, resolved: 1, sla_pct: 100 });
    expect(row("team", TEAM)).toMatchObject({ name: "Apps", created: 2, resolved: 2 });
    expect(row("team", null)).toMatchObject({ created: 2 });
    expect(r.all!.breaches.map((b: any) => b.number)).toEqual([4, 2]); // most overdue first: #4 is still open
    expect(r.all!.breaches.find((b: any) => b.number === 2).overdue_min).toBe(120);
    expect(r.all!.targets).toEqual([{ priority: "normal", frt: 60, res: 480 }, { priority: "high", frt: 30, res: 240 }]);
    expect(r.team!.current).toMatchObject({ created: 2, resolved: 2, res_median: 330 });
    expect(r.high!.current).toMatchObject({ created: 1, resolved: 1, breaches: 0 });
  });

  it("gives requesters nothing and other organizations nothing", async () => {
    const r = await inLab(ALICE, async (tx, become) => {
      const requester = await desk(tx);
      const heat = (await one<{ r: unknown }>(tx, `select public.report_heatmap($1, $2, $3) r`, [LAB, FROM, TO])).r;
      const time = (await one<{ r: unknown }>(tx, `select public.report_time($1, $2, $3) r`, [LAB, FROM, TO])).r;
      const projects = (await one<{ r: unknown }>(tx, `select public.report_projects($1, $2, $3) r`, [LAB, FROM, TO])).r;
      await become(OMAR); // staff in the demo org, not a member of the lab
      const outsider = await desk(tx);
      await become(LEILA); // the demo org's numbers never include the lab's tickets
      const demo = await one<{ r: any }>(tx, `select public.report_desk($1, $2, $3) r`, [ORG, FROM, TO]);
      return { requester, heat, time, projects, outsider, demoCreated: demo.r.current.created };
    });
    expect(r).toMatchObject({ requester: null, heat: null, time: null, projects: null, outsider: null, demoCreated: 0 });
  });

  it("rejects an invalid date range", async () => {
    await inLab(LEILA, async (tx) => {
      await fails(tx.query(`select public.report_desk($1, $2, $3)`, [LAB, TO, FROM]), /invalid date range/);
    });
  });
});

describe("agent leaderboard", () => {
  it("ranks agents for leads only", async () => {
    const r = await inLab(LEILA, (tx) => one<{ r: any[] }>(tx, `select public.report_agents($1, $2, $3) r`, [LAB, FROM, TO]).then((x) => x.r));
    expect(r.map((x) => [x.user_id, x.resolved, Number(x.res_median), Number(x.sla_pct), Number(x.csat)])).toEqual([
      [KARIM, 2, 330, 50, 4], [SARAH, 1, 120, 100, 4],
    ]);
    await inLab(KARIM, (tx) => fails(tx.query(`select public.report_agents($1, $2, $3)`, [LAB, FROM, TO]), /not allowed/));
  });
});

describe("heatmap", () => {
  it("counts arrivals by weekday and hour in the org's time zone", async () => {
    const r = await inLab(KARIM, (tx) => one<{ r: any }>(tx, `select public.report_heatmap($1, $2, $3) r`, [LAB, FROM, TO]).then((x) => x.r));
    expect(r.total).toBe(4);
    expect([Number(r.work_start), Number(r.work_end)]).toEqual([9, 18]); // the org's working day, for the default view
    expect(r.cells).toEqual([{ dow: 1, hour: 9, n: 1 }, { dow: 2, hour: 10, n: 1 }, { dow: 3, hour: 14, n: 1 }, { dow: 4, hour: 8, n: 1 }]);
  });
});

describe("projects report", () => {
  it("computes throughput, cycle time, planned vs logged hours and milestone slip", async () => {
    const r = await inLab(KARIM, (tx) => one<{ r: any }>(tx, `select public.report_projects($1, $2, $3) r`, [LAB, FROM, TO]).then((x) => x.r));
    expect(r.current).toMatchObject({ created: 3, done: 2, cycle_n: 2 });
    expect(Number(r.current.cycle_median)).toBe(1.3); // (0.5 + 2) / 2 = 1.25 days
    expect(Number(r.current.cycle_p90)).toBe(1.9);
    expect(r.throughput).toEqual([{ d: "2026-03-02", created: 3, done: 2, cycle_median: 1.3 }]);
    expect(r.projects).toEqual([expect.objectContaining({ id: PROJ, planned_hours: 20, logged_hours: 2, total_tasks: 3, done_tasks: 2 })]);
    expect(r.status).toEqual([{ status: "in_progress", n: 1 }]);
    expect(r.milestones.map((m: any) => [m.name, m.slip_days])).toEqual([["Late one", 2], ["On time", 0]]);
    expect(r.slowest[0]).toMatchObject({ task_id: TASK(1), days: 2 });
  });
});

describe("time report", () => {
  it("shows leads the team's time and everyone else their own", async () => {
    const run = (who: string) => inLab(who, (tx) => one<{ r: any }>(tx, `select public.report_time($1, $2, $3) r`, [LAB, FROM, TO]).then((x) => x.r));
    const lead = await run(LEILA);
    expect(lead.current).toEqual({ minutes: 270, billable: 210 });
    expect(lead.by_project).toEqual([{ key: PROJ, name: "Lab project", minutes: 120, billable: 120 }]);
    expect(lead.by_person).toEqual([{ key: KARIM, minutes: 180, billable: 120 }, { key: SARAH, minutes: 90, billable: 90 }]);
    expect(lead.by_kind.map((k: any) => [k.kind, k.minutes])).toEqual([["project", 120], ["ticket", 90], ["category", 60]]);
    expect(lead.weekly).toEqual([{ d: "2026-03-02", minutes: 270, billable: 210 }]);
    const agent = await run(KARIM);
    expect(agent.current).toEqual({ minutes: 180, billable: 120 });
    expect(agent.by_person).toEqual([{ key: KARIM, minutes: 180, billable: 120 }]);
  });
});

describe("saved views and pins", () => {
  it("keeps a view private until shared, and unsharing removes it from others' overview", async () => {
    const r = await asMany(async (tx, become) => {
      const attempt = async (sql: string, params: unknown[] = []) => {
        await tx.exec("savepoint s");
        try { await tx.query(sql, params); await tx.exec("release savepoint s"); return "ok"; } catch (e) { await tx.exec("rollback to savepoint s"); return String(e); }
      };
      const count = async (sql: string, params: unknown[] = []) => (await tx.query(sql, params)).rows.length;
      await become(KARIM);
      const v = await one<{ id: string; owner_id: string }>(tx,
        `insert into public.report_views (org_id, name, report, filters) values ($1, ' VPN tickets ', 'desk', '{"preset":"30d"}') returning id, owner_id`, [ORG]);
      const name = (await one<{ name: string }>(tx, `select name from public.report_views where id = $1`, [v.id])).name;
      await become(SARAH);
      const hidden = await count(`select 1 from public.report_views where id = $1`, [v.id]);
      const pinHidden = await attempt(`insert into public.report_pins (org_id, view_id) values ($1, $2)`, [ORG, v.id]);
      await become(KARIM);
      await tx.query(`update public.report_views set shared = true where id = $1`, [v.id]);
      const hijack = await attempt(`update public.report_views set owner_id = $2 where id = $1`, [v.id, SARAH]);
      await become(SARAH);
      const seen = await count(`select 1 from public.report_views where id = $1`, [v.id]);
      const edited = await count(`update public.report_views set name = 'Mine now' where id = $1 returning 1`, [v.id]);
      const removed = await count(`delete from public.report_views where id = $1 returning 1`, [v.id]);
      await tx.query(`insert into public.report_pins (org_id, view_id) values ($1, $2)`, [ORG, v.id]);
      await become(KARIM);
      await tx.query(`update public.report_views set shared = false where id = $1`, [v.id]);
      await become(SARAH);
      const pinsAfter = await count(`select 1 from public.report_pins where view_id = $1`, [v.id]);
      await become(ALICE);
      const requester = await attempt(`insert into public.report_views (org_id, name, report) values ($1, 'x', 'desk')`, [ORG]);
      const requesterSees = await count(`select 1 from public.report_views`);
      await tx.exec("reset role"); // a lab view shared with the lab is not for demo staff to see
      await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Lab', 'lab-views')`, [LAB]);
      await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'manager')`, [LAB, LEILA]);
      await tx.query(`insert into public.report_views (org_id, owner_id, name, report, shared) values ($1, $2, 'Lab view', 'desk', true)`, [LAB, LEILA]);
      await become(OMAR);
      const otherOrg = await count(`select 1 from public.report_views where org_id = $1`, [LAB]);
      return { owner: v.owner_id, name, hidden, pinHidden, hijack, seen, edited, removed, pinsAfter, requester, requesterSees, otherOrg };
    });
    expect(r).toMatchObject({ owner: KARIM, name: "VPN tickets", hidden: 0, seen: 1, edited: 0, removed: 0, pinsAfter: 0, requesterSees: 0, otherOrg: 0 });
    expect(r.pinHidden).toMatch(/row-level security/);
    expect(r.hijack).toMatch(/permission denied/);
    expect(r.requester).toMatch(/row-level security/);
  });

  it("lets a person pin at most four views", async () => {
    const r = await asMany(async (tx, become) => {
      await become(LEILA); // the demo seed already pins three for Leila
      const before = (await tx.query(`select 1 from public.report_pins`)).rows.length;
      const ids: string[] = [];
      for (let i = 0; i < 2; i++) {
        ids.push((await one<{ id: string }>(tx, `insert into public.report_views (org_id, name, report) values ($1, 'View ' || $2::text, 'time') returning id`, [ORG, i])).id);
      }
      await tx.query(`insert into public.report_pins (org_id, view_id) values ($1, $2)`, [ORG, ids[0]]);
      await tx.exec("savepoint s");
      const fifth = await tx.query(`insert into public.report_pins (org_id, view_id) values ($1, $2)`, [ORG, ids[1]]).then(() => "ok", (e) => String(e));
      await tx.exec("rollback to savepoint s");
      return { before, fifth };
    });
    expect(r.before).toBe(3);
    expect(r.fifth).toMatch(/up to 4 reports/);
  });
});
