/** AI Autopilot database rules: settings, runs, retrieval of similar resolved tickets, auto send. Harness: src/test/db.ts. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, ORG, SAMI, as, asMany, asRole, bootDb, one } from "./test/db";

beforeAll(bootDb, 120_000);

const OTHER = "00000000-0000-4000-a000-0000000000c3", BOB = "10000000-0000-4000-a000-0000000000c3";
const count = (tx: Transaction, sql: string, p: unknown[] = []) => one<{ n: number }>(tx, `select count(*)::int n from (${sql}) x`, p).then((r) => r.n);
async function attempt(tx: Transaction, sql: string, params: unknown[] = []) {
  await tx.exec("savepoint s");
  try { await tx.query(sql, params); await tx.exec("release savepoint s"); return "ok"; }
  catch (e) { await tx.exec("rollback to savepoint s"); return String(e); }
}
async function secondOrg(tx: Transaction) {
  await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Delta', 'delta-autopilot')`, [OTHER]);
  await tx.query(`insert into auth.users (id, email) values ($1, 'bob@delta.test')`, [BOB]);
  await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [OTHER, BOB]);
}
/** An open ticket of Alice's in the demo org, and a drafted run on it written the way the API does (service role). */
async function seedRun(tx: Transaction) {
  const t = await one<{ id: string; assignee_id: string | null }>(tx,
    `select id, assignee_id from public.tickets where org_id = $1 and requester_id = $2 and status in ('assigned', 'in_progress') order by created_at limit 1`, [ORG, ALICE]);
  // org_id is taken from the ticket, whatever the writer passes
  const run = await one<{ id: string; org_id: string }>(tx, `insert into public.autopilot_runs (ticket_id, org_id, draft, sources, confidence, engine)
    values ($1, gen_random_uuid(), 'Restart the VPN client and sign in again.', '[]', 0.9, 'ai') returning id, org_id`, [t.id]);
  return { ticket: t, run };
}

describe("autopilot runs", () => {
  it("are visible to the org's staff only, and to no other org", () => asMany(async (tx, become) => {
    await secondOrg(tx);
    const { run } = await seedRun(tx);
    expect(run.org_id).toBe(ORG);
    for (const u of [KARIM, LEILA, NADIA]) { await become(u); expect(await count(tx, `select 1 from public.autopilot_runs where id = $1`, [run.id])).toBe(1); }
    for (const u of [ALICE, SAMI, BOB]) { await become(u); expect(await count(tx, `select 1 from public.autopilot_runs where id = $1`, [run.id])).toBe(0); }
  }));

  it("can't be written by signed-in users, staff included", () => asMany(async (tx, become) => {
    const { ticket, run } = await seedRun(tx);
    for (const u of [KARIM, LEILA, ALICE]) {
      await become(u);
      expect(await attempt(tx, `insert into public.autopilot_runs (ticket_id, org_id, draft, confidence, engine) values ($1, $2, 'forged', 1, 'ai')`, [ticket.id, ORG])).toMatch(/permission denied/);
      expect(await attempt(tx, `update public.autopilot_runs set outcome = 'sent' where id = $1`, [run.id])).toMatch(/permission denied/);
      expect(await attempt(tx, `delete from public.autopilot_runs where id = $1`, [run.id])).toMatch(/permission denied/);
    }
  }));
});

