/** Lists that scale: project task counts follow RLS, task assignees carry their task's org for filtered realtime. */
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, ORG, as, asMany, bootDb, db, one } from "./test/db";

beforeAll(bootDb, 120_000);

type Row = { project_id: string; total_tasks: number; done_tasks: number };

/** Each overview row next to the tasks the same caller can see in that project. */
const countsAs = (uid: string) => as(uid, async (tx) => {
  const ov = (await tx.query<Row>(`select project_id, total_tasks, done_tasks from public.project_overview($1)`, [ORG])).rows;
  const seen = (await tx.query<{ project_id: string; n: number; d: number }>(
    `select project_id, count(*)::int n, (count(*) filter (where status = 'done'))::int d from public.tasks where org_id = $1 and project_id is not null group by 1`, [ORG])).rows;
  return { ov, seen: new Map(seen.map((r) => [r.project_id, r])) };
});

describe("project task counts", () => {
  it("count only the tasks the caller can see", async () => {
    for (const uid of [KARIM, LEILA, ALICE]) {
      const { ov, seen } = await countsAs(uid);
      for (const r of ov) expect([r.total_tasks, r.done_tasks]).toEqual([seen.get(r.project_id)?.n ?? 0, seen.get(r.project_id)?.d ?? 0]);
    }
    const sum = (rows: Row[]) => rows.reduce((s, r) => s + r.total_tasks, 0);
    const staff = sum((await countsAs(KARIM)).ov), requester = sum((await countsAs(ALICE)).ov);
    expect(staff).toBeGreaterThan(0);
    expect(requester).toBeLessThan(staff);
  });

  it("show a second organisation nothing", async () => {
    const r = await asMany(async (tx, become) => {
      const OTHER = "00000000-0000-4000-a000-0000000000b2", BOB = "10000000-0000-4000-a000-0000000000b2";
      await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Beta', 'beta')`, [OTHER]);
      await tx.query(`insert into auth.users (id, email) values ($1, 'bob@beta.test')`, [BOB]);
      await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'manager')`, [OTHER, BOB]);
      await become(BOB);
      return one<{ ov: number; a: number }>(tx, `select (select count(*) from public.project_overview($1))::int ov,
        (select count(*) from public.task_assignees where org_id = $1)::int a`, [ORG]);
    });
    expect(r).toEqual({ ov: 0, a: 0 });
  });
});

describe("task assignees org", () => {
  it("is backfilled from the task", async () => {
    const r = await db.query<{ n: number; bad: number }>(`select count(*)::int n, (count(*) filter (where a.org_id <> t.org_id))::int bad
      from public.task_assignees a join public.tasks t on t.id = a.task_id`);
    expect(r.rows[0]!.n).toBeGreaterThan(0);
    expect(r.rows[0]!.bad).toBe(0);
  });

  it("comes from the task, never from the client", async () => {
    const org = await as(KARIM, async (tx) => {
      const { id } = await one<{ id: string }>(tx, `insert into public.tasks (org_id, title, created_by) values ($1, 'probe', $2) returning id`, [ORG, KARIM]);
      return (await one<{ org_id: string }>(tx, `insert into public.task_assignees (task_id, user_id, org_id) values ($1, $2, gen_random_uuid()) returning org_id`, [id, KARIM])).org_id;
    });
    expect(org).toBe(ORG);
  });
});
