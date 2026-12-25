/** Business-hours SLAs: working-time arithmetic, holidays, the requester pause, and unchanged wall-clock policies. */
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, LEILA, ORG, SAMI, as, asMany, bootDb, db, one } from "./test/db";

beforeAll(bootDb, 120_000);

const OTHER = "00000000-0000-4000-a000-0000000000b3";
const calc = async (sql: string, from: string, minutes: number, tz = "UTC") => {
  let out = "";
  await db.transaction(async (tx) => {
    await tx.query(`update public.organizations set timezone = $2, work_start = '09:00', work_end = '18:00', work_days = '{1,2,3,4,5}' where id = $1`, [ORG, tz]);
    out = (await one<{ d: Date }>(tx, sql, [ORG, from, minutes])).d.toISOString();
    await tx.rollback();
  }).catch((e) => { if (!String(e).includes("rollback")) throw e; });
  return out;
};
const add = (from: string, minutes: number, tz = "UTC") => calc(`select public.add_business_minutes($1, $2::timestamptz, $3) d`, from, minutes, tz);
const due = (from: string, minutes: number, business = true) => calc(`select public.sla_due($1, ${business}, $2::timestamptz, $3) d`, from, minutes);

describe("add_business_minutes", () => {
  it("rolls Friday evening over the weekend to Monday's opening plus the remainder", async () => {
    // Fri 2026-12-18 17:00: 60 min left that day, so 60 + 60 → Mon 10:00
    expect(await add("2026-12-18T17:00:00Z", 120)).toBe("2026-12-21T10:00:00.000Z");
    expect(await add("2026-12-18T17:30:00Z", 60)).toBe("2026-12-21T09:30:00.000Z");
  });

  it("skips the org's holidays", async () => {
    // Thu 24 Dec 17:30 + 60: 30 min Thursday, Christmas (seeded holiday) and the weekend skipped → Mon 28 09:30
    expect(await add("2026-12-24T17:30:00Z", 60)).toBe("2026-12-28T09:30:00.000Z");
  });

  it("starts outside hours at the next opening and spans several days", async () => {
    expect(await add("2026-12-22T06:00:00Z", 30)).toBe("2026-12-22T09:30:00.000Z"); // before opening
    expect(await add("2026-12-22T20:00:00Z", 30)).toBe("2026-12-23T09:30:00.000Z"); // after closing
    expect(await add("2026-12-19T12:00:00Z", 30)).toBe("2026-12-21T09:30:00.000Z"); // Saturday
    expect(await add("2026-12-21T09:00:00Z", 3 * 540 + 15)).toBe("2026-12-24T09:15:00.000Z"); // three full days
  });

  it("counts local working hours across a DST change", async () => {
    // Paris leaves summer time on Sun 25 Oct 2026: Fri 16:30 CEST (14:30Z) + 120: 90 min Friday, then Mon 09:30 CET (08:30Z)
    expect(await add("2026-10-23T14:30:00Z", 120, "Europe/Paris")).toBe("2026-10-26T08:30:00.000Z");
  });
});

describe("sla_due", () => {
  // 09:00–18:00, so one working day = 9 working hours
  it("counts a target in days as working days, not 24-hour blocks", async () => {
    // Mon 21 Dec 10:00 + 3d = 27h: 8h Mon, 9h Tue, 9h Wed, 1h Thu
    expect(await due("2026-12-21T10:00:00Z", 3 * 1440)).toBe("2026-12-24T10:00:00.000Z");
  });

  it("carries a day target over the weekend", async () => {
    // Fri 18 Dec 17:00 + 1d = 9h: 1h Friday, 8h Monday
    expect(await due("2026-12-18T17:00:00Z", 1440)).toBe("2026-12-21T17:00:00.000Z");
  });

  it("keeps hour targets as working hours", async () => {
    expect(await due("2026-12-21T14:00:00Z", 4 * 60)).toBe("2026-12-21T18:00:00.000Z"); // 4h fit before closing
    expect(await due("2026-12-21T14:00:00Z", 8 * 60)).toBe("2026-12-22T13:00:00.000Z"); // 4h Mon + 4h Tue
  });

  it("leaves wall-clock days as 24 hours", async () => {
    expect(await due("2026-12-18T17:00:00Z", 3 * 1440, false)).toBe("2026-12-21T17:00:00.000Z");
  });
});

