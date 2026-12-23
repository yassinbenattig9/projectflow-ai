import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, LEILA, NADIA, ORG, as, asRole, bootDb, fails, one } from "./test/db";

beforeAll(bootDb, 120_000);

type Q = { allowed: boolean; reason: string | null; retry_after_s: number; remaining_day: number | null };
const consume = (tx: Transaction, kind: string, who = ALICE) => one<{ q: Q }>(tx, `select public.consume_quota($1, $2) q`, [who, kind]).then((r) => r.q);
const used = (tx: Transaction, kind: string, who: string, scope: string) =>
  one<{ n: number }>(tx, `select coalesce(sum(used), 0)::int n from public.quota_usage where kind = $1 and subject = $2 and scope = $3`, [kind, who, scope]).then((r) => r.n);
const NIL = "00000000-0000-0000-0000-000000000000";

describe("consume_quota", () => {
  it("counts per user per window and refuses past the limit without counting the refused call", () => asRole("service_role", null, async (tx) => {
    await tx.query(`update public.quota_limits set per_window = 2 where kind = 'ai'`);
    expect(await consume(tx, "ai")).toMatchObject({ allowed: true, remaining_day: 499 });
    expect(await consume(tx, "ai")).toMatchObject({ allowed: true, remaining_day: 498 });
    const no = await consume(tx, "ai");
    expect(no).toMatchObject({ allowed: false, reason: "window", remaining_day: 498 });
    expect(no.retry_after_s).toBeGreaterThanOrEqual(1);
    expect(no.retry_after_s).toBeLessThanOrEqual(60);
    expect(await used(tx, "ai", ALICE, "window")).toBe(2);
    expect(await used(tx, "ai", ALICE, "day")).toBe(2);
    expect(await consume(tx, "ai", LEILA)).toMatchObject({ allowed: true }); // other users have their own window
  }));

  it("forgets earlier windows", () => asRole("service_role", null, async (tx) => {
    await tx.query(`update public.quota_limits set per_window = 1 where kind = 'ai'`);
    await tx.query(`insert into public.quota_usage values ('ai', $1, 'window', now() - interval '2 minutes', 99)`, [ALICE]);
    expect(await consume(tx, "ai")).toMatchObject({ allowed: true });
  }));

  it("caps each user per day until tomorrow", () => asRole("service_role", null, async (tx) => {
    await tx.query(`update public.quota_limits set per_day = 2 where kind = 'copilot'`);
    await consume(tx, "copilot"); await consume(tx, "copilot");
    const no = await consume(tx, "copilot");
    expect(no).toMatchObject({ allowed: false, reason: "day", remaining_day: 0 });
    expect(no.retry_after_s).toBeGreaterThan(0);
    expect(no.retry_after_s).toBeLessThanOrEqual(86_400);
    expect(await used(tx, "copilot", ALICE, "window")).toBe(2); // the refused call left no trace
  }));

  it("stops everyone once the global daily budget is spent", () => asRole("service_role", null, async (tx) => {
    await tx.query(`insert into public.quota_usage values ('ai', $1, 'day', date_trunc('day', now(), 'UTC'), 20000)`, [NIL]);
    expect(await consume(tx, "ai", ALICE)).toMatchObject({ allowed: false, reason: "global" });
    expect(await consume(tx, "ai", LEILA)).toMatchObject({ allowed: false, reason: "global" });
    expect(await used(tx, "ai", ALICE, "day")).toBe(0);
    expect(await consume(tx, "copilot")).toMatchObject({ allowed: true }); // budgets are per kind
  }));

  it("limits email checks per organization per 30 s with no daily cap", () => asRole("service_role", null, async (tx) => {
    expect(await consume(tx, "email_check", ORG)).toMatchObject({ allowed: true, remaining_day: null });
    const no = await consume(tx, "email_check", ORG);
    expect(no).toMatchObject({ allowed: false, reason: "window" });
    expect(no.retry_after_s).toBeLessThanOrEqual(30);
  }));

  it("rejects unknown kinds and bad costs", async () => {
    await asRole("service_role", null, (tx) => fails(consume(tx, "nope"), /Unknown quota kind/));
    await asRole("service_role", null, (tx) => fails(tx.query(`select public.consume_quota($1, 'ai', 0)`, [ALICE]), /Invalid quota request/));
  });
});

describe("quota tables and function: no client access", () => {
  for (const who of [ALICE, NADIA]) {
    it(`refuses signed-in user ${who === ALICE ? "requester" : "admin"}`, async () => {
      await as(who, (tx) => fails(consume(tx, "ai", who), /permission denied/));
      await as(who, (tx) => fails(tx.query(`select * from public.quota_usage`), /permission denied/));
      await as(who, (tx) => fails(tx.query(`update public.quota_limits set per_day = 100000`), /permission denied/));
    });
  }
  it("refuses anonymous visitors", async () => {
    await asRole("anon", null, (tx) => fails(consume(tx, "ai"), /permission denied/));
    await asRole("anon", null, (tx) => fails(tx.query(`select * from public.quota_limits`), /permission denied/));
  });
});
