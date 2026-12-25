/** Core database rules (tickets, routing, projects, board). Harness: src/test/db.ts. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, OMAR, ORG, PROJECT, SAMI, SARAH, as, asMany, asRole, bootDb, db, fails, id, one } from "./test/db";
import { root } from "./test/db";

beforeAll(bootDb, 120_000);

describe("schema + seed", () => {
  it("loads the demo organisation", async () => {
    const r = await db.query<{ n: number; live: number; assigned: number }>(`
      select count(*)::int n,
             count(*) filter (where status not in ('closed','cancelled'))::int live,
             count(*) filter (where status in ('assigned','in_progress') and assignee_id is not null)::int assigned
      from public.tickets`);
    expect(r.rows[0]!.n).toBeGreaterThan(240);
    expect(r.rows[0]!.live).toBeGreaterThan(0);
    expect(r.rows[0]!.assigned).toBeGreaterThan(0);
    const created = await db.query(`select 1 from public.tickets where created_at > now()`);
    expect(created.rows).toHaveLength(0);
  });

  it("gives every new auth user a profile", async () => {
    const names = await asMany(async (tx) => {
      const out: string[] = [];
      for (const [email, meta] of [[null, {}], ["jo.doe@corp.test", {}], ["x@corp.test", { full_name: "Jo Doe" }]] as const) {
        const { id: uid } = await one<{ id: string }>(tx,
          `insert into auth.users (id, email, raw_user_meta_data) values (gen_random_uuid(), $1, $2) returning id`, [email, meta]);
        const r = await tx.query<{ full_name: string }>(`select full_name from public.profiles where id = $1`, [uid]);
        out.push(...r.rows.map((x) => x.full_name));
      }
      return out;
    });
    expect(names).toEqual(["New user", "jo.doe", "Jo Doe"]);
  });

  it("exposes only the intended functions and columns to signed-in users", async () => {
    const fns = await db.query<{ proname: string }>(`
      select distinct p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosecdef and p.prorettype <> 'trigger'::regtype
        and has_function_privilege('authenticated', p.oid, 'execute') order by 1`);
    // core functions, plus whatever each feature migration declares on a "-- @exposes: a, b" line
    const declared = readdirSync(join(root, "migrations")).flatMap((f) =>
      [...readFileSync(join(root, "migrations", f), "utf8").matchAll(/^-- @exposes: (.+)$/gm)].flatMap((m) => m[1]!.split(",").map((x) => x.trim())));
    expect(fns.rows.map((r) => r.proname)).toEqual(
      [...new Set(["is_lead", "is_member", "is_staff", "my_role", "routing_candidates", "set_availability", "shares_org", "start_project", ...declared])].sort());
    const cols = await db.query<{ table_name: string; privilege_type: string; cols: string }>(`
      select table_name, privilege_type, string_agg(column_name, ',' order by column_name) cols
      from information_schema.column_privileges
      where grantee = 'authenticated' and table_name in ('tickets', 'projects') and privilege_type in ('INSERT', 'UPDATE')
      group by 1, 2 order by 1, 2`);
    expect(cols.rows).toEqual([
      { table_name: "projects", privilege_type: "INSERT", cols: "description,domain,org_id,owner_id,title" },
      { table_name: "projects", privilege_type: "UPDATE", cols: "decision_comment,description,domain,status,title" },
      { table_name: "tickets", privilege_type: "INSERT", cols: "application_id,contact_id,description,intervention_type_id,org_id,priority,requester_id,title" },
      { table_name: "tickets", privilege_type: "UPDATE", cols: "application_id,assignee_id,description,intervention_type_id,priority,rating,rating_comment,status,status_id,title" },
    ]);
  });

  it("shows nothing to anonymous visitors", async () => {
    const n = await asRole("anon", null, async (tx) => (await tx.query(`select 1 from public.tickets`)).rows.length);
    expect(n).toBe(0);
  });

  it("lets the API's service role write AI fields", async () => {
    const t = (await db.query<{ id: string }>(`select id from public.tickets where status = 'assigned' limit 1`)).rows[0]!;
    const r = await asRole("service_role", null, async (tx) => {
      await tx.query(`update public.tickets set ai_summary = 'ok', ai_confidence = 0.9, estimated_minutes = 42 where id = $1`, [t.id]);
      return one<{ ai_summary: string; estimated_minutes: number }>(tx, `select ai_summary, estimated_minutes from public.tickets where id = $1`, [t.id]);
    });
    expect(r).toMatchObject({ ai_summary: "ok", estimated_minutes: 42 });
  });
});

describe("tickets", () => {
  it("routes a new request to a qualified, available agent on insert", async () => {
    const t = await as(ALICE, async (tx) => {
      const { id } = await one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description, priority)
        values ($1, $2, 'VPN drops every hour', 'Since Monday', 'normal') returning id`, [ORG, ALICE]);
      return one<{ status: string; assignee_id: string; resolution_due: string }>(tx, `select status, assignee_id, resolution_due from public.tickets where id = $1`, [id]);
    });
    expect(t.status).toBe("assigned");
    expect([KARIM, SARAH, OMAR]).toContain(t.assignee_id);
    expect(t.resolution_due).toBeTruthy();
  });

  it("shows staff the scores routing used, and hides them from requesters", async () => {
    const r = await asMany(async (tx, become) => {
      await become(ALICE);
      const { id } = await one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description, priority, intervention_type_id)
        values ($1, $2, 'Payroll totals wrong', 'Off by cents', 'normal', '30000000-0000-4000-a000-000000000001') returning id`, [ORG, ALICE]);
      const assigned = await one<{ assignee_id: string }>(tx, `select assignee_id from public.tickets where id = $1`, [id]);
      await become(LEILA);
      const rows = (await tx.query<{ user_id: string; score: string; eligible: boolean }>(`select * from public.routing_candidates($1)`, [id])).rows;
      await become(ALICE);
      const denied = await tx.query(`select * from public.routing_candidates($1)`, [id]).then(() => "", (e: Error) => e.message);
      return { assignee: assigned.assignee_id, rows, denied };
    });
    expect(r.rows.map((x) => x.user_id).sort()).toEqual([KARIM, SARAH, OMAR].sort());
    expect(r.rows[0]!.user_id).toBe(r.assignee); // the best eligible score is who got it
    expect(r.rows.find((x) => x.user_id === OMAR)!.eligible).toBe(false); // no payroll skill
    expect(r.denied).toContain("not allowed");
  });

  it("queues when nobody is available, and routes once someone is", async () => {
    const r = await asMany(async (tx, become) => {
      await tx.query(`update public.memberships set availability = 'away' where org_id = $1 and role = 'agent'`, [ORG]);
      await become(ALICE);
      const { id } = await one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description)
        values ($1, $2, 'Printer jam', 'Floor 2') returning id`, [ORG, ALICE]);
      const before = await one<{ status: string }>(tx, `select status from public.tickets where id = $1`, [id]);
      await become(OMAR);
      await tx.query(`select public.set_availability($1, 'available')`, [ORG]);
      const after = await one<{ status: string; assignee_id: string }>(tx, `select status, assignee_id from public.tickets where id = $1`, [id]);
      return { before: before.status, after };
    });
    expect(r.before).toBe("queued");
    expect(r.after).toEqual({ status: "assigned", assignee_id: OMAR });
  });

  it("keeps routing lower-priority work when a busy specialist's backlog fills the queue", async () => {
    const r = await asMany(async (tx, become) => {
      const { id: special } = await one<{ id: string }>(tx, `insert into public.intervention_types (org_id, name, default_minutes, required_level)
        values ($1, 'Only Sarah', 60, 5) returning id`, [ORG]);
      await tx.query(`insert into public.user_skills (org_id, user_id, intervention_type_id, level) values ($3, $1, $2, 5)`, [SARAH, special, ORG]);
      await tx.query(`update public.memberships set availability = 'away' where org_id = $1 and role = 'agent'`, [ORG]);
      await become(ALICE);
      for (let i = 0; i < 30; i++) {
        await tx.query(`insert into public.tickets (org_id, requester_id, title, description, priority, intervention_type_id)
          values ($1, $2, 'Backlog ' || $3, 'x', 'high', $4)`, [ORG, ALICE, i, special]);
      }
      const { id: easy } = await one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description, priority)
        values ($1, $2, 'Keyboard', 'x', 'low') returning id`, [ORG, ALICE]);
      await become(SARAH);
      await tx.query(`select public.set_availability($1, 'available')`, [ORG]); // Sarah fills up on the backlog
      await become(KARIM);
      await tx.query(`select public.set_availability($1, 'available')`, [ORG]);
      return one<{ status: string; assignee_id: string }>(tx, `select status, assignee_id from public.tickets where id = $1`, [easy]);
    });
    expect(r).toEqual({ status: "assigned", assignee_id: KARIM });
  });

  it("does not let a ticket nobody can take block the queue", async () => {
    const r = await asMany(async (tx, become) => {
      // an urgent ticket needing a skill level no agent has, queued ahead of an ordinary one
      const { id: hard } = await one<{ id: string }>(tx, `insert into public.intervention_types (org_id, name, default_minutes, required_level)
        values ($1, 'Mainframe surgery', 60, 5) returning id`, [ORG]);
      await tx.query(`update public.memberships set availability = 'away' where org_id = $1 and role = 'agent'`, [ORG]);
      await become(ALICE);
      const { id: stuck } = await one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description, priority, intervention_type_id)
        values ($1, $2, 'Mainframe down', 'x', 'critical', $3) returning id`, [ORG, ALICE, hard]);
      const { id: easy } = await one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description)
        values ($1, $2, 'Mouse broken', 'x') returning id`, [ORG, ALICE]);
      await become(KARIM);
      await tx.query(`select public.set_availability($1, 'available')`, [ORG]);
      const q = await tx.query<{ id: string; status: string }>(`select id, status from public.tickets where id in ($1, $2)`, [stuck, easy]);
      return Object.fromEntries(q.rows.map((x) => [x.id === stuck ? "stuck" : "easy", x.status]));
    });
    expect(r).toEqual({ stuck: "queued", easy: "assigned" });
  });

  it("does not let a requester write SLA or AI columns", async () => {
    await as(ALICE, async (tx) => {
      await fails(tx.query(`insert into public.tickets (org_id, requester_id, title, description, escalated_at)
        values ($1, $2, 'x', 'y', now())`, [ORG, ALICE]), /permission denied/);
    });
    await as(ALICE, async (tx) => {
      await fails(tx.query(`update public.tickets set resolution_due = now() + interval '9 years' where requester_id = $1`, [ALICE]), /permission denied/);
    });
  });

  it("keeps a second organisation completely separate", async () => {
    const r = await asMany(async (tx, become) => {
      const OTHER = "00000000-0000-4000-a000-0000000000b2", BOB = "10000000-0000-4000-a000-0000000000b2";
      await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Beta', 'beta')`, [OTHER]);
      await tx.query(`insert into auth.users (id, email) values ($1, 'bob@beta.test')`, [BOB]);
      await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'manager')`, [OTHER, BOB]);
      const { id: foreignType } = await one<{ id: string }>(tx,
        `insert into public.intervention_types (org_id, name, default_minutes) values ($1, 'Beta thing', 30) returning id`, [OTHER]);
      const t = await one<{ id: string }>(tx, `select id from public.tickets where org_id = $1 and status = 'assigned' limit 1`, [ORG]);

      const errors: string[] = [];
      const attempt = async (sql: string, params: unknown[]) => {
        await tx.exec("savepoint s");
        try { await tx.query(sql, params); errors.push("allowed"); } catch (e) { errors.push(String(e)); }
        await tx.exec("rollback to savepoint s");
      };
      await become(ALICE);
      await attempt(`insert into public.tickets (org_id, requester_id, title, description, intervention_type_id) values ($1, $2, 'x', 'y', $3)`, [ORG, ALICE, foreignType]);
      await become(LEILA);
      await attempt(`update public.tickets set assignee_id = $2 where id = $1`, [t.id, BOB]);
      await become(BOB);
      await attempt(`select public.start_project($1)`, [PROJECT]);
      const seen = await one<{ t: number; p: number; pr: number }>(tx, `select
        (select count(*) from public.tickets where org_id = $1)::int t,
        (select count(*) from public.projects where org_id = $1)::int p,
        (select count(*) from public.profiles where id <> $2)::int pr`, [ORG, BOB]);
      return { errors, seen };
    });
    expect(r.errors[0]).toMatch(/unknown intervention type/);
    expect(r.errors[1]).toMatch(/support staff of this organization/);
    expect(r.errors[2]).toMatch(/not allowed/);
    expect(r.seen).toEqual({ t: 0, p: 0, pr: 0 });
  });

  it("hides internal notes from the requester but not from staff", async () => {
    const internal = await db.query<{ ticket_id: string; requester_id: string }>(
      `select c.ticket_id, t.requester_id from public.ticket_comments c join public.tickets t on t.id = c.ticket_id where c.is_internal limit 1`);
    const row = internal.rows[0]!;
    const seenByRequester = await as(row.requester_id, (tx) =>
      tx.query(`select 1 from public.ticket_comments where ticket_id = $1 and is_internal`, [row.ticket_id]));
    const seenByLead = await as(LEILA, (tx) =>
      tx.query(`select 1 from public.ticket_comments where ticket_id = $1 and is_internal`, [row.ticket_id]));
    expect(seenByRequester.rows).toHaveLength(0);
    expect(seenByLead.rows.length).toBeGreaterThan(0);
  });

  it("walks the lifecycle: agent starts and resolves, requester closes and rates", async () => {
    const t = (await db.query<{ id: string; assignee_id: string; requester_id: string }>(
      `select id, assignee_id, requester_id from public.tickets where status = 'assigned' limit 1`)).rows[0]!;
    const final = await asMany(async (tx, become) => {
      await become(t.assignee_id);
      await tx.query(`update public.tickets set status = 'in_progress' where id = $1`, [t.id]);
      await tx.query(`update public.tickets set status = 'resolved' where id = $1`, [t.id]);
      await become(t.requester_id);
      await tx.query(`update public.tickets set status = 'closed' where id = $1`, [t.id]);
      await tx.query(`update public.tickets set rating = 5, rating_comment = 'Quick fix' where id = $1`, [t.id]);
      return one<{ status: string; rating: number; resolved_at: string; closed_at: string }>(tx,
        `select status, rating, resolved_at, closed_at from public.tickets where id = $1`, [t.id]);
    });
    expect(final).toMatchObject({ status: "closed", rating: 5 });
    expect(final.resolved_at && final.closed_at).toBeTruthy();
  });

  it("keeps the rating for the requester", async () => {
    const t = (await db.query<{ id: string; assignee_id: string }>(
      `select id, assignee_id from public.tickets where status = 'assigned' limit 1`)).rows[0]!;
    await as(t.assignee_id, (tx) => fails(tx.query(`update public.tickets set rating = 5 where id = $1`, [t.id]), /requester/));
  });

  it("refuses illegal transitions and foreign assignees", async () => {
    const t = (await db.query<{ id: string; requester_id: string }>(
      `select id, requester_id from public.tickets where status = 'assigned' limit 1`)).rows[0]!;
    await as(t.requester_id, async (tx) => {
      await fails(tx.query(`update public.tickets set status = 'resolved' where id = $1`, [t.id]), /not allowed|only staff/);
    });
    await as(LEILA, async (tx) => {
      await fails(tx.query(`update public.tickets set assignee_id = $2 where id = $1`, [t.id, ALICE]), /support staff/);
    });
  });

  it("never offers a released ticket back to the agent who released it", async () => {
    const t = (await db.query<{ id: string; assignee_id: string }>(
      `select id, assignee_id from public.tickets where status = 'in_progress' limit 1`)).rows[0]!;
    const after = await asMany(async (tx, become) => {
      await become(t.assignee_id);
      await tx.query(`update public.tickets set status = 'queued' where id = $1`, [t.id]);
      // a later drain (here: the releaser toggling availability) must not hand it back either
      await tx.query(`select public.set_availability($1, 'away')`, [ORG]);
      await tx.query(`select public.set_availability($1, 'available')`, [ORG]);
      return one<{ assignee_id: string | null; released_by: string }>(tx, `select assignee_id, released_by from public.tickets where id = $1`, [t.id]);
    });
    expect(after.assignee_id).not.toBe(t.assignee_id);
  });

  it("tells managers when a handed-back ticket has nobody else to go to", async () => {
    const r = await asMany(async (tx, become) => {
      const t = await one<{ id: string; assignee_id: string }>(tx, `select id, assignee_id from public.tickets where status = 'in_progress' limit 1`);
      await tx.query(`update public.memberships set availability = 'away' where org_id = $1 and role = 'agent' and user_id <> $2`, [ORG, t.assignee_id]);
      await become(t.assignee_id);
      await tx.query(`update public.tickets set status = 'queued' where id = $1`, [t.id]);
      await tx.exec("reset role");
      const n = await one<{ n: number }>(tx, `select count(*)::int n from public.notifications where entity_id = $1 and title like '%handed back%'`, [t.id]);
      return n.n;
    });
    expect(r).toBeGreaterThanOrEqual(2); // manager + admin
  });

  it("does not bar the original agent when a manager puts a ticket back in the pool", async () => {
    const t = (await db.query<{ id: string }>(`select id from public.tickets where status = 'in_progress' limit 1`)).rows[0]!;
    const r = await as(LEILA, async (tx) => {
      await tx.query(`update public.tickets set status = 'queued' where id = $1`, [t.id]);
      return one<{ released_by: string | null }>(tx, `select released_by from public.tickets where id = $1`, [t.id]);
    });
    expect(r.released_by).toBeNull();
  });

  it("lets only the assignee or a manager edit a ticket, and only a manager lower its priority", async () => {
    const t = (await db.query<{ id: string; assignee_id: string }>(
      `select id, assignee_id from public.tickets where status in ('assigned','in_progress') and priority <> 'low' limit 1`)).rows[0]!;
    const colleague = [KARIM, SARAH, OMAR].find((a) => a !== t.assignee_id)!;
    await as(colleague, (tx) => fails(tx.query(`update public.tickets set title = 'renamed' where id = $1`, [t.id]), /assigned engineer or a manager/));
    await as(t.assignee_id, (tx) => fails(tx.query(`update public.tickets set priority = 'low' where id = $1`, [t.id]), /only a manager can lower/));
    const ok = await as(LEILA, async (tx) => {
      await tx.query(`update public.tickets set priority = 'low' where id = $1`, [t.id]);
      return (await one<{ priority: string }>(tx, `select priority from public.tickets where id = $1`, [t.id])).priority;
    });
    expect(ok).toBe("low");
  });

  it("closes tickets left waiting on the requester for a week, and escalates to managers and admins", async () => {
    const t = (await db.query<{ id: string; assignee_id: string }>(
      `select id, assignee_id from public.tickets where status = 'assigned' limit 1`)).rows[0]!;
    const r = await asMany(async (tx, become) => {
      await become(t.assignee_id);
      await tx.query(`update public.tickets set status = 'in_progress' where id = $1`, [t.id]);
      await tx.query(`update public.tickets set status = 'pending_user' where id = $1`, [t.id]);
      await tx.exec("reset role"); // back to the migration owner to fast-forward time
      await tx.query(`update public.tickets set status_changed_at = now() - interval '8 days' where id = $1`, [t.id]);
      await tx.query(`update public.tickets set updated_at = now() where id = $1`, [t.id]); // unrelated write must not reset the clock
      const urgent = await one<{ id: string }>(tx, `select id from public.tickets where status in ('assigned','in_progress') and id <> $1 limit 1`, [t.id]);
      await tx.query(`update public.tickets set resolution_due = now() - interval '1 hour', escalated_at = null where id = $1`, [urgent.id]);
      await tx.query(`select public.run_sla_monitor()`);
      const closed = await one<{ status: string }>(tx, `select status from public.tickets where id = $1`, [t.id]);
      const told = await tx.query<{ user_id: string }>(
        `select user_id from public.notifications where type = 'ticket_escalated' and entity_id = $1 order by 1`, [urgent.id]);
      return { closed: closed.status, told: told.rows.map((x) => x.user_id) };
    });
    expect(r.closed).toBe("closed");
    expect(r.told).toEqual(expect.arrayContaining([LEILA, id(7)]));
  });
});

describe("projects and board", () => {
  it("lets a lead approve a reviewed plan into board tasks", async () => {
    const n = await as(LEILA, async (tx) => (await one<{ n: number }>(tx, `select public.start_project($1) n`, [PROJECT])).n);
    expect(n).toBeGreaterThan(0);
    await as(SAMI, async (tx) => { await fails(tx.query(`select public.start_project($1)`, [PROJECT]), /not allowed/); });
  });

  it("stops the owner moving a project to another org or editing it under review", async () => {
    await as(SAMI, async (tx) => {
      await fails(tx.query(`update public.projects set org_id = gen_random_uuid() where id = $1`, [PROJECT]), /permission denied|immutable/);
    });
    await as(SAMI, async (tx) => {
      await fails(tx.query(`update public.projects set title = 'swapped' where id = $1`, [PROJECT]), /no longer be edited/);
    });
    await as(SAMI, async (tx) => {
      await fails(tx.query(`update public.projects set decision_comment = 'approved by me' where id = $1`, [PROJECT]), /manager/);
    });
  });

  it("keeps requesters from wiping or moving other people's tasks", async () => {
    const r = await as(ALICE, async (tx) => {
      const del = await tx.query(`delete from public.tasks where org_id = $1`, [ORG]);
      const upd = await tx.query(`update public.tasks set status = 'done' where org_id = $1`, [ORG]);
      return { del: del.affectedRows, upd: upd.affectedRows };
    });
    expect(r).toEqual({ del: 0, upd: 0 });
  });

  it("keeps requesters from attaching tasks to someone else's project, on insert or update", async () => {
    await as(ALICE, (tx) => fails(tx.query(`insert into public.tasks (org_id, project_id, title, created_by) values ($1, $2, 'hijack', $3)`,
      [ORG, PROJECT, ALICE]), /row-level security/));
    await as(ALICE, async (tx) => {
      const { id: task } = await one<{ id: string }>(tx,
        `insert into public.tasks (org_id, title, created_by) values ($1, 'mine', $2) returning id`, [ORG, ALICE]);
      await fails(tx.query(`update public.tasks set project_id = $2 where id = $1`, [task, PROJECT]), /permission denied/);
    });
  });

  it("lets an agent move a project task across the board", async () => {
    const r = await as(LEILA, async (tx) => {
      await tx.query(`select public.start_project($1)`, [PROJECT]);
      await tx.exec("reset role");
      await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: KARIM, role: "authenticated" })]);
      await tx.exec("set local role authenticated");
      const moved = await tx.query(`update public.tasks set status = 'in_progress', rank = 1 where project_id = $1 returning id`, [PROJECT]);
      return moved.rows.length;
    });
    expect(r).toBeGreaterThan(0);
  });

  it("does not expose internal helpers over RPC", async () => {
    for (const sql of [`select public.check_ticket_refs($1, null, null)`, `select public.drain_queue($1)`,
                       `select public.assign_ticket(gen_random_uuid())`, `select public.run_sla_monitor()`]) {
      await as(ALICE, (tx) => fails(tx.query(sql, sql.includes("$1") ? [ORG] : []), /permission denied/));
    }
  });
});
