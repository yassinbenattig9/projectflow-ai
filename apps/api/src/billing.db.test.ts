/** Plans, trials, limits, usage and billing rights in Postgres. Harness: src/test/db.ts. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { PLANS } from "../../web/src/features/billing/plans";
import { ALICE, KARIM, LEILA, NADIA, ORG, as, asMany, asRole, bootDb, db, fails, one } from "./test/db";

beforeAll(bootDb, 120_000);

const NEW = "10000000-0000-4000-a000-0000000000d1", ACME = "00000000-0000-4000-a000-0000000000d1";
const person = (n: number) => `10000000-0000-4000-a000-0000000001${String(n).padStart(2, "0")}`;

/** Database owner, no signed-in user. */
async function root(tx: Transaction) {
  await tx.exec("reset role");
  await tx.query(`select set_config('request.jwt.claims', '', true)`);
}
/** Run `fn` as Acme's admin, then go back to the owner. */
async function boss<T>(tx: Transaction, fn: () => Promise<T>) {
  await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: NEW, role: "authenticated" })]);
  await tx.exec("set local role authenticated");
  try { return await fn(); } finally { await root(tx); }
}
async function attempt(tx: Transaction, sql: string, params: unknown[] = []) {
  await tx.exec("savepoint s");
  try { const r = await tx.query(sql, params); await tx.exec("release savepoint s"); return r.affectedRows === 0 && !r.rows.length ? "nothing" : "ok"; }
  catch (e) { await tx.exec("rollback to savepoint s"); return (e as Error).message; }
}
/** Acme: a second workspace with admin NEW (a fresh trial), plus `extra` people who are not members yet. */
async function acme(tx: Transaction, extra = 0) {
  await root(tx);
  await tx.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'boss@acme.test', '{"full_name": "Boss"}')`, [NEW]);
  for (let i = 1; i <= extra; i++) await tx.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{"full_name": "P"}')`, [person(i), `p${i}@acme.test`]);
  await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Acme', 'acme')`, [ACME]);
  await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [ACME, NEW]);
}
const set = (tx: Transaction, sets: string, org = ACME) => tx.query(`update public.subscriptions set ${sets} where org_id = $1`, [org]);
const free = (tx: Transaction, org = ACME) => set(tx, `status = 'trialing', trial_ends_at = now() - interval '1 minute'`, org);
const limitOf = (tx: Transaction, key: string, org = ACME) => one<{ n: number | null }>(tx, `select public.org_limit($1, $2)::float8 n`, [org, key]).then((r) => r.n);
const has = (tx: Transaction, f: string, org = ACME) => one<{ ok: boolean }>(tx, `select public.org_has($1, $2) ok`, [org, f]).then((r) => r.ok);
const apply = (tx: Transaction, args: string, org = ACME) => one<{ r: string }>(tx, `select public.apply_subscription($1, ${args}) r`, [org]).then((r) => r.r);
const join = (tx: Transaction, n: number, role: string) => attempt(tx, `insert into public.memberships (org_id, user_id, role) values ($1, $2, $3)`, [ACME, person(n), role]);
const project = (tx: Transaction, status = "in_progress", owner = NEW) =>
  attempt(tx, `insert into public.projects (org_id, owner_id, title, description, status) values ($1, $2, 'A project', 'About something useful', $3)`, [ACME, owner, status]);
const notes = async (tx: Transaction, user = NEW) =>
  (await tx.query<{ title: string }>(`select title from public.notifications where user_id = $1 and type = 'billing' order by title`, [user])).rows.map((r) => r.title);

