import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, ORG, as, asMany, bootDb, db, fails, id, one } from "./test/db";

beforeAll(bootDb, 120_000);

const start = async (tx: Transaction, kind = "tickets", source = "csv", hash = "h1") =>
  (await one<{ id: string }>(tx, `select public.import_start($1,$2,$3,'f.csv',$4,3) id`, [ORG, source, kind, hash])).id;
const batch = async (tx: Transaction, imp: string, rows: unknown[]) =>
  (await one<{ r: { key: string; outcome: string; reason: string | null }[] }>(tx, `select public.import_batch($1,$2::jsonb) r`, [imp, JSON.stringify(rows)])).r;
const undo = async (tx: Transaction, imp: string, dry: boolean) =>
  (await one<{ r: { removed: Record<string, number>; kept: Record<string, number> } }>(tx, `select public.import_undo($1,$2) r`, [imp, dry])).r;
const count = async (tx: Transaction, table: string) => Number((await one<{ n: string }>(tx, `select count(*) n from public.${table}`)).n);
/** Everything that would reach a person or act on its own. Read as owner: RLS would hide other people's rows. */
const noise = async (tx: Transaction) => {
  await tx.exec("reset role");
  const out = {} as Record<string, number>;
  for (const t of ["notifications", "automation_runs", "email_outbox", "mail_outbox", "webhook_deliveries"]) out[t] = await count(tx, t);
  return out;
};

const ticket = (key: string, extra: object = {}) => ({
  key, entity: "ticket", title: `Old printer problem ${key}`, description: "d", status: "in_progress", priority: "critical",
  created_at: "2024-03-01T10:00:00Z", requester: { email: "Jane@Outside.example", name: "Jane Doe" }, assignees: [{ email: "karim@atlas.test" }],
  comments: [
    { key: "c1", author: { name: "Bob Gone" }, body: "was here", created_at: "2024-03-02T09:00:00Z" },
    { key: "c2", author: { id: KARIM }, body: "fixed it", created_at: "2024-03-03T09:00:00Z" },
  ], ...extra,
});

