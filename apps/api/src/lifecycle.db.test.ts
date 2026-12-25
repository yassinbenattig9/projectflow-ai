/** Leaving, moving approvals, deleting a workspace, exporting it, erasing a person. Harness: src/test/db.ts. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, ORG, SAMI, SARAH, asMany, bootDb, fails, one } from "./test/db";

beforeAll(bootDb, 120_000);

const OTHER = "00000000-0000-4000-a000-0000000000f7";
const BOB = "10000000-0000-4000-a000-0000000000f7";

async function attempt(tx: Transaction, sql: string, params: unknown[] = []) {
  await tx.exec("savepoint s");
  try { await tx.query(sql, params); await tx.exec("release savepoint s"); return "ok"; }
  catch (e) { await tx.exec("rollback to savepoint s"); return String(e); }
}
/** Back to the owner role with no signed-in user, to look at or prepare anything. */
const root = async (tx: Transaction) => { await tx.exec("reset role"); await tx.query(`select set_config('request.jwt.claims', '', true)`); };
const service = async (tx: Transaction) => {
  await tx.exec("reset role"); await tx.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`); await tx.exec("set local role service_role");
};
const list = async <T>(tx: Transaction, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows;
/** A second workspace whose admin is Bob. */
async function other(tx: Transaction) {
  await root(tx);
  await tx.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'bob@other.test', '{"full_name":"Bob"}')`, [BOB]);
  await tx.query(`insert into public.profiles (id, full_name) values ($1, 'Bob') on conflict (id) do nothing`, [BOB]);
  await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Other', 'other-f7')`, [OTHER]);
  await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [OTHER, BOB]);
}
async function ticket(tx: Transaction, become: (u: string) => Promise<void>, assignee: string | null = KARIM) {
  await become(ALICE);
  const { id } = await one<{ id: string }>(tx, `insert into public.tickets (org_id, title, requester_id) values ($1, 'Lifecycle ticket', $2) returning id`, [ORG, ALICE]);
  if (assignee) { await become(LEILA); await tx.query(`update public.tickets set assignee_id = $2 where id = $1`, [id, assignee]); }
  return id;
}
const askApproval = async (tx: Transaction, id: string, who: string, step: number | null = null) =>
  (await one<{ id: string }>(tx, `select id from public.request_approval($1, array[$2]::uuid[], $3)`, [id, who, step])).id;

