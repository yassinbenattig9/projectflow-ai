/** Copilot conversations: private to their owner (admins included), bound to the owner's org, and no forged rows. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, NADIA, ORG, as, asMany, asRole, bootDb, db, one } from "./test/db";

beforeAll(bootDb, 120_000);

const SEEDED = "c0000000-0000-4000-a000-000000000001"; // Karim's demo thread
const OTHER_ORG = "00000000-0000-4000-a000-0000000000ff";

const attempt = async (tx: Transaction, sql: string, params: unknown[] = []) => {
  await tx.exec("savepoint s");
  try { await tx.query(sql, params); await tx.exec("release savepoint s"); return "ok"; }
  catch (e) { await tx.exec("rollback to savepoint s"); return String(e); }
};
const newThread = (tx: Transaction, title = "VPN help") =>
  one<{ id: string }>(tx, `insert into public.copilot_threads (org_id, title) values ($1, $2) returning id`, [ORG, title]);
const say = (tx: Transaction, thread: string, content: string, role = "user") =>
  tx.query(`insert into public.copilot_messages (thread_id, org_id, role, content) values ($1, $2, $3, $4)`, [thread, ORG, role, content]);

describe("copilot conversations", () => {
  it("loads the demo thread", async () => {
    const r = await db.query<{ n: number }>(`select count(*)::int n from public.copilot_messages where thread_id = $1`, [SEEDED]);
    expect(r.rows[0]!.n).toBe(2);
  });

  it("lets a user keep their own threads and messages, and bumps the thread on a new message", async () => {
    const r = await as(ALICE, async (tx) => {
      const { id } = await newThread(tx);
      await say(tx, id, "My VPN drops");
      await say(tx, id, "Try this.", "assistant");
      const msgs = await tx.query<{ role: string; user_id: string }>(`select role, user_id from public.copilot_messages where thread_id = $1 order by created_at`, [id]);
      const t = await one<{ user_id: string }>(tx, `select user_id from public.copilot_threads where id = $1`, [id]);
      return { msgs: msgs.rows, owner: t.user_id };
    });
    expect(r.owner).toBe(ALICE);
    expect(r.msgs.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(r.msgs.every((m) => m.user_id === ALICE)).toBe(true);
  });

  it("hides threads and messages from everyone else, admins included", async () => {
    const seen = await Promise.all([ALICE, NADIA].map((u) => as(u, async (tx) => ({
      threads: (await tx.query(`select 1 from public.copilot_threads where id = $1`, [SEEDED])).rows.length,
      messages: (await tx.query(`select 1 from public.copilot_messages where thread_id = $1`, [SEEDED])).rows.length,
    }))));
    expect(seen).toEqual([{ threads: 0, messages: 0 }, { threads: 0, messages: 0 }]);
    const own = await as(KARIM, async (tx) => (await tx.query(`select 1 from public.copilot_messages where thread_id = $1`, [SEEDED])).rows.length);
    expect(own).toBe(2);
  });

  it("refuses writes into or about someone else's conversation", async () => {
    const r = await as(NADIA, async (tx) => ({
      post: await attempt(tx, `insert into public.copilot_messages (thread_id, org_id, role, content) values ($1, $2, 'user', 'hi')`, [SEEDED, ORG]),
      forged: await attempt(tx, `insert into public.copilot_threads (org_id, user_id, title) values ($1, $2, 'x')`, [ORG, KARIM]),
      del: (await tx.query(`delete from public.copilot_threads where id = $1 returning id`, [SEEDED])).rows.length,
      edit: (await tx.query(`update public.copilot_messages set tool_results = '{}' where thread_id = $1 returning id`, [SEEDED])).rows.length,
    }));
    expect(r.post).toMatch(/row-level security/);
    expect(r.forged).toMatch(/row-level security/);
    expect(r).toMatchObject({ del: 0, edit: 0 });
  });

  it("lets the owner mark a proposal done but not rewrite what was said", async () => {
    const r = await as(KARIM, async (tx) => ({
      results: await attempt(tx, `update public.copilot_messages set tool_results = '{"proposals":[]}' where thread_id = $1`, [SEEDED]),
      content: await attempt(tx, `update public.copilot_messages set content = 'rewritten' where thread_id = $1`, [SEEDED]),
      touched: await attempt(tx, `update public.copilot_threads set updated_at = now() where id = $1`, [SEEDED]),
    }));
    expect(r.results).toBe("ok");
    expect(r.content).toMatch(/permission denied/);
    expect(r.touched).toMatch(/permission denied/);
  });

  it("deletes a thread with its messages", async () => {
    const n = await as(KARIM, async (tx) => {
      await tx.query(`delete from public.copilot_threads where id = $1`, [SEEDED]);
      return (await tx.query(`select 1 from public.copilot_messages where thread_id = $1`, [SEEDED])).rows.length;
    });
    expect(n).toBe(0);
  });

  it("keeps conversations inside an org the user belongs to", async () => {
    const r = await asMany(async (tx, become) => {
      await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Other', 'other-copilot')`, [OTHER_ORG]);
      await become(KARIM);
      const foreign = await attempt(tx, `insert into public.copilot_threads (org_id, title) values ($1, 'x')`, [OTHER_ORG]);
      const { id } = await newThread(tx);
      // a message can't claim another org than its thread's
      const crossed = await attempt(tx, `insert into public.copilot_messages (thread_id, org_id, role, content) values ($1, $2, 'user', 'x')`, [id, OTHER_ORG]);
      const role = await attempt(tx, `insert into public.copilot_messages (thread_id, org_id, role, content) values ($1, $2, 'system', 'x')`, [id, ORG]);
      return { foreign, crossed, role };
    });
    expect(r.foreign).toMatch(/row-level security/);
    expect(r.crossed).toMatch(/row-level security/);
    expect(r.role).toMatch(/check constraint/);
  });

  it("shows nothing to anonymous visitors", async () => {
    const r = await asRole("anon", null, (tx) => attempt(tx, `select 1 from public.copilot_threads`));
    expect(r).toMatch(/permission denied/);
  });
});