describe("ticket deadlines", () => {
  it("keeps wall-clock policies exactly as before", async () => {
    const r = await as(ALICE, async (tx) => {
      const { id } = await one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description, priority)
        values ($1, $2, 'Printer jam', 'Floor 2', 'normal') returning id`, [ORG, ALICE]);
      return one<{ ok: boolean }>(tx, `select t.first_response_due = t.created_at + make_interval(mins => p.first_response_minutes)
          and t.resolution_due = t.created_at + make_interval(mins => p.resolution_minutes) ok
        from public.tickets t join public.sla_policies p on p.org_id = t.org_id and p.priority = t.priority where t.id = $1`, [id]);
    });
    expect(r.ok).toBe(true);
  });

  it("counts business time for business-hours policies, on insert and on a priority change", async () => {
    const r = await asMany(async (tx, become) => {
      await tx.query(`update public.sla_policies set business_hours = true where org_id = $1`, [ORG]);
      await become(ALICE);
      const { id } = await one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description, priority)
        values ($1, $2, 'Printer jam', 'Floor 2', 'normal') returning id`, [ORG, ALICE]);
      const check = `select t.resolution_due = public.sla_due(t.org_id, true, t.created_at, p.resolution_minutes)
          and t.first_response_due = public.sla_due(t.org_id, true, t.created_at, p.first_response_minutes) ok
        from public.tickets t join public.sla_policies p on p.org_id = t.org_id and p.priority = t.priority where t.id = $1`;
      const inserted = (await one<{ ok: boolean }>(tx, check, [id])).ok;
      await become(LEILA);
      await tx.query(`update public.tickets set priority = 'high' where id = $1`, [id]);
      return { inserted, raised: (await one<{ ok: boolean }>(tx, check, [id])).ok };
    });
    expect(r).toEqual({ inserted: true, raised: true });
  });

  it("stops the clock while waiting on the requester (business-hours only)", async () => {
    const shift = await asMany(async (tx, become) => {
      // every day, all day, so two hours paused = two business hours
      await tx.query(`update public.organizations set timezone = 'UTC', work_start = '00:00', work_end = '23:59:59', work_days = '{1,2,3,4,5,6,7}' where id = $1`, [ORG]);
      await tx.query(`delete from public.holidays where org_id = $1`, [ORG]); // today may be one
      const out: Record<string, number> = {};
      for (const business of [true, false]) {
        await become(LEILA);
        await tx.query(`update public.sla_policies set business_hours = $2 where org_id = $1`, [ORG, business]);
        await tx.exec("reset role");
        await tx.query(`select set_config('pf.system', 'on', true)`);
        // waiting on the requester for the last two hours
        const t = await one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description, priority, status, assignee_id, created_at)
          values ($1, $2, 'Waiting on you', 'x', 'low', 'pending_user', $3, now() - interval '2 hours') returning id`, [ORG, ALICE, SAMI]);
        await tx.query(`select set_config('pf.system', '', true)`);
        const before = await one<{ d: Date }>(tx, `select resolution_due d from public.tickets where id = $1`, [t.id]);
        await become(ALICE);
        await tx.query(`update public.tickets set status = 'in_progress' where id = $1`, [t.id]);
        const after = await one<{ d: Date }>(tx, `select resolution_due d from public.tickets where id = $1`, [t.id]);
        out[business ? "business" : "wall"] = (after.d.getTime() - before.d.getTime()) / 60_000;
      }
      return out;
    });
    expect(shift!.wall).toBe(0);
    expect(Math.abs(shift!.business - 120)).toBeLessThan(2);
  });
});

describe("who can switch business hours", () => {
  it("lets leads toggle it, not requesters, and never another org's policy", async () => {
    const lead = await as(LEILA, async (tx) =>
      (await tx.query(`update public.sla_policies set business_hours = true where org_id = $1`, [ORG])).affectedRows);
    const requester = await as(ALICE, async (tx) =>
      (await tx.query(`update public.sla_policies set business_hours = true where org_id = $1`, [ORG])).affectedRows);
    const other = await asMany(async (tx, become) => {
      await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Gamma', 'gamma')`, [OTHER]);
      await tx.query(`insert into public.sla_policies (org_id, priority, first_response_minutes, resolution_minutes) values ($1, 'low', 60, 600)`, [OTHER]);
      await become(LEILA);
      return (await tx.query(`update public.sla_policies set business_hours = true where org_id = $1`, [OTHER])).affectedRows;
    });
    expect([lead, requester, other]).toEqual([4, 0, 0]);
  });
});