describe("leaving a workspace", () => {
  it("hands every open item to the successor", async () => {
    await asMany(async (tx, become) => {
      const id = await ticket(tx, become);
      const { id: pending } = { id: await ticket(tx, become) };
      await become(KARIM);
      await tx.query(`update public.tickets set status = 'in_progress' where id = $1`, [pending]);
      await tx.query(`update public.tickets set status = 'pending_user' where id = $1`, [pending]);
      await become(LEILA);
      const step = await askApproval(tx, id, KARIM);
      await root(tx);
      await tx.query(`insert into public.tasks (id, org_id, title, created_by) values ('50000000-0000-4000-a000-0000000000f7', $1, 'T', $2)`, [ORG, LEILA]);
      await tx.query(`insert into public.task_assignees (task_id, user_id) values ('50000000-0000-4000-a000-0000000000f7', $1)`, [KARIM]);
      await tx.query(`insert into public.projects (org_id, title, owner_id) values ($1, 'Karims project', $2)`, [ORG, KARIM]);
      await tx.query(`insert into public.teams (org_id, name, lead_id) values ($1, 'Handover team', $2)`, [ORG, KARIM]);
      await become(LEILA);
      const { p } = await one<{ p: Record<string, number> }>(tx, `select public.offboard_preview($1, $2) p`, [ORG, KARIM]);
      for (const k of ["tickets", "tasks", "projects", "approvals", "teams"]) expect(p[k], k).toBeGreaterThan(0);
      await tx.query(`select public.offboard_member($1, $2, $3)`, [ORG, KARIM, SARAH]);
      await root(tx);
      const left = await one(tx, `select
        (select count(*)::int from public.tickets where assignee_id = $1 and status in ('assigned','in_progress','pending_user')) tickets,
        (select count(*)::int from public.task_assignees a join public.tasks k on k.id = a.task_id where a.user_id = $1 and k.status <> 'done') tasks,
        (select count(*)::int from public.projects where owner_id = $1) projects,
        (select count(*)::int from public.ticket_approvals where approver_id = $1 and decision = 'pending') approvals,
        (select count(*)::int from public.memberships where user_id = $1) memberships`, [KARIM]);
      expect(left).toEqual({ tickets: 0, tasks: 0, projects: 0, approvals: 0, memberships: 0 });
      expect((await list(tx, `select status, assignee_id from public.tickets where id = any ($1::uuid[]) order by status`, [`{${id},${pending}}`])))
        .toEqual([{ status: "assigned", assignee_id: SARAH }, { status: "pending_user", assignee_id: SARAH }]);
      expect(await one(tx, `select approver_id from public.ticket_approvals where id = $1`, [step])).toEqual({ approver_id: SARAH });
      expect(await one(tx, `select lead_id from public.teams where name = 'Handover team'`)).toEqual({ lead_id: SARAH });
      expect(await one(tx, `select owner_id from public.projects where title = 'Karims project'`)).toEqual({ owner_id: SARAH });
      expect((await list(tx, `select 1 from public.ticket_events where ticket_id = $1 and type = 'approval_reassigned'`, [id])).length).toBe(1);
      expect((await list(tx, `select 1 from public.notifications where user_id = $1 and type = 'approval_requested' and entity_id = $2`, [SARAH, id])).length).toBe(1);
    });
  });

  it("without a successor, or by a plain delete, work goes back to the queue and never to the leaver", async () => {
    await asMany(async (tx, become) => {
      const id = await ticket(tx, become);
      await become(LEILA);
      const step = await askApproval(tx, id, KARIM);
      expect(await attempt(tx, `delete from public.memberships where org_id = $1 and user_id = $2`, [ORG, KARIM])).toBe("ok");
      await root(tx);
      const t = await one<{ status: string; assignee_id: string | null }>(tx, `select status, assignee_id from public.tickets where id = $1`, [id]);
      expect(["queued", "assigned"]).toContain(t.status);
      expect(t.assignee_id).not.toBe(KARIM);
      expect(await one(tx, `select approver_id from public.ticket_approvals where id = $1`, [step])).toEqual({ approver_id: NADIA }); // not Leila: she asked for it
    });
  });

  it("lets people leave by themselves, but not the last admin, nobody remove an admin without being one, and no outsider look", async () => {
    await asMany(async (tx, become) => {
      await other(tx);
      await become(KARIM);
      expect(await attempt(tx, `select public.offboard_member($1, $2)`, [ORG, SARAH])).toMatch(/not allowed/);
      expect(await attempt(tx, `select public.offboard_preview($1, $2)`, [ORG, SARAH])).toMatch(/not allowed/);
      expect(await attempt(tx, `select public.offboard_member($1, $2, $3)`, [ORG, KARIM, ALICE])).toMatch(/support staff/);
      expect(await attempt(tx, `select public.offboard_member($1, $2, $3)`, [ORG, KARIM, BOB])).toMatch(/support staff/);
      expect(await attempt(tx, `select public.offboard_member($1, $2, $3)`, [ORG, KARIM, SARAH])).toBe("ok");
      expect(await list(tx, `select 1 from public.tickets`)).toEqual([]);
      await become(LEILA);
      expect(await attempt(tx, `select public.offboard_member($1, $2)`, [ORG, NADIA])).toMatch(/only an admin/);
      await become(NADIA);
      expect(await attempt(tx, `select public.offboard_member($1, $2)`, [ORG, NADIA])).toMatch(/at least one admin/);
      await become(BOB);
      expect(await attempt(tx, `select public.offboard_member($1, $2)`, [ORG, SAMI])).toMatch(/not allowed/);
      expect(await attempt(tx, `select public.hand_over($1, $2, $3)`, [ORG, SAMI, BOB])).toMatch(/permission denied/);
    });
  });

  it("reopening a ticket whose engineer has left sends it to the queue", async () => {
    await asMany(async (tx, become) => {
      const id = await ticket(tx, become);
      await become(KARIM);
      await tx.query(`update public.tickets set status = 'in_progress' where id = $1`, [id]);
      await tx.query(`update public.tickets set status = 'resolved' where id = $1`, [id]);
      await tx.query(`select public.offboard_member($1, $2)`, [ORG, KARIM]);
      await become(ALICE);
      await tx.query(`update public.tickets set status = 'in_progress' where id = $1`, [id]);
      const t = await one<{ status: string; assignee_id: string | null }>(tx, `select status, assignee_id from public.tickets where id = $1`, [id]);
      expect(t.assignee_id).not.toBe(KARIM);
      expect(["queued", "assigned"]).toContain(t.status);
    });
  });
});