describe("plans", () => {
  it("are the same in SQL and in features/billing/plans.ts", async () => {
    const { rows } = await db.query(`select key, monthly_cents, annual_cents, limits, features from public.plans order by annual_cents`);
    expect(rows).toEqual(PLANS.map((p) => ({ ...p })));
  });

  it("give existing workspaces Business with no end date", async () => {
    const r = await one(db as unknown as Transaction, `select plan, status, seats, trial_ends_at, period_end from public.subscriptions where org_id = $1`, [ORG]);
    expect(r).toEqual({ plan: "business", status: "active", seats: null, trial_ends_at: null, period_end: null });
  });

  it("start a new workspace on a 14-day Business trial that ends by itself", () => asMany(async (tx) => {
    await acme(tx);
    expect(await one(tx, `select plan, status, round(extract(epoch from trial_ends_at - now()) / 86400)::int days from public.subscriptions where org_id = $1`, [ACME]))
      .toEqual({ plan: "business", status: "trialing", days: 14 });
    expect([await has(tx, "audit_log"), await limitOf(tx, "seats"), await limitOf(tx, "projects"), await limitOf(tx, "ai_actions")]).toEqual([true, null, null, 600]);
    await free(tx);
    expect([await has(tx, "audit_log"), await has(tx, "sla"), await has(tx, "portal"), await limitOf(tx, "seats"), await limitOf(tx, "projects"), await limitOf(tx, "ai_actions")])
      .toEqual([false, false, true, 3, 2, 100]);
  }));

  it("keep the plan for 14 days after a failed payment, and until the end of a cancelled period", () => asMany(async (tx) => {
    await acme(tx);
    await apply(tx, `'team', 5, 'month', p_status => 'past_due', p_period_end => now() + interval '1 month'`);
    expect(await limitOf(tx, "seats")).toBe(5);
    await set(tx, `past_due_at = now() - interval '13 days'`);
    expect(await has(tx, "sla")).toBe(true);
    await set(tx, `past_due_at = now() - interval '15 days'`);
    expect([await has(tx, "sla"), await limitOf(tx, "seats")]).toEqual([false, 3]);
    await apply(tx, `'team', 5, 'month', p_period_end => now() + interval '1 day', p_cancel_at_period_end => true`);
    expect(await has(tx, "sla")).toBe(true);
    await set(tx, `period_end = now() - interval '1 second'`);
    expect(await has(tx, "sla")).toBe(false);
    await apply(tx, `'team', 5, 'month', p_status => 'paused', p_period_end => now() + interval '1 month'`);
    expect(await has(tx, "sla")).toBe(false);
  }));
});

