/** Super admins, module switches, suspension and the 11-person trial, in Postgres. Harness: src/test/db.ts. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { TRIAL_PEOPLE } from "../../web/src/features/billing/plans";
import { KARIM, NADIA, ORG, bootDb, db, fails, one } from "./test/db";

const BOSS = "10000000-0000-4000-a000-0000000000e1", CEO = "10000000-0000-4000-a000-0000000000e2", ACME = "00000000-0000-4000-a000-0000000000e3";
const person = (n: number) => `10000000-0000-4000-a000-0000000002${String(n).padStart(2, "0")}`, sid = (u: string) => u.replace(/^1/, "9");
const AUTH = `
  create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid not null, created_at timestamptz default now(), updated_at timestamptz,
    refreshed_at timestamp, not_after timestamptz, aal text, user_agent text, ip inet);
  create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid not null, status text not null);
  create table auth.mfa_amr_claims (id uuid primary key default gen_random_uuid(), session_id uuid references auth.sessions on delete cascade, updated_at timestamptz default now(), authentication_method text);
  select public.security_attach();`;
beforeAll(async () => { await bootDb(); await db.exec(AUTH); }, 120_000);

type Be = (uid: string, aal?: "aal1" | "aal2" | null) => Promise<void>;
/** BOSS is the super admin and belongs to no workspace; CEO is the admin of Acme, on a fresh trial. `sudo` is the database owner. */
async function world(fn: (tx: Transaction, be: Be, sudo: () => Promise<void>) => Promise<void>) {
  await db.transaction(async (tx) => {
    const claims = (c: object) => tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(c)]);
    const sudo = async () => { await tx.exec("reset role"); await claims({}); };
    const be: Be = async (uid, aal = "aal1") => {
      await sudo();
      if (aal) await tx.query("insert into auth.sessions (id, user_id, aal) values ($1, $2, $3) on conflict (id) do update set aal = excluded.aal", [sid(uid), uid, aal]);
      await claims({ sub: uid, role: "authenticated", ...(aal && { aal, session_id: sid(uid) }) });
      await tx.exec("set local role authenticated");
    };
    for (const [id, email] of [[BOSS, "boss@projectflow.test"], [CEO, "ceo@acme.test"]]) await tx.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{"full_name": "Someone"}')`, [id, email]);
    await tx.query("insert into public.platform_admins values ($1)", [BOSS]);
    await tx.query("insert into public.organizations (id, name, slug) values ($1, 'Acme', 'acme')", [ACME]);
    await tx.query("insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')", [ACME, CEO]);
    await fn(tx, be, sudo);
    await tx.rollback();
  }).catch((e) => { if (!String(e).includes("rollback")) throw e; });
}
async function refused(tx: Transaction, sql: string, msg: RegExp, params: unknown[] = []) {
  await tx.exec("savepoint s"); await fails(tx.query(sql, params), msg); await tx.exec("rollback to savepoint s");
}
const count = async (tx: Transaction, from: string) => Number((await one<{ n: number }>(tx, `select count(*) n from ${from}`)).n);
const CALLS = ["platform_companies()", `platform_company('${ACME}')`, `platform_set_plan('${ACME}', 'team', 5)`, `platform_set_trial('${ACME}', now() + interval '3 days', 5)`,
  `platform_set_modules('${ACME}', '{kb}')`, `platform_suspend('${ACME}', true)`];

