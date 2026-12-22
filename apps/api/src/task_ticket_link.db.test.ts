/** Tasks linked to a ticket ("add … to my ticket"): only a ticket the author can read, same org, and self-assignment passes. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, ORG, as, asMany, bootDb, db, one } from "./test/db";

beforeAll(bootDb, 120_000);

const attempt = async (tx: Transaction, sql: string, params: unknown[] = []) => {
  await tx.exec("savepoint s");
  try { await tx.query(sql, params); await tx.exec("release savepoint s"); return "ok"; }
  catch (e) { await tx.exec("rollback to savepoint s"); return String(e); }
};
/** As the clients do it: insert the task, then assign it to yourself (two statements). */
const addTask = async (tx: Transaction, me: string, ticket: string) => {
  await tx.exec("savepoint s");
  try {
    const { id } = await one<{ id: string }>(tx, `insert into public.tasks (org_id, title, created_by, ticket_id, priority) values ($1, 'Check the VPN logs', $2, $3, 'high') returning id`, [ORG, me, ticket]);
    await tx.query(`insert into public.task_assignees (task_id, user_id) values ($1, $2)`, [id, me]);
    await tx.exec("release savepoint s");
    return "ok";
  } catch (e) { await tx.exec("rollback to savepoint s"); return String(e); }
};

describe("task ↔ ticket link", () => {
  let mine: string, theirs: string;
  beforeAll(async () => {
    mine = (await db.query<{ id: string }>(`select id from public.tickets where org_id = $1 and requester_id = $2 limit 1`, [ORG, ALICE])).rows[0]!.id;
    theirs = (await db.query<{ id: string }>(`select id from public.tickets where org_id = $1 and requester_id <> $2 limit 1`, [ORG, ALICE])).rows[0]!.id;
  });

  it("lets a requester add a task for herself on her own ticket, and see it from the ticket", async () => {
    const r = await as(ALICE, async (tx) => {
      const added = await addTask(tx, ALICE, mine);
      const linked = await one<{ n: number }>(tx, `select count(*)::int n from public.tasks t join public.task_assignees a on a.task_id = t.id where t.ticket_id = $1 and a.user_id = $2`, [mine, ALICE]);
      return { added, linked: linked.n };
    });
    expect(r).toEqual({ added: "ok", linked: 1 });
  });

  it("refuses a ticket the author can't read", async () => {
    expect(await as(ALICE, (tx) => addTask(tx, ALICE, theirs))).toMatch(/can't link this ticket/);
  });

  it("lets staff link any ticket of their org, and re-link only to readable ones", async () => {
    const r = await as(KARIM, async (tx) => {
      const added = await addTask(tx, KARIM, theirs);
      const { id } = await one<{ id: string }>(tx, `select id from public.tasks where ticket_id = $1 and created_by = $2`, [theirs, KARIM]);
      const relink = await attempt(tx, `update public.tasks set ticket_id = $2 where id = $1`, [id, mine]);
      const bogus = await attempt(tx, `update public.tasks set ticket_id = gen_random_uuid() where id = $1`, [id]);
      return { added, relink, bogus };
    });
    expect(r.added).toBe("ok");
    expect(r.relink).toBe("ok");
    expect(r.bogus).toMatch(/can't link this ticket|foreign key/);
  });

  it("never links across organizations", async () => {
    const r = await asMany(async (tx) => {
      await tx.query(`insert into public.organizations (id, name, slug) values ('00000000-0000-4000-a000-0000000000fe', 'Other', 'other-link')`);
      return attempt(tx, `insert into public.tasks (org_id, title, ticket_id) values ('00000000-0000-4000-a000-0000000000fe', 'x', $1)`, [mine]);
    });
    expect(r).toMatch(/can't link this ticket/);
  });

  it("unlinks when the ticket goes away", async () => {
    const r = await asMany(async (tx) => {
      const { id } = await one<{ id: string }>(tx, `insert into public.tasks (org_id, title, ticket_id) values ($1, 'x', $2) returning id`, [ORG, mine]);
      await tx.query(`delete from public.tickets where id = $1`, [mine]);
      return one<{ ticket_id: string | null }>(tx, `select ticket_id from public.tasks where id = $1`, [id]);
    });
    expect(r.ticket_id).toBeNull();
  });
});