describe("moving an approval", () => {
  it("is reassigned by a lead, delegated by its approver, withdrawn by who asked, and nobody else", async () => {
    await asMany(async (tx, become) => {
      await other(tx);
      const id = await ticket(tx, become);
      await become(KARIM);
      const a = await askApproval(tx, id, SAMI), b = await askApproval(tx, id, NADIA, 2);
      const move = (to: string | null) => attempt(tx, `select public.reassign_approval($1, $2)`, [a, to]);
      expect(await move(SARAH)).toMatch(/only the approver or a manager/); // asked for it, but isn't its approver
      await become(BOB);
      expect(await move(BOB)).toMatch(/only the approver or a manager/);
      expect(await attempt(tx, `select public.withdraw_approval($1)`, [a])).toMatch(/only the person who asked/);
      await become(SAMI);
      expect(await move(ALICE)).toMatch(/requester cannot approve/);
      expect(await move(BOB)).toMatch(/must be members/);
      expect(await move(SARAH)).toBe("ok");
      await become(LEILA);
      expect(await move(SARAH)).toMatch(/already an approver/);
      expect(await move(SAMI)).toBe("ok");
      await become(SARAH);
      expect(await attempt(tx, `select public.decide_approval($1, true)`, [a])).toMatch(/named approver/);
      await become(KARIM);
      expect(await attempt(tx, `update public.tickets set status = 'in_progress' where id = $1`, [id])).toMatch(/waiting for approval/);
      expect(await attempt(tx, `select public.withdraw_approval($1)`, [a])).toMatch(/you work on this ticket/); // asked for it, but the work is his
      await become(LEILA);
      expect(await attempt(tx, `select public.withdraw_approval($1)`, [a])).toBe("ok");
      await root(tx); // step 2 is up now, and its approver was told
      expect((await list(tx, `select 1 from public.notifications where user_id = $1 and type = 'approval_requested' and entity_id = $2`, [NADIA, id])).length).toBe(1);
      await become(LEILA);
      expect(await attempt(tx, `select public.withdraw_approval($1)`, [b])).toBe("ok");
      await become(KARIM);
      expect(await attempt(tx, `update public.tickets set status = 'in_progress' where id = $1`, [id])).toBe("ok");
      expect((await list<{ type: string }>(tx, `select type from public.ticket_events where ticket_id = $1 and type in ('approval_delegated','approval_reassigned','approval_withdrawn')`, [id])).map((e) => e.type).sort())
        .toEqual(["approval_delegated", "approval_reassigned", "approval_withdrawn", "approval_withdrawn"]);
    });
  });
});