describe("super admins", () => {
  it("are the only ones let in, and only with two-step verification", () => world(async (tx, be) => {
    for (const who of [CEO, NADIA]) {
      await be(who, "aal2");
      expect((await one<{ r: string | null }>(tx, "select public.platform_me() r")).r).toBeNull();
      for (const c of CALLS) await refused(tx, `select public.${c}`, /not allowed/);
      await refused(tx, "select * from public.platform_admins", /permission denied/);
      await refused(tx, "select * from public.platform_log", /permission denied/);
    }
    for (const aal of ["aal1", null] as const) { // a password alone, or an API key
      await be(BOSS, aal);
      expect((await one<{ r: string }>(tx, "select public.platform_me() r")).r).toBe("setup");
      for (const c of CALLS) await refused(tx, `select public.${c}`, /two-step verification/);
    }
    await be(BOSS, "aal2");
    expect((await one<{ r: string }>(tx, "select public.platform_me() r")).r).toBe("ok");
    for (const c of CALLS) await tx.query(`select public.${c}`);
    await refused(tx, "select public.platform_begin($1)", /permission denied/, [ACME]);
  }));

  it("see accounts, never content", () => world(async (tx, be) => {
    await be(BOSS, "aal2");
    for (const t of ["organizations", "memberships", "tickets", "ticket_comments", "tasks", "projects", "kb_articles", "attachments", "audit_log", "contacts"]) expect(await count(tx, `public.${t}`), t).toBe(0);
    const { rows } = await tx.query<Record<string, unknown>>("select * from public.platform_companies('ceo@acme')");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "Acme", plan: "business", status: "trialing", people: 1, people_cap: 11, modules_off: [], admins: [{ email: "ceo@acme.test" }] });
    expect(await count(tx, "public.platform_companies('%')")).toBe(0); // text, not a pattern
    expect(await count(tx, "public.platform_companies()")).toBe(2);
  }));

  it("change plans and trials, and every change is written down", () => world(async (tx, be, sudo) => {
    const sub = async () => { await sudo(); const r = await one(tx, "select plan, status, seats, people_cap, cancel_at_period_end ends, (select key from public.org_plan(org_id)) now from public.subscriptions where org_id = $1", [ACME]); await be(BOSS, "aal2"); return r; };
    await be(BOSS, "aal2");
    await refused(tx, "select public.platform_set_plan($1, 'team', 0)", /number of seats/, [ACME]);
    await refused(tx, "select public.platform_set_plan($1, 'gold', 2)", /unknown plan/, [ACME]);
    await refused(tx, "select public.platform_set_plan($1, 'team', 2, now() - interval '1 day')", /future/, [ACME]);
    await tx.query("select public.platform_set_plan($1, 'team', 5, now() + interval '30 days')", [ACME]);
    expect(await sub()).toMatchObject({ plan: "team", status: "active", seats: 5, ends: true, now: "team" });
    await tx.query("select public.platform_set_trial($1, now() + interval '30 days', 25)", [ACME]);
    expect(await sub()).toMatchObject({ plan: "business", status: "trialing", seats: null, people_cap: 25, ends: false, now: "business" });
    await tx.query("select public.platform_set_plan($1, 'free')", [ACME]);
    expect(await sub()).toMatchObject({ plan: "free", now: "free" });
    const { r } = await one<{ r: { log: { action: string; detail: object }[] } }>(tx, "select public.platform_company($1) r", [ACME]);
    expect(r.log.map((l) => l.action)).toEqual(["plan", "trial", "plan"]);
    expect(r.log[0]!.detail).toEqual({ plan: "free" });
    await sudo();
    await tx.query("update public.subscriptions set provider = 'stripe' where org_id = $1", [ACME]);
    expect(await count(tx, `public.audit_log where org_id = '${ACME}' and entity = 'subscriptions' and actor_id = '${BOSS}'`)).toBe(0); // not one of its people
    await be(BOSS, "aal2");
    await refused(tx, "select public.platform_set_plan($1, 'free')", /Stripe/, [ACME]);
    await refused(tx, "select public.platform_set_trial($1, now() + interval '3 days', 11)", /Stripe/, [ACME]);
  }));

  it("can't be replaced by the workspace's own admin", () => world(async (tx, be) => {
    await be(CEO);
    for (const set of ["modules_off = '{}'", "suspended_at = null", "suspended_reason = null"]) await refused(tx, `update public.organizations set ${set}`, /permission denied/);
    await refused(tx, "update public.subscriptions set people_cap = 500", /permission denied/);
  }));
});

describe("modules", () => {
  const off = async (tx: Transaction, be: Be, list: string) => { await be(BOSS, "aal2"); await tx.query("select public.platform_set_modules($1, $2::text[])", [ORG, list]); };
  it("are out of reach when off, and come back whole", () => world(async (tx, be, sudo) => {
    await be(NADIA);
    const tables = ["kb_articles", "time_entries", "automation_rules"], before = await Promise.all(tables.map((t) => count(tx, `public.${t}`)));
    expect(before.every((n) => n > 0)).toBe(true);
    await off(tx, be, "{kb,time,reports,portal,automations,ai,email,integrations,import}");
    await be(NADIA);
    for (const t of tables) expect(await count(tx, `public.${t}`), t).toBe(0);
    expect(await count(tx, "public.tickets")).toBeGreaterThan(0);
    await refused(tx, "insert into public.kb_categories (org_id, name) values ($1, 'New')", /row-level security/, [ORG]);
    await refused(tx, "select * from public.report_desk($1, current_date - 7, current_date)", /switched off/, [ORG]);
    await refused(tx, "select public.create_api_key($1, 'x', '{read}', null)", /plan does not include the API/, [ORG]);
    await sudo();
    const has = await one<Record<string, unknown>>(tx, `select public.org_has($1, 'portal') portal, public.org_has($1, 'webhooks') webhooks, public.org_has($1, 'import') import, public.org_has($1, 'autopilot') autopilot,
      public.org_has($1, 'sla') sla, public.org_limit($1, 'ai_actions')::int ai, public.automation_paused($1) paused`, [ORG]);
    expect(has).toEqual({ portal: false, webhooks: false, import: false, autopilot: false, sla: true, ai: 0, paused: true });
    await off(tx, be, "{}");
    await be(NADIA);
    expect(await Promise.all(tables.map((t) => count(tx, `public.${t}`)))).toEqual(before);
  }));
  it("are switched for one company, and only by a known name", () => world(async (tx, be, sudo) => {
    await be(BOSS, "aal2");
    await tx.query("select public.platform_set_modules($1, '{kb}')", [ACME]);
    await refused(tx, "select public.platform_set_modules($1, '{tickets}')", /violates check/, [ACME]);
    await be(NADIA);
    expect(await count(tx, "public.kb_articles")).toBeGreaterThan(0);
    await sudo();
    const mail = (org: string, ticket: string | null) => tx.query("insert into public.mail_inbound (org_id, provider_id, from_email, ticket_id) values ($1, gen_random_uuid()::text, 'a@b.test', $2) returning id", [org, ticket]).then((r) => r.rows.length);
    const t = await one<{ id: string }>(tx, "select id from public.tickets where org_id = $1 limit 1", [ORG]);
    expect(await mail(ORG, null)).toBe(1);
    await off(tx, be, "{email}"); await sudo();
    expect([await mail(ORG, null), await mail(ORG, t.id)]).toEqual([0, 1]);
  }));
});

