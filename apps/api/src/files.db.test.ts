/** Files rules: storage policies, attachment visibility per parent, project docs per role, versions, audit, org isolation. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, ORG, PROJECT, SAMI, as, asMany, bootDb, db, one } from "./test/db";

beforeAll(bootDb, 120_000);

const WAREHOUSE = "40000000-0000-4000-a000-000000000020"; // Leila owns; Karim member, Omar owner-member
const ROLLOUT = "70d00000-0000-4000-a000-000000000001"; // seeded by Leila, last edited by Omar
const KB_PUBLIC = "6b100000-0000-4000-a000-000000000005";
const OTHER_ORG = "00000000-0000-4000-a000-0000000000ff";
const STRANGER = "10000000-0000-4000-a000-0000000000ff";

const attempt = async (tx: Transaction, sql: string, params: unknown[] = []) => {
  await tx.exec("savepoint s");
  try { await tx.query(sql, params); await tx.exec("release savepoint s"); return "ok"; }
  catch (e) { await tx.exec("rollback to savepoint s"); return String(e); }
};
const path = (entity: string, id: string, org = ORG) => `${org}/${entity}/${id}/${crypto.randomUUID()}-note.txt`;
/** Upload as the current user: what the Storage API does with the caller's JWT. */
const put = (tx: Transaction, name: string, owner: string) =>
  attempt(tx, `insert into storage.objects (bucket_id, name, owner) values ('attachments', $1, $2)`, [name, owner]);
const canSee = async (tx: Transaction, name: string) =>
  (await tx.query(`select 1 from storage.objects where bucket_id = 'attachments' and name = $1`, [name])).rows.length > 0;
const attach = (tx: Transaction, entity: string, id: string, name: string) =>
  attempt(tx, `insert into public.attachments (org_id, entity_type, entity_id, storage_path, filename, size_bytes, mime_type)
    values ($1, $2, $3, $4, 'note.txt', 12, 'text/plain')`, [ORG, entity, id, name]);

let aliceTicket: string, otherTicket: string;
beforeAll(async () => {
  aliceTicket = (await db.query<{ id: string }>(`select id from public.tickets where requester_id = $1 limit 1`, [ALICE])).rows[0]!.id;
  otherTicket = (await db.query<{ id: string }>(`select id from public.tickets where requester_id not in ($1, $2) limit 1`, [ALICE, SAMI])).rows[0]!.id;
});

describe("seed and bucket", () => {
  it("creates a private, size-limited bucket and demo docs with a version", async () => {
    const b = (await db.query<{ public: boolean; file_size_limit: string; allowed_mime_types: string[] }>(
      `select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'attachments'`)).rows[0]!;
    expect(b.public).toBe(false);
    expect(Number(b.file_size_limit)).toBe(25 * 1024 * 1024);
    expect(b.allowed_mime_types).toEqual(expect.arrayContaining(["application/pdf", "image/png", "image/heic", "image/heif", "text/plain", "application/zip"]));
    expect(b.allowed_mime_types).not.toContain("image/svg+xml");
    const n = await db.query(`select 1 from public.project_docs where project_id = $1`, [WAREHOUSE]);
    expect(n.rows.length).toBeGreaterThanOrEqual(3);
    expect((await db.query(`select 1 from public.project_doc_versions where doc_id = $1`, [ROLLOUT])).rows).toHaveLength(1);
  });
});