describe("deleting a workspace", () => {
  it("needs an admin and the exact name, then is read-only and restorable", async () => {
    await asMany(async (tx, become) => {
      const id = await ticket(tx, become);
      const { name } = await one<{ name: string }>(tx, `select name from public.organizations where id = $1`, [ORG]);
      await become(LEILA);
      expect(await attempt(tx, `select public.workspace_delete($1, $2)`, [ORG, name])).toMatch(/only an admin/);
      expect(await attempt(tx, `update public.organizations set delete_after = now() where id = $1`, [ORG])).toMatch(/permission denied/);
      await become(NADIA);
      expect(await attempt(tx, `select public.workspace_delete($1, 'nope')`, [ORG])).toMatch(/exact name/);
      expect(await attempt(tx, `select public.workspace_delete($1, $2)`, [ORG, name])).toBe("ok");
      for (const [who, sql] of [
        [NADIA, `update public.organizations set name = 'X2' where id = '${ORG}'`],
        [KARIM, `update public.tickets set status = 'in_progress' where id = '${id}'`],
        [KARIM, `insert into public.ticket_comments (ticket_id, author_id, body) values ('${id}', '${KARIM}', 'hi')`],
        [ALICE, `insert into public.tickets (org_id, title, requester_id) values ('${ORG}', 'New one', '${ALICE}')`],
        [KARIM, `delete from public.task_assignees`],
      ] as const) { await become(who); expect(await attempt(tx, sql), sql).toMatch(/read-only/); }
      expect((await list(tx, `select 1 from public.tickets where id = $1`, [id])).length).toBe(1);
      await root(tx); // the jobs leave it alone and don't fail
      await tx.query(`select public.run_sla_monitor()`);
      await tx.query(`select public.run_automations()`);
      await service(tx);
      expect(await attempt(tx, `select public.purge_workspace($1)`, [ORG])).toMatch(/not due/);
      expect(await list(tx, `select * from public.workspaces_to_purge()`)).toEqual([]);
      await become(LEILA);
      expect(await attempt(tx, `select public.workspace_restore($1)`, [ORG])).toMatch(/only an admin/);
      await become(NADIA);
      expect(await attempt(tx, `select public.workspace_restore($1)`, [ORG])).toBe("ok");
      await become(KARIM);
      expect(await attempt(tx, `update public.tickets set status = 'in_progress' where id = $1`, [id])).toBe("ok");
    });
  });

  it("purges a fully populated workspace, and only that one", async () => {
    await asMany(async (tx, become) => {
      await other(tx);
      await become(BOB);
      await tx.query(`insert into public.tickets (org_id, title, requester_id) values ($1, 'Bobs own', $2)`, [OTHER, BOB]);
      const id = await ticket(tx, become);
      await become(KARIM);
      await askApproval(tx, id, SAMI);
      await root(tx);
      const f = await one<{ id: string }>(tx, `insert into public.field_defs (org_id, key, label, type) values ($1, 'cost_centre', 'Cost centre', 'text') returning id`, [ORG]);
      await tx.query(`insert into public.ticket_field_values (ticket_id, field_id, value) values ($1, $2, '"A1"')`, [id, f.id]);
      const c = await one<{ id: string }>(tx, `insert into public.contacts (org_id, email, full_name) values ($1, 'zoe@client.test', 'Zoe') returning id`, [ORG]);
      await tx.query(`select set_config('pf.system', 'on', true)`);
      const ct = await one<{ id: string }>(tx, `insert into public.tickets (org_id, title, contact_id) values ($1, 'From Zoe', $2) returning id`, [ORG, c.id]);
      await tx.query(`insert into public.ticket_comments (ticket_id, contact_id, body) values ($1, $2, 'hello')`, [ct.id, c.id]);
      const cat = await one<{ id: string }>(tx, `insert into public.time_categories (org_id, name) values ($1, 'Purge category') returning id`, [ORG]);
      await tx.query(`insert into public.time_entries (org_id, user_id, category_id, started_at, ended_at) values ($1, $2, $3, now() - interval '1 hour', now())`, [ORG, KARIM, cat.id]);
      const path = `${ORG}/ticket/${id}/a.txt`;
      await tx.query(`insert into public.attachments (org_id, entity_type, entity_id, storage_path, filename, size_bytes, mime_type, uploaded_by) values ($1, 'ticket', $2, $3, 'a.txt', 3, 'text/plain', $4)`, [ORG, id, path, KARIM]);
      await tx.query(`insert into storage.objects (bucket_id, name) values ('attachments', $1), ('attachments', $2)`, [path, `${OTHER}/ticket/x/b.txt`]);
      for (const t of ["automation_rules", "projects", "tasks", "kb_articles", "time_entries", "ticket_field_values", "contacts"])
        expect((await list(tx, `select 1 from public.${t} limit 1`)).length, t).toBe(1);
      await tx.query(`select set_config('pf.system', '', true), set_config('pf.lifecycle', 'on', true)`);
      await tx.query(`update public.organizations set delete_after = now() - interval '1 minute' where id = $1`, [ORG]);
      await tx.query(`select set_config('pf.lifecycle', '', true)`);

      await become(NADIA);
      expect(await attempt(tx, `select public.purge_workspace($1)`, [ORG])).toMatch(/permission denied/);
      expect(await attempt(tx, `select public.workspace_restore($1)`, [ORG])).toMatch(/14 days are over/);
      await service(tx);
      expect(await list(tx, `select * from public.workspaces_to_purge()`)).toEqual([{ org_id: ORG }]);
      expect(await list(tx, `select * from public.workspace_files($1)`, [ORG])).toEqual([{ name: path }]);
      expect(await attempt(tx, `select public.purge_workspace($1)`, [ORG])).toMatch(/delete the files/);
      await tx.query(`delete from storage.objects where name = $1`, [path]);
      let done = false;
      for (let i = 0; i < 60 && !done; i++) done = (await one<{ d: boolean }>(tx, `select public.purge_workspace($1) d`, [ORG])).d;
      expect(done).toBe(true);
      await root(tx);
      const tables = await list<{ table_name: string }>(tx, `select c.table_name from information_schema.columns c join information_schema.tables b using (table_schema, table_name)
        where c.table_schema = 'public' and c.column_name = 'org_id' and b.table_type = 'BASE TABLE'`);
      for (const { table_name } of tables) expect(await list(tx, `select 1 from public.${table_name} where org_id = $1 limit 1`, [ORG]), table_name).toEqual([]);
      expect(await one(tx, `select (select count(*)::int from public.tickets) t, (select count(*)::int from public.organizations) o, (select count(*)::int from storage.objects) f`)).toEqual({ t: 1, o: 1, f: 1 });
    });
  });
});