describe("import", () => {
  it("is for admins and managers of the workspace only", async () => {
    await as(KARIM, (tx) => fails(start(tx), /Only admins and managers/));
    await as(ALICE, (tx) => fails(start(tx), /Only admins and managers/));
  });

  it("keeps dates and authors and stays silent: no notification, routing, automation, mail or SLA", () => asMany(async (tx, become) => {
    await tx.query(`insert into public.automation_rules (org_id, name, trigger, match, conditions, actions) values
      ($1,'on create','{"type":"ticket_created"}','all','[]','[{"type":"escalate"}]'),
      ($1,'on comment','{"type":"comment_added"}','all','[]','[{"type":"escalate"}]'),
      ($1,'idle','{"type":"ticket_idle","hours":24}','all','[]','[{"type":"escalate"}]')`, [ORG]);
    const sweep = async () => {
      await tx.exec("reset role");
      await tx.query(`select public.run_sla_monitor()`);
      await tx.query(`select public.run_automations()`);
      await tx.query(`select public.drain_queue($1)`, [ORG]);
    };
    await sweep(); // the seed's own overdue work, out of the way
    const before = await noise(tx);
    await become(LEILA);
    const imp = await start(tx);
    expect(await batch(tx, imp, [ticket("A-1"), ticket("A-2", { status: "new", assignees: [] })])).toMatchObject([{ outcome: "imported" }, { outcome: "imported" }]);
    await tx.query(`select public.import_finish($1)`, [imp]);
    await sweep();
    expect(await noise(tx)).toEqual(before);
    const rows = (await tx.query<Record<string, unknown>>(`select t.status, t.created_at, t.resolution_due, t.assignee_id, t.requester_id, c.email
      from public.tickets t left join public.contacts c on c.id = t.contact_id where t.title like 'Old printer%' order by t.title`)).rows;
    expect(rows[0]).toMatchObject({ status: "in_progress", resolution_due: null, assignee_id: KARIM, requester_id: null, email: "jane@outside.example" });
    expect(rows[1]).toMatchObject({ status: "new", assignee_id: null });
    expect((rows[0]!.created_at as Date).toISOString()).toBe("2024-03-01T10:00:00.000Z");
    const comments = (await tx.query<{ body: string; author_id: string; at: Date; imported_by: string }>(`select c.body, c.author_id, c.created_at at, c.imported_by from public.ticket_comments c
      join public.tickets t on t.id = c.ticket_id where t.title like '%A-1' order by c.created_at`)).rows;
    expect(comments.map((c) => [c.body, c.author_id])).toEqual([["[Bob Gone] was here", LEILA], ["fixed it", KARIM]]);
    expect(comments.map((c) => c.imported_by)).toEqual([LEILA, LEILA]); // Karim never wrote that here
    expect(comments[0]!.at.toISOString()).toBe("2024-03-02T09:00:00.000Z");
    expect(await count(tx, "import_tx")).toBe(0);
    expect(await count(tx, "memberships where org_id = '" + ORG + "'")).toBe(7);
  }));

  it("cannot be faked by a client: the silence marker is not theirs to set", async () => {
    await as(LEILA, (tx) => fails(tx.query(`insert into public.import_tx (xact, org_id) values (pg_current_xact_id(), $1)`, [ORG]), /permission denied/));
    await asMany(async (tx, become) => {
      await become(ALICE);
      await tx.query(`select set_config('pf.import','on',true), set_config('pf.importing','on',true)`);
      expect((await one<{ x: boolean }>(tx, `select public.importing() x`)).x).toBe(false);
      await tx.query(`insert into public.tickets (org_id, requester_id, title) values ($1,$2,'A normal ticket')`, [ORG, ALICE]);
      expect(await count(tx, "notifications where type = 'ticket_created' and created_at = now()")).toBeGreaterThan(0);
    });
  });

  it("re-running updates or skips by source key, never duplicates, and leaves edited items alone", () => asMany(async (tx, become) => {
    await become(LEILA);
    const imp = await start(tx);
    await batch(tx, imp, [ticket("A-1"), ticket("A-2")]);
    expect(await start(tx)).toBe(imp); // closed tab: the same file resumes the same import
    expect(await batch(tx, imp, [ticket("A-1")])).toMatchObject([{ outcome: "skipped", reason: "Already imported" }]);
    await tx.query(`select public.import_finish($1)`, [imp]);
    await tx.query(`update public.tickets set title = 'Renamed by a human' where title like '%A-2'`);
    const again = await start(tx, "tickets", "csv", "h2");
    const res = await batch(tx, again, [ticket("A-1", { priority: "low" }), ticket("A-2", { priority: "low" }),
      ticket("A-1", { priority: "low", comments: [...ticket("A-1").comments, { key: "c3", author: {}, body: "later", created_at: "2024-04-01T00:00:00Z" }] })]);
    expect(res.map((r) => r.outcome)).toEqual(["updated", "skipped", "updated"]);
    expect(res[1]!.reason).toMatch(/Edited in ProjectFlow/);
    expect(await count(tx, "tickets where contact_id is not null")).toBe(2);
    expect(await count(tx, "ticket_comments where body like '%was here'")).toBe(2);
    expect(await count(tx, "tickets where resolution_due is not null and contact_id is not null")).toBe(0);
    const other = await start(tx, "tickets", "csv", "h3");
    expect(await batch(tx, other, [ticket("A-1", { title: "Something else entirely", created_at: "2025-01-01T00:00:00Z" })]))
      .toMatchObject([{ outcome: "skipped", reason: expect.stringMatching(/different item/) }]);
  }));

  it("undo removes what the import created and nothing edited since, after an exact count", () => asMany(async (tx, become) => {
    await become(NADIA);
    const imp = await start(tx);
    await batch(tx, imp, [ticket("A-1"), ticket("A-2")]);
    await tx.query(`select public.import_finish($1)`, [imp]);
    await tx.exec("reset role");
    // a human replies on A-2, later than the import
    await tx.query(`insert into public.ticket_comments (ticket_id, author_id, body) select id, $1, 'human reply' from public.tickets where title like '%A-2'`, [KARIM]);
    await become(NADIA);
    const preview = await undo(tx, imp, true);
    expect(preview).toEqual({ removed: { ticket: 1 }, kept: { ticket: 1, contact: 1 } });
    expect(await count(tx, "tickets where contact_id is not null")).toBe(2);
    expect(await undo(tx, imp, false)).toEqual(preview);
    expect(await count(tx, "tickets where contact_id is not null")).toBe(1);
    await fails(undo(tx, imp, false), /already undone/);
  }));

  it("imports a board: project, tasks, labels, checklist, comments; respects the project limit; undo empties it", () => asMany(async (tx, become) => {
    const before = await noise(tx);
    await become(LEILA);
    const imp = await start(tx, "board", "trello");
    const res = await batch(tx, imp, [
      { key: "b1", entity: "project", title: "Trello board" },
      { key: "k1", entity: "task", project_key: "b1", title: "Card", status: "done", due_date: "2024-05-01", assignees: [{ id: KARIM }, { name: "Stranger" }],
        labels: [{ name: "urgent-import", color: "rose" }], checklist: [{ key: "i1", title: "step", done: true }],
        comments: [{ key: "a1", author: { name: "Zed" }, body: "hi", created_at: "2024-01-01T00:00:00Z" }] },
      { key: "k2", entity: "task", project_key: "nope", title: "Orphan" },
    ]);
    expect(res.map((r) => r.outcome)).toEqual(["imported", "imported", "skipped"]);
    const notes = await one<{ n: string[] }>(tx, `select notes n from public.import_rows where source_key = 'k1'`);
    expect(notes.n).toContain("Assignee not in this workspace: Stranger");
    expect(await noise(tx)).toEqual(before);
    await become(LEILA);
    expect(await undo(tx, imp, false)).toEqual({ removed: { task: 1, project: 1, label: 1 }, kept: {} });
    expect(await count(tx, "projects where title = 'Trello board'")).toBe(0);
  }));

  it("applies the plan: project limit and import feature", () => asMany(async (tx, become) => {
    await tx.exec(`create or replace function public.org_limit(p_org uuid, p_key text) returns bigint language sql stable set search_path = '' as $$ select 0::bigint $$`);
    await become(LEILA);
    const imp = await start(tx, "board", "trello");
    expect(await batch(tx, imp, [{ key: "b1", entity: "project", title: "Over" }])).toMatchObject([{ outcome: "skipped", reason: expect.stringMatching(/project limit/) }]);
    await tx.exec("reset role");
    await tx.exec(`create or replace function public.org_has(p_org uuid, p_feature text) returns boolean language sql stable set search_path = '' as $$ select false $$`);
    await become(LEILA);
    await fails(start(tx), /not part of your plan/);
  }));

  it("shows another workspace nothing", () => asMany(async (tx, become) => {
    await become(LEILA);
    const imp = await start(tx);
    await batch(tx, imp, [ticket("A-1")]);
    await tx.exec("reset role");
    const other = id(9), org2 = "00000000-0000-4000-a000-000000000002";
    await tx.query(`insert into auth.users (id, email) values ($1, 'boss@other.test') on conflict do nothing`, [other]);
    await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Other', 'other-imp') on conflict do nothing`, [org2]);
    await tx.query(`select set_config('pf.system','on',true)`);
    await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1,$2,'admin') on conflict do nothing`, [org2, other]);
    await tx.query(`select set_config('pf.system','',true)`);
    await become(other);
    for (const t of ["imports", "import_rows"]) expect(await count(tx, t)).toBe(0);
    for (const sql of [`select public.import_batch('${imp}', '[]')`, `select public.import_undo('${imp}', false)`, `select public.import_finish('${imp}')`]) {
      await tx.exec("savepoint s");
      await fails(tx.query(sql), /Only admins|Import not found/);
      await tx.exec("rollback to savepoint s");
    }
  }));
});