describe("storage policies", () => {
  it("lets a requester upload to their own ticket only, in their own org, under a well-formed path", async () => {
    const r = await as(ALICE, async (tx) => ({
      own: await put(tx, path("ticket", aliceTicket), ALICE),
      other: await put(tx, path("ticket", otherTicket), ALICE),
      foreignOrg: await put(tx, path("ticket", aliceTicket, OTHER_ORG), ALICE),
      malformed: await put(tx, `${ORG}/ticket/${aliceTicket}/deep/x.txt`, ALICE),
      kb: await put(tx, path("kb_article", KB_PUBLIC), ALICE),
      unknownKind: await put(tx, path("invoice", aliceTicket), ALICE),
    }));
    expect(r.own).toBe("ok");
    for (const k of ["other", "foreignOrg", "malformed", "kb", "unknownKind"] as const) expect(r[k]).toMatch(/row-level security/);
  });

  it("shows a file only to people who can see its parent, internal notes to staff only", async () => {
    const r = await asMany(async (tx, become) => {
      await become(KARIM);
      const { id: note } = await one<{ id: string }>(tx, `insert into public.ticket_comments (ticket_id, author_id, body, is_internal)
        values ($1, $2, 'Staff only', true) returning id`, [aliceTicket, KARIM]);
      const onNote = path("comment", note), onTicket = path("ticket", aliceTicket);
      await put(tx, onNote, KARIM);
      await put(tx, onTicket, KARIM);
      await become(ALICE);
      const alice = { note: await canSee(tx, onNote), ticket: await canSee(tx, onTicket) };
      await become(SAMI);
      const sami = { ticket: await canSee(tx, onTicket) };
      await become(LEILA);
      const leila = { note: await canSee(tx, onNote), ticket: await canSee(tx, onTicket) };
      return { alice, sami, leila };
    });
    expect(r.alice).toEqual({ note: false, ticket: true });
    expect(r.sami).toEqual({ ticket: false });
    expect(r.leila).toEqual({ note: true, ticket: true });
  });

  it("keeps requesters out of projects they are not part of", async () => {
    const r = await asMany(async (tx, become) => {
      await become(KARIM);
      const name = path("project", WAREHOUSE);
      const staff = await put(tx, name, KARIM);
      await become(ALICE);
      const aliceSees = await canSee(tx, name);
      const aliceUploads = await put(tx, path("project", WAREHOUSE), ALICE);
      await become(SAMI); // owns the seeded portal project
      const samiUploads = await put(tx, path("project", PROJECT), SAMI);
      return { staff, aliceSees, aliceUploads, samiUploads };
    });
    expect(r).toMatchObject({ staff: "ok", aliceSees: false, samiUploads: "ok" });
    expect(r.aliceUploads).toMatch(/row-level security/);
  });

  it("lets the uploader or a lead delete an object, nobody else", async () => {
    const r = await asMany(async (tx, become) => {
      await become(ALICE);
      const a = path("ticket", aliceTicket), b = path("ticket", aliceTicket);
      await put(tx, a, ALICE);
      await put(tx, b, ALICE);
      await become(KARIM);
      const agent = (await tx.query(`delete from storage.objects where name = $1 returning 1`, [a])).rows.length;
      await become(LEILA);
      const lead = (await tx.query(`delete from storage.objects where name = $1 returning 1`, [a])).rows.length;
      await become(ALICE);
      const own = (await tx.query(`delete from storage.objects where name = $1 returning 1`, [b])).rows.length;
      return { agent, lead, own };
    });
    expect(r).toEqual({ agent: 0, lead: 1, own: 1 });
  });
});