describe("export", () => {
  const allowed = ["organizations", "memberships", "contacts", "tickets", "ticket_comments", "ticket_field_values", "projects", "tasks", "task_assignees", "time_entries",
    "kb_articles", "invitations", "attachments", "audit_log", "user_skills", "sla_policies"];
  it("pages past 1,000 rows without gaps or repeats, records itself, and hides secrets", async () => {
    await asMany(async (tx, become) => {
      await other(tx);
      await tx.query(`insert into public.contacts (org_id, email) select $1, 'c' || n || '@x.test' from generate_series(1, 1203) n`, [ORG]);
      await tx.query(`insert into public.contacts (org_id, email) values ($1, 'secret@other.test')`, [OTHER]);
      const want = (await one<{ n: number }>(tx, `select count(*)::int n from public.contacts where org_id = $1`, [ORG])).n;
      await become(LEILA);
      expect(await attempt(tx, `select public.export_start($1)`, [ORG])).toMatch(/only an admin/);
      await become(NADIA);
      const { e } = await one<{ e: number }>(tx, `select public.export_start($1) e`, [ORG]);
      const all = async (t: string) => {
        const rows: Record<string, unknown>[] = [];
        for (let after: string | null = null; ;) {
          const { p }: { p: { rows: Record<string, unknown>[]; next: string | null } } = await one(tx, `select public.export_page($1, $2, $3) p`, [e, t, after]);
          rows.push(...p.rows);
          if (!(after = p.next)) return rows;
        }
      };
      const contacts = await all("contacts");
      expect(contacts.length).toBe(want);
      expect(new Set(contacts.map((c) => c.id)).size).toBe(want);
      expect(JSON.stringify(contacts)).not.toContain("secret@other.test");
      for (const t of allowed) await all(t);
      expect((await all("audit_log")).some((a) => a.entity === "workspace_export")).toBe(true);
      expect((await all("memberships"))[0]).toHaveProperty("email");
      expect(JSON.stringify(await all("invitations"))).not.toContain('"token"');
      for (const t of ["api_keys", "mail_outbox", "copilot_messages", "tickets; drop table x"]) expect(await attempt(tx, `select public.export_page($1, $2)`, [e, t])).toMatch(/cannot be exported/);
      await become(BOB);
      expect(await attempt(tx, `select public.export_page($1, 'tickets')`, [e])).toMatch(/only an admin/);
      await become(LEILA);
      expect(await attempt(tx, `select public.export_page($1, 'tickets')`, [e])).toMatch(/only an admin/);
    });
  });
  it("leaves no workspace table out by accident", async () => {
    // not the company's own records: secrets, delivery logs, personal settings, working state, billing (Stripe holds the invoices)
    const skipped = ["api_idempotency", "api_keys", "automation_marks", "automation_project_health", "automation_runs", "autopilot_runs", "autopilot_settings", "billing_requests",
      "contact_links", "copilot_messages", "copilot_threads", "email_intake_settings", "email_outbox", "import_items", "import_rows", "import_tx", "imports", "item_views",
      "kb_deflections", "kb_votes", "leave_availability_marks", "mail_excess", "mail_inbound", "mail_inboxes", "mail_outbox", "mail_suppressions", "notification_prefs", "notification_settings", "notifications",
      "org_usage", "portal_settings", "report_pins", "security_settings", "subscriptions", "ticket_batches", "usage_notices", "webhook_deliveries", "webhook_endpoints", "workspace_domains"];
    await asMany(async (tx) => {
      const { rows } = await tx.query<{ t: string }>(`select c.relname t from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'org_id'
        where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
          and strpos((select prosrc from pg_proc where proname = 'export_page'), quote_literal(c.relname)) = 0`);
      expect(rows.map((r) => r.t).filter((t) => !skipped.includes(t))).toEqual([]);
    });
  });
  it("every table on the list can be read", async () => {
    await asMany(async (tx, become) => {
      const src = (await one<{ s: string }>(tx, `select prosrc s from pg_proc where proname = 'export_page'`)).s;
      const names = [...src.match(/array\[('organizations'[^\]]+)\]/)![1]!.matchAll(/'(\w+)'/g)].map((m) => m[1]!);
      await become(NADIA);
      const { e } = await one<{ e: number }>(tx, `select public.export_start($1) e`, [ORG]);
      for (const t of names) expect(await attempt(tx, `select public.export_page($1, $2, null)`, [e, t]), t).toBe("ok");
    });
  });
});

