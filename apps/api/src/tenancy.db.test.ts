/** Workspace boundary: leaving ends all access, and nobody is added without accepting an invitation. */
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, NADIA, ORG, SAMI, asMany, as, bootDb, fails, one } from "./test/db";

beforeAll(bootDb, 120_000);

describe("tenant boundary", () => {
  it("a removed requester loses their own tickets, comments and history", async () => {
    const r = await asMany(async (tx, become) => {
      await become(ALICE);
      const t = await one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description) values ($1, $2, 'Printer jam', 'It jams') returning id`, [ORG, ALICE]);
      await tx.query(`insert into public.ticket_comments (ticket_id, author_id, body) values ($1, $2, 'any news?')`, [t.id, ALICE]);
      const seen = async () => one<{ t: number; c: number; e: number }>(tx, `select (select count(*)::int from public.tickets where requester_id = $1) t,
        (select count(*)::int from public.ticket_comments where ticket_id = $2) c, (select count(*)::int from public.ticket_events where ticket_id = $2) e`, [ALICE, t.id]);
      const before = await seen();
      await become(NADIA);
      await tx.query(`delete from public.memberships where org_id = $1 and user_id = $2`, [ORG, ALICE]);
      await become(ALICE);
      const cancel = await tx.query(`update public.tickets set status = 'cancelled' where id = $1`, [t.id]);
      return { before, after: await seen(), cancelled: cancel.affectedRows };
    });
    expect(r.before.t).toBeGreaterThan(0);
    expect(r.before.c).toBe(1);
    expect(r).toMatchObject({ after: { t: 0, c: 0, e: 0 }, cancelled: 0 });
  });

  it("an admin cannot add someone without an accepted invitation", () =>
    as(NADIA, (tx) => fails(tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'requester')`, [ORG, SAMI]), /permission denied/)));

  it("nobody can back-date a comment or mark it as automatic", async () => {
    const t = await as(KARIM, (tx) => one<{ id: string }>(tx, `select id from public.tickets where org_id = $1 limit 1`, [ORG]));
    await as(KARIM, (tx) => fails(tx.query(`insert into public.ticket_comments (ticket_id, author_id, body, created_at) values ($1, $2, 'x', now() - interval '9 days')`, [t.id, KARIM]), /permission denied/));
    await as(KARIM, (tx) => fails(tx.query(`insert into public.ticket_comments (ticket_id, author_id, body, automation) values ($1, $2, 'x', 'Rule')`, [t.id, KARIM]), /permission denied/));
  });
});