describe("suspension", () => {
  it("closes the workspace to everyone and to jobs, and reopening gives it back", () => world(async (tx, be, sudo) => {
    await be(KARIM); const before = await count(tx, "public.tickets");
    await be(BOSS, "aal2"); await tx.query("select public.platform_suspend($1, true, ' Unpaid ')", [ORG]);
    for (const aal of ["aal1", null] as const) { // signed in, or an API key acting as this person
      await be(KARIM, aal);
      for (const t of ["tickets", "tasks", "memberships", "organizations", "ticket_comments", "kb_articles"]) expect(await count(tx, `public.${t}`), t).toBe(0);
      await refused(tx, "select public.set_availability($1, 'away')", /is suspended/, [ORG]);
    }
    expect((await tx.query("select * from public.my_suspended_workspaces()")).rows).toEqual([{ name: expect.any(String), reason: "Unpaid" }]);
    await sudo();
    expect((await tx.query("update public.tickets set title = title where org_id = $1", [ORG])).affectedRows).toBe(0); // a job skips it
    await tx.query("update public.subscriptions set seats = 40 where org_id = $1", [ORG]); // Stripe still gets through
    await be(BOSS, "aal2");
    await tx.query("select public.platform_set_plan($1, 'business', 50)", [ORG]); // and so does the operator
    await tx.query("select public.platform_suspend($1, false)", [ORG]);
    await be(KARIM);
    expect(await count(tx, "public.tickets")).toBe(before);
    expect((await tx.query("select * from public.my_suspended_workspaces()")).rows).toEqual([]);
  }));
});

describe("the trial's people limit", () => {
  const add = (tx: Transaction, n: number, role = "requester") => tx.query("insert into public.memberships (org_id, user_id, role) values ($1, $2, $3)", [ACME, person(n), role]);
  const invite = "insert into public.invitations (org_id, email, role) values ($1, $2, 'requester')";
  const people = async (tx: Transaction) => { for (let i = 1; i <= 12; i++) await tx.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{"full_name": "P"}')`, [person(i), `p${i}@acme.test`]); };

  it("is the admin and 10 others, requesters and open invitations included", () => world(async (tx, be, sudo) => {
    expect(TRIAL_PEOPLE).toBe(11);
    await sudo(); await people(tx);
    for (let i = 1; i <= 9; i++) await add(tx, i, i % 2 ? "requester" : "agent"); // 10 with the admin
    await be(CEO);
    await tx.query(invite, [ACME, "last@acme.test"]);
    await refused(tx, invite, /limited to 11 people/, [ACME, "onemore@acme.test"]);
    await sudo();
    await add(tx, 10); // 11
    await refused(tx, "insert into public.memberships (org_id, user_id, role) values ($1, $2, 'requester')", /limited to 11 people/, [ACME, person(11)]);
    await tx.query("update public.memberships set role = 'manager' where org_id = $1 and user_id = $2", [ACME, person(1)]); // a role change is not a new person
  }));
  it("goes with a plan, moves with the super admin, and never touches older workspaces", () => world(async (tx, be, sudo) => {
    await sudo(); await people(tx);
    expect((await one(tx, "select public.people_limit($1) n", [ORG])).n).toBeNull();
    for (let i = 1; i <= 10; i++) await add(tx, i);
    await be(BOSS, "aal2"); await tx.query("select public.platform_set_trial($1, now() + interval '5 days', 12)", [ACME]);
    await sudo(); await add(tx, 11);
    await refused(tx, "insert into public.memberships (org_id, user_id, role) values ($1, $2, 'requester')", /limited to 12 people/, [ACME, person(12)]);
    await be(BOSS, "aal2"); await tx.query("select public.platform_set_plan($1, 'team', 3)", [ACME]);
    await sudo(); await add(tx, 12);
  }));
});
