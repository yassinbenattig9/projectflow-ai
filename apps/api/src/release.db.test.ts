/** What ties the SaaS features together: trial reminders and demotion. */
import { beforeAll, describe, expect, it } from "vitest";
import { KARIM, NADIA, ORG, asMany, bootDb, db, one } from "./test/db";

beforeAll(bootDb, 120_000);

describe("release", () => {
  it("emails each admin once when a trial has three days left", async () => {
    await db.transaction(async (tx) => {
      await tx.query(`update public.subscriptions set status = 'trialing', trial_ends_at = now() + interval '2 days' where org_id = $1`, [ORG]);
      await tx.exec("select public.trial_reminders(); select public.trial_reminders();");
      const r = await one<{ n: number; admins: number }>(tx, `select (select count(*)::int from public.mail_outbox where template = 'trial_ending' and org_id = $1) n,
        (select count(*)::int from public.memberships where org_id = $1 and role = 'admin') admins`, [ORG]);
      expect(r.n).toBe(r.admins);
      expect(r.n).toBeGreaterThan(0);
      await tx.query(`update public.subscriptions set trial_ends_at = now() + interval '9 days' where org_id = $1`, [ORG]);
      expect((await one<{ n: number }>(tx, `select public.trial_reminders() n`)).n).toBe(0);
      await tx.rollback();
    }).catch((e) => { if (!String(e).includes("rollback")) throw e; });
  });

  it("lets nobody signed in, or not, truncate a table: that skips row security", async () => {
    await db.exec("create table public.made_later (id int)");
    const left = await db.query(`select table_name, grantee from information_schema.role_table_grants where table_schema = 'public' and privilege_type = 'TRUNCATE' and grantee in ('anon', 'authenticated')`);
    await db.exec("drop table public.made_later");
    expect(left.rows).toEqual([]);
  });

  it("puts an agent's open tickets back in the queue when they become a requester", async () => {
    const r = await asMany(async (tx, become) => {
      const open = `select count(*)::int n from public.tickets where org_id = $1 and assignee_id = $2 and status in ('assigned', 'in_progress', 'pending_user')`;
      await become(NADIA);
      const before = (await one<{ n: number }>(tx, open, [ORG, KARIM])).n;
      await tx.query(`update public.memberships set role = 'requester' where org_id = $1 and user_id = $2`, [ORG, KARIM]);
      return { before, after: (await one<{ n: number }>(tx, open, [ORG, KARIM])).n };
    });
    expect(r.before).toBeGreaterThan(0);
    expect(r.after).toBe(0);
  });
});