describe("attachments", () => {
  it("records an upload only once the object exists, as the uploader, and shows it like its parent", async () => {
    const r = await asMany(async (tx, become) => {
      await become(ALICE);
      const name = path("ticket", aliceTicket);
      const before = await attach(tx, "ticket", aliceTicket, name);
      await put(tx, name, ALICE);
      const after = await attach(tx, "ticket", aliceTicket, name);
      const row = await one<{ uploaded_by: string }>(tx, `select uploaded_by from public.attachments where storage_path = $1`, [name]);
      const mismatched = await attach(tx, "ticket", otherTicket, name); // path says another ticket
      await become(SAMI);
      const sami = (await tx.query(`select 1 from public.attachments where storage_path = $1`, [name])).rows.length;
      await become(KARIM);
      const karim = (await tx.query(`select 1 from public.attachments where storage_path = $1`, [name])).rows.length;
      return { before, after, uploader: row.uploaded_by, mismatched, sami, karim };
    });
    expect(r.before).toMatch(/row-level security/);
    expect(r.after).toBe("ok");
    expect(r.uploader).toBe(ALICE);
    expect(r.mismatched).toMatch(/check constraint|row-level security/);
    expect(r.sami).toBe(0);
    expect(r.karim).toBe(1);
  });

  it("hides internal-note attachments from the requester and lets only staff attach to KB articles", async () => {
    const r = await asMany(async (tx, become) => {
      await become(KARIM);
      const { id: note } = await one<{ id: string }>(tx, `insert into public.ticket_comments (ticket_id, author_id, body, is_internal)
        values ($1, $2, 'Logs attached', true) returning id`, [aliceTicket, KARIM]);
      const n = path("comment", note), k = path("kb_article", KB_PUBLIC);
      await put(tx, n, KARIM); await put(tx, k, KARIM);
      const staff = [await attach(tx, "comment", note, n), await attach(tx, "kb_article", KB_PUBLIC, k)];
      await become(ALICE);
      const seen = (await tx.query<{ entity_type: string }>(`select entity_type from public.attachments where storage_path in ($1, $2) order by 1`, [n, k])).rows.map((x) => x.entity_type);
      return { staff, seen };
    });
    expect(r.staff).toEqual(["ok", "ok"]);
    expect(r.seen).toEqual(["kb_article"]); // the public article's file, not the internal note's
  });

  it("lets the uploader or a lead delete the record, and refuses edits", async () => {
    const r = await asMany(async (tx, become) => {
      await become(ALICE);
      const name = path("ticket", aliceTicket);
      await put(tx, name, ALICE);
      await attach(tx, "ticket", aliceTicket, name);
      const edit = await attempt(tx, `update public.attachments set filename = 'x' where storage_path = $1`, [name]);
      await become(KARIM);
      const agent = (await tx.query(`delete from public.attachments where storage_path = $1 returning 1`, [name])).rows.length;
      await become(LEILA);
      const lead = (await tx.query(`delete from public.attachments where storage_path = $1 returning 1`, [name])).rows.length;
      return { edit, agent, lead };
    });
    expect(r.edit).toMatch(/permission denied/);
    expect(r).toMatchObject({ agent: 0, lead: 1 });
  });

  it("drops attachment records when their parent is deleted", async () => {
    const left = await asMany(async (tx, become) => {
      await become(KARIM);
      const { id: task } = await one<{ id: string }>(tx, `insert into public.tasks (org_id, title, created_by) values ($1, 'Temp', $2) returning id`, [ORG, KARIM]);
      const name = path("task", task);
      await put(tx, name, KARIM);
      await attach(tx, "task", task, name);
      await tx.query(`delete from public.tasks where id = $1`, [task]);
      await tx.exec("reset role");
      return (await tx.query(`select 1 from public.attachments where entity_id = $1`, [task])).rows.length;
    });
    expect(left).toBe(0);
  });
});

describe("project docs", () => {
  it("shows a project's docs to staff, its owner and members, not to other requesters", async () => {
    const count = (uid: string, project: string) => as(uid, async (tx) => (await tx.query(`select 1 from public.project_docs where project_id = $1`, [project])).rows.length);
    expect(await count(KARIM, WAREHOUSE)).toBeGreaterThanOrEqual(3);
    expect(await count(ALICE, WAREHOUSE)).toBe(0);
    expect(await as(ALICE, async (tx) => (await tx.query(`select 1 from public.project_doc_versions`)).rows.length)).toBe(0);
    const sami = await as(SAMI, async (tx) => ({
      own: await attempt(tx, `insert into public.project_docs (org_id, project_id, title) values ($1, $2, 'Scope')`, [ORG, PROJECT]),
      other: await attempt(tx, `insert into public.project_docs (org_id, project_id, title) values ($1, $2, 'Sneaky')`, [ORG, WAREHOUSE]),
    }));
    expect(sami.own).toBe("ok");
    expect(sami.other).toMatch(/row-level security/);
  });

  it("keeps the previous text on every save and stamps who edited it", async () => {
    const r = await as(KARIM, async (tx) => {
      const before = await one<{ body: string }>(tx, `select body from public.project_docs where id = $1`, [ROLLOUT]);
      await tx.query(`update public.project_docs set body = 'New plan' where id = $1`, [ROLLOUT]);
      await tx.query(`update public.project_docs set parent_id = null where id = $1`, [ROLLOUT]); // no text change: no version
      const doc = await one<{ updated_by: string; created_by: string }>(tx, `select updated_by, created_by from public.project_docs where id = $1`, [ROLLOUT]);
      const versions = (await tx.query<{ body: string }>(`select body from public.project_doc_versions where doc_id = $1 order by created_at desc`, [ROLLOUT])).rows;
      const forged = await attempt(tx, `update public.project_docs set updated_by = $2 where id = $1`, [ROLLOUT, LEILA]);
      return { before: before.body, doc, versions, forged };
    });
    expect(r.doc).toEqual({ updated_by: KARIM, created_by: LEILA });
    expect(r.versions).toHaveLength(2);
    expect(r.versions[0]!.body).toBe(r.before);
    expect(r.forged).toMatch(/permission denied/);
  });

  it("nests pages one level deep, inside the same project", async () => {
    const r = await as(LEILA, async (tx) => {
      const child = "70d00000-0000-4000-a000-000000000002", decisions = "70d00000-0000-4000-a000-000000000003";
      return {
        grandchild: await attempt(tx, `insert into public.project_docs (org_id, project_id, parent_id, title) values ($1, $2, $3, 'Too deep')`, [ORG, WAREHOUSE, child]),
        crossProject: await attempt(tx, `insert into public.project_docs (org_id, project_id, parent_id, title) values ($1, $2, $3, 'Elsewhere')`, [ORG, PROJECT, decisions]),
        parentUnder: await attempt(tx, `update public.project_docs set parent_id = $2 where id = $1`, [ROLLOUT, decisions]),
        ok: await attempt(tx, `insert into public.project_docs (org_id, project_id, parent_id, title) values ($1, $2, $3, 'Fine')`, [ORG, WAREHOUSE, decisions]),
      };
    });
    expect(r.grandchild).toMatch(/top-level page/);
    expect(r.crossProject).toMatch(/top-level page/);
    expect(r.parentUnder).toMatch(/sub-pages/);
    expect(r.ok).toBe("ok");
  });

  it("lets the author or a project manager delete a page", async () => {
    const r = await asMany(async (tx, become) => {
      await become(KARIM); // member, not the author
      const agent = (await tx.query(`delete from public.project_docs where id = $1 returning 1`, [ROLLOUT])).rows.length;
      const { id } = await one<{ id: string }>(tx, `insert into public.project_docs (org_id, project_id, title) values ($1, $2, 'Mine') returning id`, [ORG, WAREHOUSE]);
      const own = (await tx.query(`delete from public.project_docs where id = $1 returning 1`, [id])).rows.length;
      await become(LEILA);
      const lead = (await tx.query(`delete from public.project_docs where id = $1 returning 1`, [ROLLOUT])).rows.length;
      return { agent, own, lead };
    });
    expect(r).toEqual({ agent: 0, own: 1, lead: 1 });
  });
});