describe("autopilot settings", () => {
  it("are read and changed by leads only; updated_by is stamped", () => asMany(async (tx, become) => {
    await become(LEILA);
    await tx.query(`insert into public.autopilot_settings (org_id, mode, min_confidence) values ($1, 'auto_reply', 0.85)`, [ORG]);
    expect(await one(tx, `select mode, updated_by from public.autopilot_settings where org_id = $1`, [ORG])).toEqual({ mode: "auto_reply", updated_by: LEILA });
    await become(NADIA);
    await tx.query(`update public.autopilot_settings set min_confidence = 0.9 where org_id = $1`, [ORG]);
    expect(await one(tx, `select updated_by from public.autopilot_settings where org_id = $1`, [ORG])).toEqual({ updated_by: NADIA });
    expect(await attempt(tx, `update public.autopilot_settings set min_confidence = 0.2 where org_id = $1`, [ORG])).toMatch(/check constraint/);
    expect(await attempt(tx, `update public.autopilot_settings set updated_by = $2 where org_id = $1`, [ORG, KARIM])).toMatch(/permission denied/);
    for (const u of [KARIM, ALICE]) {
      await become(u);
      expect(await count(tx, `select 1 from public.autopilot_settings`)).toBe(0);
      expect((await tx.query(`update public.autopilot_settings set mode = 'off' where org_id = $1`, [ORG])).affectedRows).toBe(0);
    }
  }));

  it("keep another org's lead out", () => asMany(async (tx, become) => {
    await secondOrg(tx);
    await become(LEILA);
    await tx.query(`insert into public.autopilot_settings (org_id) values ($1)`, [ORG]);
    await become(BOB);
    expect(await count(tx, `select 1 from public.autopilot_settings where org_id = $1`, [ORG])).toBe(0);
    expect(await attempt(tx, `insert into public.autopilot_settings (org_id, mode) values ($1, 'off')`, [ORG])).toMatch(/row-level security/);
    expect((await tx.query(`update public.autopilot_settings set mode = 'off' where org_id = $1`, [ORG])).affectedRows).toBe(0);
  }));
});

describe("autopilot_similar", () => {
  it("finds up to 5 resolved tickets of the same org, each with its last public staff reply", () => asMany(async (tx, become) => {
    const t = await one<{ id: string }>(tx, `select id from public.tickets where org_id = $1 and status in ('assigned', 'in_progress') order by created_at limit 1`, [ORG]);
    // the demo history has no replies: give closed tickets one public staff reply, and one internal note that must never surface
    await tx.query(`insert into public.ticket_comments (ticket_id, author_id, body, is_internal)
      select id, $1::uuid, 'Fixed: ' || title, false from public.tickets where status = 'closed'
      union all select id, $1::uuid, 'SECRET note', true from public.tickets where status = 'closed'`, [KARIM]);
    await become(KARIM);
    const rows = (await tx.query<{ id: string; resolution: string }>(`select * from public.autopilot_similar($1)`, [t.id])).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(5);
    expect(rows.map((r) => r.id)).not.toContain(t.id);
    expect(await count(tx, `select 1 from public.tickets where id = any($1) and (org_id <> $2 or status not in ('resolved', 'closed'))`, [rows.map((r) => r.id), ORG])).toBe(0);
    expect(rows.every((r) => r.resolution.startsWith("Fixed: "))).toBe(true);
  }));

  it("only searches what the caller may read (a requester finds their own tickets at most; outsiders nothing)", () => asMany(async (tx, become) => {
    await secondOrg(tx);
    const t = await one<{ id: string }>(tx, `select id from public.tickets where org_id = $1 and requester_id = $2 order by created_at desc limit 1`, [ORG, ALICE]);
    await become(ALICE);
    const mine = (await tx.query<{ id: string }>(`select id from public.autopilot_similar($1)`, [t.id])).rows.map((r) => r.id);
    if (mine.length) expect(await count(tx, `select 1 from public.tickets where id = any($1) and requester_id <> $2`, [mine, ALICE])).toBe(0);
    await become(BOB);
    expect((await tx.query(`select * from public.autopilot_similar($1)`, [t.id])).rows).toHaveLength(0);
  }));
});