describe("erasing a person", () => {
  it("refuses the last admin, then anonymises in place and keeps the company's records", async () => {
    await asMany(async (tx, become) => {
      const id = await ticket(tx, become);
      await become(KARIM);
      await tx.query(`insert into public.ticket_comments (ticket_id, author_id, body) values ($1, $2, 'On it')`, [id, KARIM]);
      expect(await attempt(tx, `select public.erase_account($1)`, [KARIM])).toMatch(/permission denied/);
      const mine = (await one<{ d: Record<string, unknown[]> }>(tx, `select public.my_personal_data() d`)).d;
      expect(mine.ticket_comments!.length).toBeGreaterThan(0);
      expect((mine.memberships as { user_id: string }[]).every((m) => m.user_id === KARIM)).toBe(true);
      await root(tx);
      await tx.query(`insert into public.copilot_threads (org_id, user_id, title) values ($1, $2, 'private')`, [ORG, KARIM]);
      await service(tx);
      expect(await attempt(tx, `select public.erase_account($1)`, [NADIA])).toMatch(/you are the last admin of .+: name another admin/);
      expect(await attempt(tx, `select public.erase_account($1)`, [KARIM])).toBe("ok");
      expect(await attempt(tx, `select public.erase_account($1)`, [KARIM])).toBe("ok");
      await root(tx);
      expect(await one(tx, `select full_name, title from public.profiles where id = $1`, [KARIM])).toEqual({ full_name: "Deleted user", title: null });
      expect(await one(tx, `select (select count(*)::int from public.copilot_threads where user_id = $1) c, (select count(*)::int from public.memberships where user_id = $1) m,
        (select count(*)::int from auth.identities where user_id = $1) i, (select count(*)::int from public.ticket_comments where ticket_id = $2 and author_id = $1) k`, [KARIM, id])).toEqual({ c: 0, m: 0, i: 0, k: 1 });
    });
  });
  it("gives a former member their own data, without the workspace's internal notes and article texts", async () => {
    await asMany(async (tx, become) => {
      const id = await ticket(tx, become);
      await become(KARIM);
      for (const internal of [false, true]) await tx.query(`insert into public.ticket_comments (ticket_id, author_id, body, is_internal) values ($1, $2, 'word', $3)`, [id, KARIM, internal]);
      type Mine = { left_out: string[]; ticket_comments: { ticket_id: string; is_internal: boolean }[]; kb_articles: Record<string, unknown>[] };
      const mine = async () => { const { d } = await one<{ d: Mine }>(tx, `select public.my_personal_data() d`); return { ...d, notes: d.ticket_comments.filter((x) => x.ticket_id === id).map((x) => x.is_internal).sort() }; };
      const before = await mine();
      expect(before.notes).toEqual([false, true]);
      expect(before.left_out).toEqual([]);
      expect(before.kb_articles[0]).toHaveProperty("body");
      await root(tx);
      await tx.query(`delete from public.memberships where user_id = $1`, [KARIM]);
      await become(KARIM);
      const after = await mine();
      expect(after.notes).toEqual([false]);
      expect(after.kb_articles).toHaveLength(before.kb_articles.length);
      expect(after.kb_articles[0]).not.toHaveProperty("body");
    });
  });
  it("leaves other people's records alone when nobody proved the address is theirs (Supabase confirms it by itself while 'Confirm email' is off)", async () => {
    await asMany(async (tx, become) => {
      await other(tx);
      const victim = async (confirmed: boolean) => {
        await root(tx);
        const id = confirmed ? "10000000-0000-4000-a000-0000000000d1" : "10000000-0000-4000-a000-0000000000d2", email = `${confirmed ? "real" : "claimed"}@client.test`;
        await tx.query(`insert into auth.users (id, email, email_confirmed_at, confirmation_sent_at) values ($1, $2, now(), case when $3 then now() end)`, [id, email, confirmed]);
        await tx.query(`insert into public.profiles (id, full_name) values ($1, 'X') on conflict (id) do nothing`, [id]);
        await tx.query(`insert into public.mail_outbox (org_id, to_email, template, lang, data) values ($1, $2, 'notification', 'en', '{}')`, [ORG, email]);
        await service(tx);
        expect(await attempt(tx, `select public.erase_account($1)`, [id])).toBe("ok");
        await root(tx);
        return (await list(tx, `select 1 from public.mail_outbox where to_email = $1`, [email])).length;
      };
      expect(await victim(false)).toBe(1);
      expect(await victim(true)).toBe(0);
      await become(ALICE);
    });
  });
  it("lets a lead erase a contact, mail and audit copies included", async () => {
    await asMany(async (tx, become) => {
      await other(tx);
      const c = await one<{ id: string }>(tx, `insert into public.contacts (org_id, email, full_name) values ($1, 'zoe@client.test', 'Zoe Client') returning id`, [ORG]);
      await become(KARIM);
      expect(await attempt(tx, `select public.erase_contact($1)`, [c.id])).toMatch(/only a manager/);
      await become(BOB);
      expect(await attempt(tx, `select public.erase_contact($1)`, [c.id])).toMatch(/only a manager/);
      await become(LEILA);
      await tx.query(`select public.erase_contact($1)`, [c.id]);
      await root(tx);
      const traces = await list(tx, `select to_jsonb(contacts) from public.contacts where to_jsonb(contacts)::text ~ 'Zoe|zoe@' union all select to_jsonb(audit_log) from public.audit_log where to_jsonb(audit_log)::text ~ 'Zoe|zoe@'`);
      expect(traces).toEqual([]);
    });
  });
});

describe("auto-close delays", () => {
  it("follow the workspace's settings", async () => {
    await asMany(async (tx, become) => {
      const id = await ticket(tx, become);
      await become(KARIM);
      await tx.query(`update public.tickets set status = 'in_progress' where id = $1`, [id]);
      await tx.query(`update public.tickets set status = 'resolved' where id = $1`, [id]);
      const run = async () => { await root(tx); await tx.query(`select public.run_sla_monitor()`); return (await one<{ status: string }>(tx, `select status from public.tickets where id = $1`, [id])).status; };
      await root(tx);
      await tx.exec(`set local session_replication_role = replica`);
      await tx.query(`update public.tickets set resolved_at = now() - interval '30 hours' where id = $1`, [id]);
      await tx.exec(`set local session_replication_role = origin`);
      expect(await run()).toBe("resolved");
      await become(LEILA);
      await tx.query(`update public.organizations set auto_close_resolved_hours = 24 where id = $1`, [ORG]);
      await fails(tx.exec("savepoint f").then(() => tx.query(`update public.organizations set auto_close_pending_days = 0 where id = $1`, [ORG])), /check constraint/);
      await tx.exec("rollback to savepoint f");
      expect(await run()).toBe("closed");
    });
  });
});