describe("seats", () => {
  it("count agents, managers and admins; requesters are free", () => asMany(async (tx) => {
    await acme(tx, 6); await free(tx);
    expect([await join(tx, 1, "agent"), await join(tx, 2, "manager")]).toEqual(["ok", "ok"]);
    expect(await join(tx, 3, "agent")).toMatch(/^all 3 seats are in use/);
    expect([await join(tx, 3, "requester"), await join(tx, 4, "requester")]).toEqual(["ok", "ok"]);
    expect(await attempt(tx, `update public.memberships set role = 'agent' where org_id = $1 and user_id = $2`, [ACME, person(3)])).toMatch(/^all 3 seats/);
    // between two seat roles, or down to requester: no seat needed
    expect(await attempt(tx, `update public.memberships set role = 'manager' where org_id = $1 and user_id = $2`, [ACME, person(1)])).toBe("ok");
    expect(await attempt(tx, `update public.memberships set role = 'requester' where org_id = $1 and user_id = $2`, [ACME, person(1)])).toBe("ok");
    expect(await attempt(tx, `update public.memberships set role = 'agent' where org_id = $1 and user_id = $2`, [ACME, person(3)])).toBe("ok");
    await apply(tx, `'team', 5, 'year', p_period_end => now() + interval '1 year'`);
    expect([await join(tx, 5, "agent"), await join(tx, 6, "agent")]).toEqual(["ok", "ok"]);
  }));

  it("stop growth after a downgrade without removing anyone", () => asMany(async (tx) => {
    await acme(tx, 5);
    for (const n of [1, 2, 3, 4]) expect(await join(tx, n, "agent")).toBe("ok"); // the trial doesn't count seats
    await free(tx);
    expect(await one(tx, `select count(*)::int n from public.memberships where org_id = $1`, [ACME])).toEqual({ n: 5 });
    expect(await join(tx, 5, "agent")).toMatch(/^all 3 seats/);
    expect(await attempt(tx, `update public.memberships set capacity_points = 5 where org_id = $1 and user_id = $2`, [ACME, person(1)])).toBe("ok");
  }));

  it("are checked when inviting and again when the invitation is accepted", () => asMany(async (tx, become) => {
    await acme(tx, 4); await free(tx);
    await join(tx, 1, "agent");
    await become(NEW);
    const invite = (n: number, role = "agent") => attempt(tx, `insert into public.invitations (org_id, email, role) values ($1, $2, $3)`, [ACME, `p${n}@acme.test`, role]);
    expect(await invite(2)).toBe("ok");
    expect(await invite(3)).toMatch(/^all 3 seats are in use or held by open invitations/);
    expect(await invite(4, "requester")).toBe("ok");
    await root(tx);
    await join(tx, 3, "agent"); // the last seat goes to someone else meanwhile
    const { token } = await one<{ token: string }>(tx, `select token from public.invitations where email = 'p2@acme.test'`);
    await become(person(2));
    expect(await attempt(tx, `select public.accept_invitation($1)`, [token])).toMatch(/^this workspace has no free seat: ask its admin/);
    await root(tx);
    await tx.query(`delete from public.memberships where org_id = $1 and user_id = $2`, [ACME, person(3)]);
    await become(person(2));
    expect(await attempt(tx, `select public.accept_invitation($1)`, [token])).toBe("ok"); // the link still works
  }));

  it("never block creating a workspace", async () => {
    const role = await asMany(async (tx, become) => {
      await tx.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'n@new.test', '{}')`, [NEW]);
      await become(NEW);
      const { id } = await one<{ id: string }>(tx, `select public.create_workspace('Fresh Co', 'Europe/Paris', 'it') id`);
      return one(tx, `select public.my_role($1) as role`, [id]);
    });
    expect(role).toEqual({ role: "admin" });
  });
});

describe("projects and storage", () => {
  it("limit open projects; finished ones don't count and reopening does", () => asMany(async (tx) => {
    await acme(tx); await free(tx);
    expect([await project(tx), await project(tx, "draft"), await project(tx, "done")]).toEqual(["ok", "ok", "ok"]);
    expect(await project(tx)).toMatch(/^this workspace already has 2 open projects/);
    expect(await attempt(tx, `update public.projects set status = 'in_progress' where org_id = $1 and status = 'done'`, [ACME])).toMatch(/already has 2 open projects/);
    expect(await boss(tx, () => attempt(tx, `update public.projects set status = 'done' where org_id = $1 and status = 'in_progress'`, [ACME]))).toBe("ok");
    expect(await project(tx)).toBe("ok");
  }));

  it("refuse uploads once storage is full, keep files readable, and catch the overshoot when the file is recorded", () => asMany(async (tx, become) => {
    await acme(tx);
    await free(tx);
    await project(tx);
    const { id } = await one<{ id: string }>(tx, `select id from public.projects where org_id = $1`, [ACME]);
    const path = (n: number) => `${ACME}/project/${id}/${person(n)}-f.txt`;
    const put = (n: number, size: number) => tx.query(`insert into storage.objects (bucket_id, name, owner, metadata) values ('attachments', $1, $2, $3)`, [path(n), NEW, JSON.stringify({ size, mimetype: "text/plain" })]);
    const record = (n: number) => attempt(tx, `insert into public.attachments (org_id, entity_type, entity_id, storage_path, filename, size_bytes, mime_type) values ($1, 'project', $2, $3, 'f.txt', 1, 'text/plain')`, [ACME, id, path(n)]);
    await put(1, 2 * 1024 ** 3 - 100);
    await become(NEW);
    expect(await attempt(tx, `insert into storage.objects (bucket_id, name, owner) values ('attachments', $1, $2)`, [path(2), NEW])).toBe("ok"); // 100 bytes left
    await root(tx);
    await tx.query(`delete from storage.objects where name = $1`, [path(2)]);
    await put(2, 5000); // it turned out bigger
    await become(NEW);
    expect(await record(2)).toMatch(/^this workspace has used all its file storage/);
    expect(await attempt(tx, `insert into storage.objects (bucket_id, name, owner) values ('attachments', $1, $2)`, [path(3), NEW])).toMatch(/^this workspace has used all its file storage/);
    expect((await tx.query(`select 1 from storage.objects where name = $1`, [path(1)])).rows).toHaveLength(1);
    await become(ALICE); // an outsider learns nothing about it
    expect(await one(tx, `select public.storage_has_room($1) ok`, [ACME])).toEqual({ ok: false });
  }));
});

describe("automations", () => {
  const rule = (tx: Transaction, trigger: object, actions: object[] = [{ type: "notify", to: ["managers"], message: "x" }]) =>
    one<{ id: string }>(tx, `insert into public.automation_rules (org_id, name, trigger, actions, created_by) values ($1, 'A rule', $2, $3, $4) returning id`, [ACME, JSON.stringify(trigger), JSON.stringify(actions), NEW]);
  const ticket = (tx: Transaction) => boss(tx, () => one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description) values ($1, $2, 'Printer jammed', 'Again') returning id`, [ACME, NEW]));
  const count = (tx: Transaction) => one<{ n: number }>(tx, `select public.usage_used($1, 'automation_runs')::int n`, [ACME]).then((r) => r.n);

  it("pause at the monthly limit with one notice at 80% and one at 100%, while tickets, SLA rules and core notifications go on", () => asMany(async (tx) => {
    await acme(tx);
    await tx.query(`insert into public.sla_policies (org_id, priority, first_response_minutes, resolution_minutes) values ($1, 'normal', 10, 20)`, [ACME]);
    await free(tx);
    const { id } = await rule(tx, { type: "ticket_created" });
    await tx.query(`insert into public.org_usage values ($1, 'automation_runs', public.usage_month(), $2, 398)`, [ACME, person(1)]);
    await ticket(tx);
    expect([await count(tx), await notes(tx)]).toEqual([399, []]);
    await ticket(tx); await ticket(tx);
    expect(await notes(tx)).toEqual(["Automation runs: 80% used this month"]);
    await tx.query(`update public.org_usage set used = 499 where org_id = $1`, [ACME]);
    await ticket(tx);
    expect(await count(tx)).toBe(500);
    const last = await ticket(tx); // saved and routed as usual, the rule stays quiet
    expect(await count(tx)).toBe(500);
    expect(await one(tx, `select count(*)::int n from public.automation_runs where rule_id = $1`, [id])).toEqual({ n: 4 });
    expect(await notes(tx)).toHaveLength(2);
    expect(await notes(tx)).toEqual(expect.arrayContaining(["Automation runs: 80% used this month", "Automation runs used up for this month"]));
    expect(await one(tx, `select count(*)::int n from public.notifications where org_id = $1 and type = 'ticket_created' and entity_id = $2`, [ACME, last.id])).toEqual({ n: 1 });

    // the sweep: SLA rules still run, the others wait and are picked up after an upgrade
    const sla = await rule(tx, { type: "ticket_sla_breached" }), idle = await rule(tx, { type: "ticket_idle", hours: 1 });
    await tx.query(`update public.tickets set created_at = now() - interval '3 hours', resolution_due = now() - interval '1 hour' where id = $1`, [last.id]);
    const ran = (r: string) => one<{ n: number }>(tx, `select count(*)::int n from public.automation_runs where rule_id = $1 and entity_id = $2`, [r, last.id]).then((x) => x.n);
    await tx.query(`select public.run_automations()`);
    expect([await ran(sla.id), await ran(idle.id)]).toEqual([1, 0]);
    await apply(tx, `'team', 3, 'month', p_period_end => now() + interval '1 month'`);
    await tx.query(`select public.run_automations()`);
    expect([await ran(sla.id), await ran(idle.id)]).toEqual([1, 1]);
  }));

  it("tell the admins when a downgrade alone puts the workspace over", () => asMany(async (tx) => {
    await acme(tx);
    await rule(tx, { type: "ticket_created" });
    await tx.query(`insert into public.org_usage values ($1, 'automation_runs', public.usage_month(), $2, 3000)`, [ACME, person(1)]);
    await ticket(tx);
    expect(await notes(tx)).toEqual([]);
    await free(tx);
    await ticket(tx); await ticket(tx);
    expect(await notes(tx)).toEqual(["Automation runs used up for this month"]);
  }));

  it("don't count a rule whose conditions don't match", () => asMany(async (tx) => {
    await acme(tx);
    await tx.query(`insert into public.automation_rules (org_id, name, trigger, conditions, actions, created_by) values
      ($1, 'A rule', '{"type":"ticket_created"}', '[{"field":"priority","op":"is","value":["critical"]}]', '[{"type":"escalate"}]', $2)`, [ACME, NEW]);
    await ticket(tx);
    expect(await count(tx)).toBe(0);
  }));
});

describe("feature gates", () => {
  it("lock changes to SLA targets and Autopilot, and leave what is set in place", () => asMany(async (tx, become) => {
    await acme(tx);
    await tx.query(`insert into public.sla_policies (org_id, priority, first_response_minutes, resolution_minutes) values ($1, 'normal', 10, 20)`, [ACME]);
    await become(NEW);
    expect(await attempt(tx, `insert into public.autopilot_settings (org_id, mode, min_confidence) values ($1, 'auto_reply', 0.8)`, [ACME])).toBe("ok");
    expect(await attempt(tx, `update public.sla_policies set resolution_minutes = 30 where org_id = $1`, [ACME])).toBe("ok");
    await root(tx); await free(tx); await become(NEW);
    expect(await attempt(tx, `update public.sla_policies set resolution_minutes = 40 where org_id = $1`, [ACME])).toMatch(/^changing SLA targets is part of the Team plan/);
    expect(await attempt(tx, `update public.autopilot_settings set mode = 'suggest' where org_id = $1`, [ACME])).toMatch(/^Autopilot is part of the Team plan/);
    expect(await attempt(tx, `update public.autopilot_settings set mode = 'off' where org_id = $1`, [ACME])).toBe("ok");
    expect(await one(tx, `select resolution_minutes from public.sla_policies where org_id = $1`, [ACME])).toEqual({ resolution_minutes: 30 });
    expect(await one(tx, `select public.plan_features($1) f`, [ACME])).toEqual({ f: ["portal"] });
    expect(await one(tx, `select public.plan_features($1) f`, [ORG])).toEqual({ f: null });
  }));

  it("keep recording the audit log: earlier entries stay readable, later ones appear after an upgrade", () => asMany(async (tx, become) => {
    await acme(tx);
    await tx.query(`delete from public.audit_log where org_id = $1`, [ACME]);
    const log = (at: string) => tx.query(`insert into public.audit_log (org_id, action, entity, entity_id, created_at) values ($1, 'update', 'x', '1', now() ${at})`, [ACME]);
    await log("- interval '3 days'"); await log("- interval '1 hour'");
    const seen = async () => { await become(NEW); const n = (await tx.query(`select 1 from public.audit_log where org_id = $1 and entity = 'x'`, [ACME])).rows.length; await root(tx); return n; };
    expect(await seen()).toBe(2);
    await set(tx, `trial_ends_at = now() - interval '1 day'`);
    expect(await seen()).toBe(1);
    await apply(tx, `'team', 3, 'month', p_period_end => now() + interval '1 month'`); // a plan without it: still up to the end of the trial
    expect(await seen()).toBe(1);
    await apply(tx, `'business', 3, 'month', p_period_end => now() + interval '1 month'`);
    expect(await seen()).toBe(2);
    await apply(tx, `'free'`); // a later downgrade hides nothing that was visible
    expect(await seen()).toBe(2);
    await become(KARIM);
    expect((await tx.query(`select 1 from public.audit_log`)).rows).toHaveLength(0);
  }));
});

describe("AI per workspace", () => {
  type Q = { allowed: boolean; reason: string | null; retry_after_s: number };
  const ask = (tx: Transaction, user: string | null, org: string | null, kind = "ai") => one<{ q: Q }>(tx, `select public.consume_quota($1, $2, 1, $3) q`, [user, kind, org]).then((r) => r.q);
  const used = (tx: Transaction, org = ACME) => one<{ n: number }>(tx, `select public.usage_used($1, 'ai_actions')::int n`, [org]).then((r) => r.n);

  it("stops at the month's allowance for that workspace only, and never charges a refused call", () => asMany(async (tx) => {
    await acme(tx); await free(tx);
    await tx.query(`insert into public.org_usage values ($1, 'ai_actions', public.usage_month(), $2, 99)`, [ACME, person(1)]);
    expect(await ask(tx, NEW, ACME)).toMatchObject({ allowed: true });
    const no = await ask(tx, NEW, ACME, "copilot");
    expect(no).toMatchObject({ allowed: false, reason: "org_month" });
    expect(no.retry_after_s).toBeGreaterThan(0);
    expect(await used(tx)).toBe(100);
    expect(await ask(tx, null, ACME)).toMatchObject({ allowed: false, reason: "org_month" }); // the app's own AI too
    expect(await ask(tx, KARIM, ORG)).toMatchObject({ allowed: true });
    expect(await notes(tx)).toEqual(["AI actions used up for this month"]);
    await apply(tx, `'team', 2, 'month', p_period_end => now() + interval '1 month'`);
    expect(await limitOf(tx, "ai_actions")).toBe(400);
    expect(await ask(tx, NEW, ACME)).toMatchObject({ allowed: true });
  }));

  it("respects the admins' cap, and 0 switches AI off without a notice", () => asMany(async (tx, become) => {
    await acme(tx);
    await become(NEW);
    await tx.query(`update public.subscriptions set ai_cap = 1 where org_id = $1`, [ACME]);
    await root(tx);
    expect([(await ask(tx, null, ACME)).allowed, (await ask(tx, null, ACME)).allowed]).toEqual([true, false]);
    await set(tx, "ai_cap = 0"); await tx.query(`delete from public.usage_notices`); await tx.query(`delete from public.notifications where user_id = $1`, [NEW]);
    expect(await ask(tx, NEW, ACME)).toMatchObject({ reason: "org_month" });
    expect(await notes(tx)).toEqual([]);
    await set(tx, "ai_cap = 1000000"); // a cap can only lower what the plan includes
    expect(await limitOf(tx, "ai_actions")).toBe(600);
  }));

  it("caps one workspace per day so it can't spend everyone's budget", () => asMany(async (tx) => {
    await acme(tx);
    await tx.query(`update public.quota_limits set org_per_day = 1 where kind = 'ai'`);
    expect(await ask(tx, null, ACME)).toMatchObject({ allowed: true });
    expect(await ask(tx, NEW, ACME)).toMatchObject({ allowed: false, reason: "org_day" });
    expect(await used(tx)).toBe(1);
    expect(await ask(tx, KARIM, ORG)).toMatchObject({ allowed: true });
  }));

  it("refuses to spend a workspace the person isn't in", () => asMany(async (tx) => {
    await acme(tx); await root(tx);
    expect(await ask(tx, KARIM, ACME)).toMatchObject({ allowed: false, reason: "org" });
    expect(await used(tx)).toBe(0);
    await fails(ask(tx, null, null), /Invalid quota request/);
  }));
});

describe("who can see and change billing", () => {
  it("only admins read the plan, usage and requests of their own workspace", () => asMany(async (tx, become) => {
    await acme(tx); await root(tx);
    await tx.query(`insert into public.org_usage values ($1, 'ai_actions', public.usage_month(), $2, 5)`, [ORG, KARIM]);
    const see = async () => {
      const out: number[] = [];
      for (const t of ["subscriptions", "org_usage", "billing_requests"]) out.push((await tx.query(`select org_id from public.${t} where org_id = $1`, [ORG])).rows.length);
      return out;
    };
    await become(NADIA);
    expect(await attempt(tx, `insert into public.billing_requests (org_id, plan, seats, period) values ($1, 'enterprise', 50, 'year')`, [ORG])).toBe("ok");
    expect(await see()).toEqual([1, 1, 1]);
    expect((await one<{ o: Record<string, unknown> }>(tx, `select public.billing_overview($1) o`, [ORG])).o).toMatchObject({
      plan: "business", status: "active", seats: null, ends_at: null, ai_cap: null,
      usage: { ai_actions: { used: 5 }, seats: { limit: null }, storage_bytes: { limit: 107374182400 } },
      request: { plan: "enterprise", seats: 50, quoted_cents: 2340000 },
    });
    for (const who of [NEW, LEILA, KARIM, ALICE]) { // another workspace's admin, a manager, an agent, a requester
      await become(who);
      expect(await see()).toEqual([0, 0, 0]);
      expect(await attempt(tx, `select public.billing_overview($1)`, [ORG])).toMatch(/only admins can see/);
      expect(await attempt(tx, `update public.subscriptions set ai_cap = 0 where org_id = $1`, [ORG])).toBe("nothing");
      expect(await attempt(tx, `insert into public.billing_requests (org_id, plan, seats, period) values ($1, 'team', 9, 'year')`, [ORG])).toMatch(/row-level security/);
    }
  }));

  it("nobody can give themselves a plan, usage or the provider's ids", () => as(NADIA, async (tx) => {
    for (const sql of [`update public.subscriptions set plan = 'enterprise'`, `update public.subscriptions set seats = 99`, `update public.subscriptions set trial_ends_at = now() + interval '9 years'`,
      `insert into public.subscriptions (org_id) values ('${ACME}')`, `delete from public.subscriptions`, `select provider_customer_id from public.subscriptions`,
      `delete from public.org_usage`, `update public.org_usage set used = 0`, `select * from public.plans`, `select * from public.billing_events`,
      `select public.apply_subscription('${ORG}', 'enterprise', 99)`, `select public.consume_quota('${NADIA}', 'ai', 1, '${ORG}')`, `select public.org_limit('${ORG}', 'seats')`,
      `select public.usage_add('${ORG}', 'automation_runs')`]) expect(await attempt(tx, sql), sql).toMatch(/permission denied/);
  }));

  it("a request is quoted by the database, one at a time, for at least the people who hold a seat", () => asMany(async (tx, become) => {
    await acme(tx, 2); await join(tx, 1, "agent");
    await become(NEW);
    const request = (plan: string, seats: number, period: string) => attempt(tx, `insert into public.billing_requests (org_id, plan, seats, period) values ($1, $2, $3, $4)`, [ACME, plan, seats, period]);
    expect(await request("team", 1, "month")).toMatch(/^2 people hold a seat/);
    expect(await request("enterprise", 2, "month")).toMatch(/billed once a year/);
    expect(await request("free", 2, "month")).toMatch(/check constraint/);
    expect(await request("team", 3, "year")).toBe("ok");
    expect(await one(tx, `select quoted_cents, created_by, status from public.billing_requests`)).toEqual({ quoted_cents: 43200, created_by: NEW, status: "open" });
    expect(await request("business", 3, "year")).toMatch(/billing_requests_open/);
    expect(await attempt(tx, `update public.billing_requests set status = 'applied'`)).toMatch(/only an open request can be cancelled/);
    expect(await attempt(tx, `update public.billing_requests set status = 'cancelled'`)).toBe("ok");
    expect(await request("business", 3, "year")).toBe("ok");
    await root(tx);
    await apply(tx, `'business', 3, 'year', p_period_end => now() + interval '1 year'`);
    expect(await one(tx, `select count(*) filter (where status = 'applied')::int applied, count(*) filter (where closed_at is null)::int open from public.billing_requests`)).toEqual({ applied: 1, open: 0 });
    expect(await notes(tx)).toEqual(["Your workspace is on the Business plan"]);
  }));

  it("cancelling by hand is reversible, and off limits when Stripe bills the plan", () => asMany(async (tx, become) => {
    await acme(tx);
    const cancel = (v: boolean) => attempt(tx, `update public.subscriptions set cancel_at_period_end = $2 where org_id = $1`, [ACME, v]);
    await become(NEW);
    expect(await cancel(true)).toMatch(/there is no running plan to cancel/); // a trial ends by itself
    await root(tx); await apply(tx, `'team', 2, 'year', p_period_end => now() + interval '1 year'`); await become(NEW);
    expect([await cancel(true), await cancel(false)]).toEqual(["ok", "ok"]);
    await root(tx); await apply(tx, `'team', 2, 'year', p_period_end => now() + interval '1 year', p_customer => 'cus_1', p_subscription => 'sub_1'`); await become(NEW);
    expect(await cancel(true)).toMatch(/paid through Stripe/);
    expect(await one(tx, `select count(*)::int n from public.audit_log where org_id = $1 and entity = 'subscriptions' and after::text like '%cus_1%'`, [ACME])).toEqual({ n: 0 });
  }));
});

describe("apply_subscription", () => {
  it("ignores an older state and a second subscription, and ends cleanly", () => asMany(async (tx) => {
    await acme(tx);
    const end = `p_period_end => now() + interval '1 month'`;
    expect(await apply(tx, `'team', 3, 'month', ${end}, p_customer => 'cus_1', p_subscription => 'sub_1'`)).toBe("applied");
    expect(await apply(tx, `'free', p_subscription => 'sub_1', p_as_of => now() - interval '1 hour'`)).toBe("stale");
    expect(await apply(tx, `'business', 9, 'month', ${end}, p_subscription => 'sub_2'`)).toBe("duplicate");
    expect(await apply(tx, `'free', p_subscription => 'sub_2'`)).toBe("duplicate"); // the second one ending changes nothing
    expect(await apply(tx, `'enterprise', 9, 'year'`)).toBe("duplicate"); // nor does a change by hand while Stripe bills
    expect(await apply(tx, `null, 4, 'month', ${end}, p_subscription => 'sub_1'`)).toBe("applied"); // unknown price: keep the plan
    expect(await one(tx, `select plan, seats, provider from public.subscriptions where org_id = $1`, [ACME])).toEqual({ plan: "team", seats: 4, provider: "stripe" });
    expect(await apply(tx, `'free', p_subscription => 'sub_1'`)).toBe("applied");
    expect(await one(tx, `select plan, status, seats, provider, provider_customer_id c, provider_subscription_id s from public.subscriptions where org_id = $1`, [ACME]))
      .toEqual({ plan: "free", status: "active", seats: null, provider: null, c: "cus_1", s: null });
    await fails(apply(tx, `null, 4, 'month', p_subscription => 'sub_9'`), /A new subscription needs a plan/);
  }));

  it("warns the admins once when a payment fails", () => asMany(async (tx) => {
    await acme(tx);
    const state = (s: string) => apply(tx, `'team', 3, 'month', p_status => '${s}', p_period_end => now() + interval '1 month', p_subscription => 'sub_1'`);
    await state("active"); await state("past_due");
    await set(tx, `past_due_at = now() - interval '5 days'`);
    await state("past_due"); // a retry failed: the 14 days don't start again
    expect(await one(tx, `select round(extract(epoch from now() - past_due_at) / 86400)::int d from public.subscriptions where org_id = $1`, [ACME])).toEqual({ d: 5 });
    expect((await notes(tx)).filter((x) => x.startsWith("Payment failed"))).toHaveLength(1);
    await state("active");
    expect(await one(tx, `select past_due_at from public.subscriptions where org_id = $1`, [ACME])).toEqual({ past_due_at: null });
  }));

  it("hands each provider event out until it is marked done", () => asRole("service_role", null, async (tx) => {
    const begin = () => one<{ at: string | null }>(tx, `select public.billing_event_begin('evt_1', 'invoice.paid') at`).then((r) => r.at);
    expect(await begin()).not.toBeNull();
    expect(await begin()).not.toBeNull(); // the first attempt died: Stripe's retry gets through
    await tx.query(`update public.billing_events set processed_at = now() where id = 'evt_1'`);
    expect(await begin()).toBeNull();
    expect((await tx.query(`select 1 from public.billing_events`)).rows).toHaveLength(1);
  }));
});

it("deleting a workspace takes its billing rows with it", () => asMany(async (tx) => {
  await acme(tx);
  await tx.query(`insert into public.org_usage values ($1, 'ai_actions', public.usage_month(), $2, 5)`, [ACME, NEW]);
  await tx.query(`delete from public.organizations where id = $1`, [ACME]);
  expect(await one(tx, `select (select count(*) from public.subscriptions where org_id = $1)::int s, (select count(*) from public.org_usage where org_id = $1)::int u`, [ACME])).toEqual({ s: 0, u: 0 });
}));
