/** Time tracking, timesheets, leave and capacity. Harness: src/test/db.ts. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, OMAR, ORG, SARAH, as, asMany, bootDb, db, fails, one } from "./test/db";

beforeAll(bootDb, 120_000);

/** Expect a statement to fail without aborting the surrounding transaction. */
async function refuses(tx: Transaction, sql: string, params: unknown[] | RegExp, re?: RegExp) {
  await tx.exec("savepoint s");
  await fails(tx.query(sql, Array.isArray(params) ? params : []), re ?? (params as RegExp));
  await tx.exec("rollback to savepoint s");
}

const OTHER_ORG = "00000000-0000-4000-a000-0000000000f1";
const monday = (d = new Date()) => { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
const addDays = (iso: string, n: number) => { const x = new Date(`${iso}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

/** Some open ticket and task of the demo org. */
async function items() {
  const ticket = (await db.query<{ id: string }>(`select id from public.tickets where org_id = $1 and status = 'in_progress' limit 1`, [ORG])).rows[0]!.id;
  const task = (await db.query<{ id: string }>(`select id from public.tasks where org_id = $1 limit 1`, [ORG])).rows[0]!.id;
  return { ticket, task };
}

describe("time entries", () => {
  it("seeds weeks of logged time, an approved week and a running timer", async () => {
    const r = await one<{ n: number; running: number; approved: number }>(db as never, `
      select (select count(*)::int from public.time_entries) n,
             (select count(*)::int from public.time_entries where ended_at is null) running,
             (select count(*)::int from public.timesheet_weeks where status = 'approved') approved`);
    expect(r.n).toBeGreaterThan(40);
    expect(r.running).toBe(1);
    expect(r.approved).toBe(3);
  });

  it("keeps one running timer per person, enforced by the database", async () => {
    const { ticket, task } = await items();
    await as(SARAH, async (tx) => {
      await tx.query(`select public.start_timer($1, null, $2)`, [ORG, ticket]);
      // starting another stops the first instead of forking time
      await tx.query(`update public.time_entries set started_at = now() - interval '10 minutes' where user_id = $1 and ended_at is null`, [SARAH]);
      await tx.query(`select public.start_timer($1, $2, null)`, [ORG, task]);
      const r = await tx.query<{ task_id: string | null; minutes: number | null }>(
        `select task_id, minutes from public.time_entries where user_id = $1 and work_date = current_date order by created_at, minutes nulls last`, [SARAH]);
      expect(r.rows.filter((x) => x.minutes == null)).toHaveLength(1);
      expect(r.rows.find((x) => x.minutes != null)?.minutes).toBe(10);
      // a direct second insert is refused by the unique index
      await refuses(tx, `insert into public.time_entries (org_id, user_id, ticket_id) values ($1, $2, $3)`, [ORG, SARAH, ticket], /duplicate key|unique/);
    });
  });

  it("discards a timer stopped under a minute and computes minutes from the clock", async () => {
    const { ticket } = await items();
    await as(OMAR, async (tx) => {
      await tx.query(`select public.start_timer($1, null, $2)`, [ORG, ticket]);
      expect((await one<{ s: unknown }>(tx, `select public.stop_timer() s`)).s).toBeNull();
      await tx.query(`select public.start_timer($1, null, $2)`, [ORG, ticket]);
      await tx.query(`update public.time_entries set started_at = now() - interval '95 minutes' where user_id = $1 and ended_at is null`, [OMAR]);
      const r = await one<{ minutes: number }>(tx, `select (public.stop_timer()).minutes`);
      expect(r.minutes).toBe(95);
    });
  });

  it("keeps a typed duration and the time range consistent", async () => {
    const { task } = await items();
    await as(OMAR, async (tx) => {
      const e = await one<{ id: string; mins: number }>(tx, `
        insert into public.time_entries (org_id, user_id, task_id, started_at, minutes) values ($1, $2, $3, now() - interval '3 hours', 90)
        returning id, extract(epoch from ended_at - started_at)::int / 60 mins`, [ORG, OMAR, task]);
      expect(e.mins).toBe(90);
      const u = await one<{ mins: number }>(tx, `update public.time_entries set minutes = 45 where id = $1 returning extract(epoch from ended_at - started_at)::int / 60 mins`, [e.id]);
      expect(u.mins).toBe(45);
      await refuses(tx, `insert into public.time_entries (org_id, user_id, task_id, ticket_id, minutes) values ($1, $2, $3, null, -5)`, [ORG, OMAR, task], /check/);
      await refuses(tx, `insert into public.time_entries (org_id, user_id, minutes) values ($1, $2, 30)`, [ORG, OMAR], /check/);
    });
  });

  it("sets a timesheet cell by adding or trimming entries", async () => {
    const { task } = await items();
    const day = addDays(monday(), 7); // next week: never locked
    await as(SARAH, async (tx) => {
      const total = async () => (await one<{ m: number }>(tx, `select coalesce(sum(minutes), 0)::int m from public.time_entries where user_id = $1 and task_id = $2 and work_date = $3`, [SARAH, task, day])).m;
      await tx.query(`select public.set_time_cell(p_org => $1, p_task => $2, p_day => $3, p_minutes => 120)`, [ORG, task, day]);
      expect(await total()).toBe(120);
      await tx.query(`select public.set_time_cell(p_org => $1, p_task => $2, p_day => $3, p_minutes => 150)`, [ORG, task, day]);
      expect(await total()).toBe(150);
      await tx.query(`select public.set_time_cell(p_org => $1, p_task => $2, p_day => $3, p_minutes => 100)`, [ORG, task, day]);
      expect(await total()).toBe(100);
      await tx.query(`select public.set_time_cell(p_org => $1, p_task => $2, p_day => $3, p_minutes => 0)`, [ORG, task, day]);
      expect(await total()).toBe(0);
    });
  });

  it("keeps entries private to their author, readable by leads", async () => {
    const seen = async (uid: string) => (await as(uid, (tx) => tx.query<{ user_id: string }>(`select distinct user_id from public.time_entries`))).rows.map((r) => r.user_id).sort();
    expect(await seen(KARIM)).toEqual([KARIM]);
    expect((await seen(LEILA)).length).toBeGreaterThan(2);
    expect(await seen(ALICE)).toEqual([]);
    // nobody edits or deletes someone else's entry, leads included
    await as(LEILA, async (tx) => {
      const r = await tx.query(`update public.time_entries set note = 'x' where user_id = $1 returning id`, [KARIM]);
      expect(r.rows).toHaveLength(0);
      expect((await tx.query(`delete from public.time_entries where user_id = $1 returning id`, [KARIM])).rows).toHaveLength(0);
    });
    // but colleagues see per-person totals on an item
    const t = (await db.query<{ ticket_id: string }>(`select ticket_id from public.time_entries where user_id = $1 and ticket_id is not null limit 1`, [KARIM])).rows[0]!.ticket_id;
    const totals = await as(SARAH, (tx) => tx.query<{ user_id: string; minutes: number }>(`select * from public.item_time_totals(null, $1)`, [t]));
    expect(totals.rows.some((r) => r.user_id === KARIM)).toBe(true);
    expect((await as(ALICE, (tx) => tx.query(`select * from public.item_time_totals(null, $1)`, [t]))).rows).toHaveLength(0);
  });

  it("does not let requesters log time, not even on their own tickets", async () => {
    // Requesters are the people being served: their time is not a resource we plan or bill, and the Time pages are staff-only.
    const own = (await db.query<{ id: string }>(`select id from public.tickets where requester_id = $1 limit 1`, [ALICE])).rows[0]!.id;
    await as(ALICE, async (tx) => {
      await refuses(tx, `insert into public.time_entries (org_id, user_id, ticket_id, minutes) values ($1, $2, $3, 30)`, [ORG, ALICE, own], /row-level security/);
      await refuses(tx, `select public.start_timer($1, null, $2)`, [ORG, own], /row-level security/);
      await refuses(tx, `insert into public.leave_requests (org_id, user_id, starts_on, ends_on) values ($1, $2, current_date, current_date)`, [ORG, ALICE], /row-level security/);
    });
  });

  it("stops users writing server-controlled columns or someone else's entries", async () => {
    const { task } = await items();
    await as(KARIM, async (tx) => {
      await refuses(tx, `insert into public.time_entries (org_id, user_id, task_id, minutes) values ($1, $2, $3, 30)`, [ORG, SARAH, task], /row-level security/);
      await refuses(tx, `update public.time_entries set user_id = $1 where user_id = $2`, [SARAH, KARIM], /permission denied/);
      await refuses(tx, `insert into public.timesheet_weeks (org_id, user_id, week_start, status) values ($1, $2, $3, 'approved')`, [ORG, KARIM, monday()], /permission denied/);
      await refuses(tx, `update public.leave_requests set status = 'approved'`, /permission denied/);
    });
  });
});

describe("timer cap and categories", () => {
  it("stops a timer at 10 hours and flags it, whoever stops it", async () => {
    const { ticket } = await items();
    await as(OMAR, async (tx) => {
      await tx.query(`select public.start_timer($1, null, $2)`, [ORG, ticket]);
      await tx.query(`update public.time_entries set started_at = now() - interval '11 hours' where user_id = $1 and ended_at is null`, [OMAR]);
      const r = await one<{ minutes: number; auto_stopped: boolean }>(tx, `select minutes, auto_stopped from public.stop_timer()`);
      expect(r).toEqual({ minutes: 600, auto_stopped: true });
      // correcting the duration clears the flag
      const u = await one<{ auto_stopped: boolean }>(tx, `update public.time_entries set minutes = 540 where user_id = $1 and auto_stopped returning auto_stopped`, [OMAR]);
      expect(u.auto_stopped).toBe(false);
    });
    await asMany(async (tx) => {
      await tx.query(`update public.time_entries set started_at = now() - interval '12 hours' where user_id = $1 and ended_at is null`, [KARIM]);
      expect((await one<{ n: number }>(tx, `select public.stop_stale_timers() n`)).n).toBe(1);
      const e = await one<{ minutes: number; auto_stopped: boolean }>(tx, `select minutes, auto_stopped from public.time_entries where user_id = $1 and auto_stopped order by updated_at desc limit 1`, [KARIM]);
      expect(e).toEqual({ minutes: 600, auto_stopped: true });
      expect((await one<{ n: number }>(tx, `select count(*)::int n from public.notifications where user_id = $1 and type = 'timer_auto_stopped'`, [KARIM])).n).toBe(1);
    });
  });

  it("logs non-ticket time on categories that leads manage", async () => {
    const cat = (await db.query<{ id: string }>(`select id from public.time_categories where org_id = $1 and name = 'Training'`, [ORG])).rows[0]!.id;
    const { task } = await items();
    await asMany(async (tx, become) => {
      await become(KARIM);
      await tx.query(`select public.set_time_cell(p_org => $1, p_category => $2, p_day => current_date, p_minutes => 90, p_billable => false)`, [ORG, cat]);
      expect((await one<{ n: number }>(tx, `select count(*)::int n from public.time_entries where user_id = $1 and category_id = $2 and minutes = 90 and not billable`, [KARIM, cat])).n).toBe(1);
      await refuses(tx, `insert into public.time_entries (org_id, user_id, task_id, category_id, minutes) values ($1, $2, $3, $4, 30)`, [ORG, KARIM, task, cat], /check/);
      await refuses(tx, `insert into public.time_categories (org_id, name) values ($1, 'Coffee')`, [ORG], /row-level security/);
      await become(LEILA);
      await tx.query(`update public.time_categories set is_active = false where id = $1`, [cat]);
      await refuses(tx, `delete from public.time_categories where id = $1`, [cat], /foreign key/);
      await become(KARIM);
      await refuses(tx, `select public.start_timer(p_org => $1, p_category => $2)`, [ORG, cat], /not in this organisation/);
    });
  });
});

describe("timesheets", () => {
  it("locks entries once a week is submitted, and for good once approved", async () => {
    const { task } = await items();
    const wk = addDays(monday(), 7);
    await asMany(async (tx, become) => {
      await become(SARAH);
      await tx.query(`select public.set_time_cell(p_org => $1, p_task => $2, p_day => $3, p_minutes => 240)`, [ORG, task, wk]);
      await tx.query(`select public.submit_timesheet($1, $2)`, [ORG, wk]);
      await refuses(tx, `select public.set_time_cell(p_org => $1, p_task => $2, p_day => $3, p_minutes => 60)`, [ORG, task, wk], /can no longer change/);
      await refuses(tx, `delete from public.time_entries where work_date = $1`, [wk], /can no longer change/);
      await refuses(tx, `select public.submit_timesheet($1, $2)`, [ORG, wk], /already submitted/);
      // withdraw → editable again → resubmit
      await tx.query(`select public.withdraw_timesheet($1, $2)`, [ORG, wk]);
      await tx.query(`select public.set_time_cell(p_org => $1, p_task => $2, p_day => $3, p_minutes => 300)`, [ORG, task, wk]);
      const { id } = await one<{ id: string }>(tx, `select (public.submit_timesheet($1, $2)).id`, [ORG, wk]);

      // an agent cannot decide; a lead can, and a rejection needs a reason
      await become(KARIM);
      await refuses(tx, `select public.decide_timesheet($1, true)`, [id], /not allowed/);
      await become(LEILA);
      await refuses(tx, `select public.decide_timesheet($1, false, '')`, [id], /Say what needs fixing/);
      await tx.query(`select public.decide_timesheet($1, true)`, [id]);

      await become(SARAH);
      await refuses(tx, `update public.time_entries set note = 'late edit' where work_date = $1`, [wk], /can no longer change/);
      await refuses(tx, `select public.withdraw_timesheet($1, $2)`, [ORG, wk], /Only a submitted week/);
      const n = await one<{ n: number }>(tx, `select count(*)::int n from public.notifications where user_id = $1 and type = 'timesheet_decision'`, [SARAH]);
      expect(n.n).toBe(1);

      // a lead can reopen an approved week with a reason
      await become(LEILA);
      await tx.query(`select public.decide_timesheet($1, false, 'Wrong project on Tuesday')`, [id]);
      await become(SARAH);
      await tx.query(`select public.set_time_cell(p_org => $1, p_task => $2, p_day => $3, p_minutes => 120)`, [ORG, task, wk]);
    });
  });

  it("asks another lead to approve a lead's own week", async () => {
    const wk = addDays(monday(), 7);
    await asMany(async (tx, become) => {
      await become(LEILA);
      const { id } = await one<{ id: string }>(tx, `select (public.submit_timesheet($1, $2)).id`, [ORG, wk]);
      await refuses(tx, `select public.decide_timesheet($1, true)`, [id], /Another lead/);
      await become(NADIA);
      await tx.query(`select public.decide_timesheet($1, true)`, [id]);
    });
  });

  it("refuses to submit with a timer running in that week, or a week not starting on Monday", async () => {
    await as(KARIM, async (tx) => {
      await refuses(tx, `select public.submit_timesheet($1, $2)`, [ORG, monday()], /running timer/);
      await refuses(tx, `select public.submit_timesheet($1, $2)`, [ORG, addDays(monday(), 1)], /Monday/);
    });
  });
});

describe("leave", () => {
  it("puts someone on leave when approved leave covers today, and restores them when it is cancelled", async () => {
    await asMany(async (tx, become) => {
      await become(OMAR);
      const { id } = await one<{ id: string }>(tx,
        `insert into public.leave_requests (org_id, user_id, type, starts_on, ends_on) values ($1, $2, 'sick', current_date, current_date + 1) returning id`, [ORG, OMAR]);
      await refuses(tx, `insert into public.leave_requests (org_id, user_id, starts_on, ends_on) values ($1, $2, current_date + 1, current_date + 2)`, [ORG, OMAR], /already have leave/);
      const avail = async () => (await one<{ a: string }>(tx, `select availability a from public.memberships where org_id = $1 and user_id = $2`, [ORG, OMAR])).a;
      expect(await avail()).toBe("available");
      await refuses(tx, `select public.decide_leave($1, true)`, [id], /not allowed/); // agents never decide

      await become(LEILA);
      const n = await one<{ n: number }>(tx, `select count(*)::int n from public.notifications where user_id = $1 and type = 'leave_requested' and entity_id = $2`, [LEILA, id]);
      expect(n.n).toBe(1);
      await tx.query(`select public.decide_leave($1, true)`, [id]);
      expect(await avail()).toBe("on_leave");

      await become(OMAR);
      await tx.query(`select public.cancel_leave($1)`, [id]);
      expect(await avail()).toBe("available");
    });
  });

  it("runs the daily sweep: on leave from the first day, back to the previous status after", async () => {
    await asMany(async (tx, become) => {
      await tx.exec("reset role");
      await tx.query(`update public.memberships set availability = 'busy' where org_id = $1 and user_id = $2`, [ORG, SARAH]);
      await tx.query(`insert into public.leave_requests (org_id, user_id, starts_on, ends_on, status, decided_by) values ($1, $2, current_date, current_date, 'approved', $3)`, [ORG, SARAH, LEILA]);
      await tx.query(`select public.apply_leave_availability()`);
      const a = async () => (await one<{ a: string }>(tx, `select availability a from public.memberships where org_id = $1 and user_id = $2`, [ORG, SARAH])).a;
      expect(await a()).toBe("on_leave");
      await tx.query(`update public.leave_requests set ends_on = current_date - 1, starts_on = current_date - 1 where user_id = $1 and status = 'approved' and starts_on = current_date`, [SARAH]);
      await tx.query(`select public.apply_leave_availability()`);
      expect(await a()).toBe("busy");
      await become(SARAH);
      // the sweep itself is not callable by users
      await refuses(tx, `select public.apply_leave_availability()`, /permission denied/);
    });
  });

  it("requires a reason to decline, and audits decisions", async () => {
    await asMany(async (tx, become) => {
      await become(SARAH);
      const { id } = await one<{ id: string }>(tx,
        `insert into public.leave_requests (org_id, user_id, starts_on, ends_on) values ($1, $2, current_date + 40, current_date + 41) returning id`, [ORG, SARAH]);
      await become(LEILA);
      await refuses(tx, `select public.decide_leave($1, false)`, [id], /reason/);
      await tx.query(`select public.decide_leave($1, false, 'Release week')`, [id]);
      const w = (await one<{ id: string }>(tx, `select id from public.timesheet_weeks where user_id = $1 and status = 'submitted'`, [KARIM])).id;
      await tx.query(`select public.decide_timesheet($1, true)`, [w]);
      await tx.exec("reset role");
      const a = await tx.query<{ entity: string; actor_id: string; status: string }>(
        `select entity, actor_id, after->>'status' status from public.audit_log where entity_id in ($1, $2) and action = 'update' order by id`, [id, w]);
      expect(a.rows).toEqual([
        { entity: "leave_requests", actor_id: LEILA, status: "rejected" },
        { entity: "timesheet_weeks", actor_id: LEILA, status: "approved" },
      ]);
    });
  });

  it("doesn't count public holidays as leave days", async () => {
    await asMany(async (tx, become) => {
      await tx.exec("reset role");
      await tx.query(`insert into public.leave_requests (org_id, user_id, starts_on, ends_on, status, decided_by) values ($1, $2, '2026-12-24', '2026-12-28', 'approved', $3)`, [ORG, KARIM, LEILA]);
      await become(SARAH);
      const r = await tx.query<{ day: string }>(`select day::text from public.approved_leave_days($1, '2026-12-20', '2026-12-31') where user_id = $2`, [ORG, KARIM]);
      expect(r.rows.map((x) => x.day)).toEqual(["2026-12-24", "2026-12-28"]); // Christmas and the weekend are not leave
    });
  });

  it("lists approved leave per working day for planning screens", async () => {
    const from = monday(), to = addDays(monday(), 30);
    const r = await as(KARIM, (tx) => tx.query<{ user_id: string; day: string; half: boolean }>(`select user_id, day::text, half from public.approved_leave_days($1, $2, $3)`, [ORG, from, to]));
    expect(r.rows.filter((x) => x.user_id === OMAR)).toHaveLength(5); // the seeded vacation, Monday to Friday
    expect(r.rows.some((x) => x.user_id === SARAH)).toBe(false); // pending doesn't count
    expect((await as(ALICE, (tx) => tx.query(`select * from public.approved_leave_days($1, $2, $3)`, [ORG, from, to]))).rows).toHaveLength(0);
  });

  it("shows the team calendar to staff without revealing the type of other people's leave", async () => {
    const from = addDays(monday(), -21), to = addDays(monday(), 30);
    const karim = await as(KARIM, (tx) => tx.query<{ user_id: string; type: string | null; status: string }>(`select * from public.team_absences($1, $2, $3)`, [ORG, from, to]));
    expect(karim.rows.find((r) => r.user_id === OMAR)?.type).toBeNull();
    expect(karim.rows.find((r) => r.user_id === KARIM)?.type).toBe("sick");
    expect(karim.rows.some((r) => r.status === "pending" && r.user_id !== KARIM)).toBe(false);
    const leila = await as(LEILA, (tx) => tx.query<{ user_id: string; type: string | null; status: string }>(`select * from public.team_absences($1, $2, $3)`, [ORG, from, to]));
    expect(leila.rows.find((r) => r.user_id === OMAR)?.type).toBe("vacation");
    expect(leila.rows.some((r) => r.status === "pending")).toBe(true);
    expect((await as(ALICE, (tx) => tx.query(`select * from public.team_absences($1, $2, $3)`, [ORG, from, to]))).rows).toHaveLength(0);
  });
});

describe("capacity", () => {
  it("reports capacity minus leave, logged and billable time, for leads only", async () => {
    const wk = addDays(monday(), -14);
    const r = await as(LEILA, (tx) => tx.query<{ user_id: string; capacity_minutes: number; logged_minutes: number; billable_minutes: number }>(
      `select * from public.capacity_report($1, $2, $3)`, [ORG, wk, addDays(wk, 6)]));
    const karim = r.rows.find((x) => x.user_id === KARIM)!;
    expect(karim.capacity_minutes).toBe(4 * 480); // 8 contracted hours a day; a sick day that week
    expect(r.rows.find((x) => x.user_id === SARAH)!.capacity_minutes).toBe(4.5 * 480); // a half day of leave
    expect(r.rows.some((x) => x.user_id === NADIA)).toBe(false); // staff who never keep timesheets aren't capacity
    expect(karim.logged_minutes).toBeGreaterThan(0);
    expect(karim.billable_minutes).toBeLessThanOrEqual(karim.logged_minutes);
    expect(r.rows.some((x) => x.user_id === ALICE)).toBe(false);
    await as(KARIM, (tx) => refuses(tx, `select * from public.capacity_report($1, current_date, current_date)`, [ORG], /not allowed/));
  });

  it("doesn't count future days as capacity", async () => {
    const r = await as(LEILA, (tx) => one<{ cap: number; days: number }>(tx, `
      select (select capacity_minutes from public.capacity_report($1, $2, $3) where user_id = $4) cap,
             (select count(*)::int from generate_series($2::date, least($3::date, public_today), interval '1 day') g
              where extract(isodow from g) < 6 and not exists (select 1 from public.holidays h where h.org_id = $1 and h.day = g::date)) days
      from (select (now() at time zone 'Africa/Casablanca')::date public_today) x`, [ORG, monday(), addDays(monday(), 6), SARAH]));
    expect(r.cap).toBe(r.days * 480);
  });

  it("uses contracted hours (org default, per-person override) and skips public holidays", async () => {
    await asMany(async (tx, become) => {
      await become(LEILA);
      const cap = async (from: string, to: string, who: string) =>
        (await one<{ c: number }>(tx, `select capacity_minutes c from public.capacity_report($1, $2, $3) where user_id = $4`, [ORG, from, to, who])).c;
      expect(await cap("2026-11-09", "2026-11-15", KARIM)).toBe(4 * 480); // Wednesday 11 November is Armistice day
      await tx.query(`update public.memberships set daily_hours = 4 where org_id = $1 and user_id = $2`, [ORG, KARIM]);
      expect(await cap("2026-11-09", "2026-11-15", KARIM)).toBe(4 * 240);
      await tx.query(`update public.organizations set daily_hours = 7 where id = $1`, [ORG]);
      expect(await cap("2026-11-09", "2026-11-15", SARAH)).toBe(4 * 420);
      await tx.query(`delete from public.holidays where org_id = $1 and day = '2026-11-11'`, [ORG]);
      expect(await cap("2026-11-09", "2026-11-15", SARAH)).toBe(5 * 420);
      // agents can't change contracts or holidays
      await become(KARIM);
      expect((await tx.query(`update public.organizations set daily_hours = 1 where id = $1 returning id`, [ORG])).rows).toHaveLength(0);
      expect((await tx.query(`update public.memberships set daily_hours = 12 where user_id = $1 returning user_id`, [KARIM])).rows).toHaveLength(0);
      await refuses(tx, `insert into public.holidays (org_id, day, name) values ($1, '2027-02-02', 'Fake day')`, [ORG], /row-level security/);
    });
  });
});

describe("org isolation", () => {
  it("keeps another organisation's time, weeks and leave out of reach", async () => {
    const { ticket } = await items();
    const { id } = (await db.query<{ id: string }>(`select id from public.timesheet_weeks where status = 'submitted' limit 1`)).rows[0]!;
    await asMany(async (tx, become) => {
      await tx.exec("reset role");
      await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Other', 'other-time')`, [OTHER_ORG]);
      await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [OTHER_ORG, ALICE]);
      await become(ALICE);
      // admin of another org: cannot log on Atlas tickets, nor read Atlas time
      await refuses(tx, `insert into public.time_entries (org_id, user_id, ticket_id, minutes) values ($1, $2, $3, 30)`, [OTHER_ORG, ALICE, ticket], /not in this organisation/);
      expect((await tx.query(`select 1 from public.time_entries`)).rows).toHaveLength(0);
      expect((await tx.query(`select 1 from public.timesheet_weeks`)).rows).toHaveLength(0);
      expect((await tx.query(`select 1 from public.leave_requests`)).rows).toHaveLength(0);
      await refuses(tx, `select public.decide_timesheet($1, true)`, [id], /not allowed/);
      await refuses(tx, `select * from public.capacity_report($1, current_date, current_date)`, [ORG], /not allowed/);
    });
  });
});