describe("audit and isolation", () => {
  it("audits uploads and doc edits, without doc bodies", async () => {
    const rows = await asMany(async (tx, become) => {
      await become(ALICE);
      const name = path("ticket", aliceTicket);
      await put(tx, name, ALICE);
      await attach(tx, "ticket", aliceTicket, name);
      await become(KARIM);
      await tx.query(`update public.project_docs set title = 'Rollout plan v2', body = 'secret-ish' where id = $1`, [ROLLOUT]);
      await become(NADIA);
      return (await tx.query<{ entity: string; action: string; actor_id: string; after: Record<string, unknown> }>(
        `select entity, action, actor_id, after from public.audit_log where entity in ('attachments', 'project_docs') and actor_id is not null order by id`)).rows;
    });
    expect(rows.map((x) => `${x.entity}:${x.action}:${x.actor_id}`)).toEqual([`attachments:insert:${ALICE}`, `project_docs:update:${KARIM}`]);
    expect(rows[1]!.after).toMatchObject({ title: "Rollout plan v2" });
    expect(rows[1]!.after).not.toHaveProperty("body");
  });

  it("shows a second org none of Atlas's files or docs", async () => {
    const r = await asMany(async (tx, become) => {
      await tx.query(`insert into auth.users (id, email) values ($1, 'x@other.test')`, [STRANGER]);
      await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Other', 'other')`, [OTHER_ORG]);
      await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [OTHER_ORG, STRANGER]);
      await become(ALICE);
      const name = path("ticket", aliceTicket);
      await put(tx, name, ALICE);
      await attach(tx, "ticket", aliceTicket, name);
      await become(STRANGER);
      return {
        objects: await canSee(tx, name),
        attachments: (await tx.query(`select 1 from public.attachments`)).rows.length,
        docs: (await tx.query(`select 1 from public.project_docs`)).rows.length,
        versions: (await tx.query(`select 1 from public.project_doc_versions`)).rows.length,
        upload: await put(tx, path("ticket", aliceTicket), STRANGER),
        doc: await attempt(tx, `insert into public.project_docs (org_id, project_id, title) values ($1, $2, 'x')`, [OTHER_ORG, WAREHOUSE]),
      };
    });
    expect(r).toMatchObject({ objects: false, attachments: 0, docs: 0, versions: 0 });
    expect(r.upload).toMatch(/row-level security/);
    expect(r.doc).toMatch(/row-level security/);
  });
});
