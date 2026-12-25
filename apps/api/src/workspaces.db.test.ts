/** Several workspaces per person: what a member of two sees, and the indexes behind the scheduled jobs. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, ORG, as, asMany, asRole, bootDb, db, fails, one } from "./test/db";

beforeAll(async () => {
  await bootDb();
  await db.exec("alter table auth.users add column if not exists last_sign_in_at timestamptz"); // the harness stub leaves it out
}, 120_000);

const create = (tx: Transaction, name: string) =>
  one<{ id: string }>(tx, `select public.create_workspace($1, 'UTC', 'generic', 'en') id`, [name]).then((r) => r.id);
const blocked = (tx: Transaction) => one<{ b: string | null }>(tx, `select public.workspace_creation_blocked() b`).then((r) => r.b);
const accounts = (tx: Transaction, org: string) =>
  one<{ a: { user_id: string; email: string; last_sign_in_at: string | null }[] }>(tx, `select public.member_accounts($1) a`, [org]).then((r) => r.a);
const unread = async (tx: Transaction) => Object.fromEntries((await tx.query<{ org_id: string; unread: number }>(`select * from public.unread_by_org()`)).rows.map((r) => [r.org_id, r.unread]));

describe("a person in two workspaces", () => {
  it("gets both memberships, with the role of each", async () => {
    const r = await as(KARIM, async (tx) => {
      const org = await create(tx, "Second desk");
      const rows = (await tx.query<{ org_id: string; role: string; name: string }>(`select m.org_id, m.role::text, o.name from public.memberships m
        join public.organizations o on o.id = m.org_id where m.user_id = $1 order by o.name`, [KARIM])).rows;
      return { org, rows };
    });
    expect(r.rows).toEqual([expect.objectContaining({ org_id: ORG, role: "agent" }), { org_id: r.org, role: "admin", name: "Second desk" }]);
  });

  it("counts unread notifications per workspace, own ones only, and none from a workspace they left", async () => {
    const r = await asMany(async (tx, become) => {
      await tx.query(`update public.notifications set read_at = now()`);
      await become(KARIM);
      const org = await create(tx, "Second desk");
      await tx.exec("reset role");
      for (const [o, u, n] of [[ORG, KARIM, 2], [org, KARIM, 1], [ORG, LEILA, 4]] as const)
        for (let i = 0; i < n; i++) await tx.query(`insert into public.notifications (org_id, user_id, type, title) values ($1, $2, 'x', 'x')`, [o, u]);
      await become(KARIM);
      const both = await unread(tx);
      await become(NADIA);
      await tx.query(`delete from public.memberships where org_id = $1 and user_id = $2`, [ORG, KARIM]);
      await become(KARIM);
      return { org, both, after: await unread(tx) };
    });
    expect(r.both).toEqual({ [ORG]: 2, [r.org]: 1 });
    expect(r.after).toEqual({ [r.org]: 1 });
  });

  it("workspace_creation_blocked says what create_workspace would answer", async () => {
    const r = await asMany(async (tx, become) => {
      const out: (string | null)[] = [];
      const age = async () => { await tx.exec("reset role"); await tx.query(`update public.organizations set created_at = now() - interval '2 days' where created_by = $1`, [KARIM]); await become(KARIM); };
      const attempt = async (name: string) => {
        await tx.exec("savepoint s");
        try { await create(tx, name); return null; } catch (e) { await tx.exec("rollback to s"); return (e as Error).message; }
      };
      await become(KARIM);
      for (const step of ["first", "same day", "next day", "third", "fourth"]) {
        if (step !== "same day") await age();
        const said = await blocked(tx);
        expect(await attempt(`Desk ${step}`), step).toBe(said);
        out.push(said);
      }
      return out;
    });
    expect(r).toEqual([null, expect.stringMatching(/less than a day/), null, null, expect.stringMatching(/limit of 3/)]);
  });
});

describe("member_accounts", () => {
  it("gives leads the sign-in email of their own members", async () => {
    const list = await as(LEILA, (tx) => accounts(tx, ORG));
    expect(list.find((a) => a.user_id === ALICE)).toEqual({ user_id: ALICE, email: "alice@atlas.test", last_sign_in_at: null });
  });
  it("gives nobody else anything: agents, requesters, leads of another workspace, visitors", async () => {
    expect(await as(KARIM, (tx) => accounts(tx, ORG))).toEqual([]);
    expect(await as(ALICE, (tx) => accounts(tx, ORG))).toEqual([]);
    const other = await as(KARIM, async (tx) => { const org = await create(tx, "Second desk"); return { own: await accounts(tx, org), foreign: await accounts(tx, ORG) }; });
    expect(other.own).toHaveLength(1); // admin there: only their own row
    expect(other.foreign).toEqual([]);
    await asRole("anon", null, (tx) => fails(accounts(tx, ORG), /permission denied/));
  });
});

describe("ticket events", () => {
  it("carry the ticket's workspace, whatever the insert says", async () => {
    const r = await asMany(async (tx, become) => {
      await become(ALICE);
      const { id } = await one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description) values ($1, $2, 'Printer jam', 'It jams') returning id`, [ORG, ALICE]);
      await become(KARIM);
      const other = await create(tx, "Second desk");
      await tx.exec("reset role");
      await tx.query(`insert into public.ticket_events (ticket_id, org_id, type) values ($1, $2, 'status')`, [id, other]);
      return one<{ orgs: string[]; n: number }>(tx, `select array_agg(distinct org_id) orgs, count(*)::int n from public.ticket_events where ticket_id = $1`, [id]);
    });
    expect(r.orgs).toEqual([ORG]);
    expect(r.n).toBeGreaterThan(1);
  });
});

describe("scheduled jobs read an index, not every tenant's rows", () => {
  const plan = async (sql: string) => (await db.transaction(async (tx) => {
    await tx.exec("set local enable_seqscan = off"); // the seed is tiny: ask whether the index can serve the query, not whether it's cheaper here
    return (await tx.query<{ "QUERY PLAN": string }>(`explain ${sql}`)).rows.map((r) => r["QUERY PLAN"]).join("\n");
  }));
  // the statements of run_sla_monitor() and the run-history cleanup
  it.each([
    ["tickets_sla_watch_idx", `select * from public.tickets t where t.escalated_at is null and (
      (t.status in ('new', 'queued') and t.priority in ('high', 'critical') and t.created_at < now() - interval '15 minutes')
      or (t.status in ('assigned', 'in_progress') and t.resolution_due < now()))`],
    ["tickets_resolved_wait_idx", `select 1 from public.tickets where status = 'resolved' and resolved_at < now() - interval '72 hours'`],
    ["tickets_pending_wait_idx", `select 1 from public.tickets where status = 'pending_user' and status_changed_at < now() - interval '7 days'`],
    ["automation_runs_age_idx", `delete from public.automation_runs where created_at < now() - interval '90 days'`],
    ["notifications_unread_idx", `select org_id, count(*) from public.notifications where user_id = '${KARIM}' and read_at is null group by 1`],
  ])("%s", async (index, sql) => expect(await plan(sql)).toContain(index));
});