describe("autopilot_auto_send", () => {
  it("posts the draft once as a labelled public reply, from the service role only", () => asMany(async (tx, become) => {
    const { ticket, run } = await seedRun(tx);
    await become(LEILA);
    expect(await attempt(tx, `select public.autopilot_auto_send($1, $2)`, [run.id, LEILA])).toMatch(/permission denied/);
    await tx.exec("reset role");
    await tx.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    await tx.exec("set local role service_role");
    expect(await attempt(tx, `select public.autopilot_auto_send($1, $2)`, [run.id, ALICE])).toMatch(/must be staff/);
    const author = ticket.assignee_id ?? KARIM;
    const { c } = await one<{ c: string }>(tx, `select public.autopilot_auto_send($1, $2) c`, [run.id, author]);
    expect(await one(tx, `select body, is_internal, automation, author_id from public.ticket_comments where id = $1`, [c]))
      .toEqual({ body: "Restart the VPN client and sign in again.", is_internal: false, automation: "Autopilot", author_id: author });
    expect(await one(tx, `select outcome, comment_id from public.autopilot_runs where id = $1`, [run.id])).toEqual({ outcome: "auto_sent", comment_id: c });
    expect(await one(tx, `select status from public.tickets where id = $1`, [ticket.id])).not.toEqual({ status: "closed" });
    expect((await one<{ c: string | null }>(tx, `select public.autopilot_auto_send($1, $2) c`, [run.id, author])).c).toBeNull();
    expect(await count(tx, `select 1 from public.ticket_comments where automation = 'Autopilot' and ticket_id = $1`, [ticket.id])).toBe(1);
  }));

  it("leaves the draft to a person while the contact has not proved their address", () => asMany(async (tx) => {
    await tx.query(`select set_config('pf.system', 'on', true)`);
    const c = await one<{ id: string }>(tx, `insert into public.contacts (org_id, email) values ($1, 'stranger@client.test') returning id`, [ORG]);
    const t = await one<{ id: string }>(tx, `insert into public.tickets (org_id, title, contact_id) values ($1, 'Hello', $2) returning id`, [ORG, c.id]);
    const run = await one<{ id: string }>(tx, `insert into public.autopilot_runs (ticket_id, org_id, draft, sources, confidence, engine) values ($1, $2, 'Draft', '[]', 0.9, 'ai') returning id`, [t.id, ORG]);
    const send = async () => {
      await tx.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`); await tx.exec("set local role service_role");
      const r = (await one<{ c: string | null }>(tx, `select public.autopilot_auto_send($1, $2) c`, [run.id, KARIM])).c;
      await tx.exec("reset role"); return r;
    };
    expect(await send()).toBeNull();
    expect(await one(tx, `select outcome from public.autopilot_runs where id = $1`, [run.id])).toEqual({ outcome: "drafted" });
    await tx.query(`update public.contacts set verified_at = now() where id = $1`, [c.id]);
    expect(await send()).toBeTruthy();
  }));

  it("takes one ticket per workspace in turn, once each, for the server only", () => asMany(async (tx, become) => {
    await secondOrg(tx);
    await tx.query(`insert into public.autopilot_settings (org_id, mode, min_confidence) values ($1, 'auto_reply', 0.8), ($2, 'auto_reply', 0.8)`, [ORG, OTHER]);
    await tx.query(`update public.tickets set first_response_at = now()`);
    await tx.query(`select set_config('pf.system', 'on', true)`);
    await tx.query(`insert into public.tickets (org_id, title, requester_id, status, created_at) select $1, 'Flood ' || n, $2, 'queued', now() - interval '1 hour' from generate_series(1, 130) n`, [ORG, ALICE]);
    await tx.query(`insert into public.tickets (org_id, title, requester_id, status) values ($1, 'Only one', $2, 'queued')`, [OTHER, BOB]);
    await become(LEILA);
    expect(await attempt(tx, `select * from public.autopilot_due(10)`)).toMatch(/permission denied/);
    await tx.exec("reset role"); await tx.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`); await tx.exec("set local role service_role");
    const due = async (n: number) => (await tx.query<{ id: string; org_id: string }>(`select id, org_id from public.autopilot_due($1)`, [n])).rows;
    expect((await due(2)).map((r) => r.org_id).sort()).toEqual([ORG, OTHER].sort());
    const all = await due(500);
    expect(all.filter((r) => r.org_id === ORG)).toHaveLength(100);
    await tx.query(`insert into public.autopilot_runs (ticket_id, org_id, outcome, confidence, engine) values ($1, $2, 'none', 0, 'ai')`, [all[0]!.id, all[0]!.org_id]);
    expect((await due(500)).map((r) => r.id)).not.toContain(all[0]!.id);
  }));

  it("is not callable by anonymous visitors", async () => {
    const r = await asRole("anon", null, (tx) => tx.query(`select public.autopilot_auto_send(gen_random_uuid(), gen_random_uuid())`).then(() => "ok", (e: Error) => e.message));
    expect(r).toMatch(/permission denied/);
  });
});
