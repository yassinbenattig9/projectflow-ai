/** Workflow automations: rule permissions, JSON validation, triggers, conditions, actions, loop safety, dry run. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, OMAR, ORG, PROJECT, SARAH, as, asMany, bootDb, one } from "./test/db";

beforeAll(bootDb, 120_000);

const INFRA = "50000000-0000-4000-a000-000000000003"; // team: Omar, Karim
const SECURITY = "51000000-0000-4000-a000-000000000001"; // label
const RUNNING = "40000000-0000-4000-a000-000000000021"; // in progress, on track
const OTHER = "00000000-0000-4000-a000-0000000000c6", BOB = "10000000-0000-4000-a000-0000000000c6";

/** Run one statement inside a savepoint; returns "ok" or the error text, and never aborts the transaction. */
async function attempt(tx: Transaction, sql: string, params: unknown[] = []) {
  await tx.exec("savepoint s");
  try { await tx.query(sql, params); await tx.exec("release savepoint s"); return "ok"; }
  catch (e) { await tx.exec("rollback to savepoint s"); return String(e); }
}
/** Become the database owner with no signed-in user (cron, seeds). */
async function root(tx: Transaction) {
  await tx.exec("reset role");
  await tx.query(`select set_config('request.jwt.claims', '', true)`);
}
type Rule = { name?: string; trigger: object; match?: string; conditions?: object[]; actions: object[]; enabled?: boolean };
async function rule(tx: Transaction, r: Rule) {
  return (await one<{ id: string }>(tx, `insert into public.automation_rules (org_id, name, enabled, trigger, match, conditions, actions)
    values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [ORG, r.name ?? "Test rule", r.enabled ?? true, JSON.stringify(r.trigger), r.match ?? "all", JSON.stringify(r.conditions ?? []), JSON.stringify(r.actions)])).id;
}
async function newTicket(tx: Transaction, title = "Printer jammed on floor 2", priority = "normal") {
  return (await one<{ id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description, priority)
    values ($1, $2, $3, 'It keeps happening', $4) returning id`, [ORG, ALICE, title, priority])).id;
}
const runs = async (tx: Transaction, ruleId: string) =>
  (await tx.query<{ matched: boolean; actions: { type: string; ok: boolean; reason?: string }[]; error: string | null; entity_id: string }>(
    `select matched, actions, error, entity_id from public.automation_runs where rule_id = $1 order by id`, [ruleId])).rows;

describe("rules", () => {
  it("are edited by managers and admins, read by support staff, hidden from requesters", async () => {
    const r = await asMany(async (tx, become) => {
      await become(KARIM);
      const agent = await attempt(tx, `insert into public.automation_rules (org_id, name, trigger, actions) values ($1, 'Nope', '{"type":"ticket_created"}', '[{"type":"escalate"}]')`, [ORG]);
      const agentSees = (await tx.query(`select 1 from public.automation_rules`)).rows.length;
      const agentEdit = (await tx.query(`update public.automation_rules set enabled = false`)).affectedRows;
      await become(ALICE);
      const requesterSees = (await tx.query(`select 1 from public.automation_rules`)).rows.length;
      await become(LEILA);
      const id = await rule(tx, { trigger: { type: "ticket_created" }, actions: [{ type: "escalate" }] });
      const row = await one<{ created_by: string; run_count: number }>(tx, `select created_by, run_count from public.automation_rules where id = $1`, [id]);
      const bookkeeping = await attempt(tx, `update public.automation_rules set run_count = 99 where id = $1`, [id]);
      return { agent, agentSees, agentEdit, requesterSees, row, bookkeeping };
    });
    expect(r.agent).toMatch(/row-level security|permission/);
    expect(r.agentSees).toBe(4);
    expect(r.agentEdit).toBe(0);
    expect(r.requesterSees).toBe(0);
    expect(r.row).toEqual({ created_by: LEILA, run_count: 0 });
    expect(r.bookkeeping).toMatch(/permission/);
  });

  it("refuse malformed JSON through a check constraint", async () => {
    const bad: Rule[] = [
      { trigger: { type: "ticket_exploded" }, actions: [{ type: "escalate" }] },
      { trigger: { type: "ticket_idle", hours: 0 }, actions: [{ type: "escalate" }] },
      { trigger: { type: "ticket_created", extra: 1 }, actions: [{ type: "escalate" }] },
      { trigger: { type: "ticket_created" }, actions: [] },
      { trigger: { type: "ticket_created" }, actions: [{ type: "add_label", label: SECURITY }] }, // labels are for tasks
      { trigger: { type: "task_created" }, actions: [{ type: "reply", body: "hi" }] },
      { trigger: { type: "ticket_created" }, conditions: [{ field: "label", op: "is", value: [SECURITY] }], actions: [{ type: "escalate" }] },
      { trigger: { type: "ticket_created" }, conditions: [{ field: "priority", op: "is", value: ["urgent"] }], actions: [{ type: "escalate" }] },
      { trigger: { type: "ticket_created" }, conditions: [{ field: "priority", op: "is", value: "high" }], actions: [{ type: "escalate" }] },
      { trigger: { type: "ticket_created" }, conditions: [{ field: "title", op: "contains", value: "" }], actions: [{ type: "escalate" }] },
      { trigger: { type: "ticket_created" }, actions: [{ type: "assign_person", user: "karim" }] },
      { trigger: { type: "ticket_created" }, actions: [{ type: "set_status", value: "todo" }] },
      { trigger: { type: "ticket_created" }, actions: [{ type: "notify", to: ["project_owner"] }] },
      { trigger: { type: "ticket_created" }, match: "most", actions: [{ type: "escalate" }] },
    ];
    const out = await as(LEILA, async (tx) => {
      const res: string[] = [];
      for (const b of bad) res.push(await attempt(tx, `insert into public.automation_rules (org_id, name, trigger, match, conditions, actions) values ($1, 'Bad', $2, $3, $4, $5)`,
        [ORG, JSON.stringify(b.trigger), b.match ?? "all", JSON.stringify(b.conditions ?? []), JSON.stringify(b.actions)]));
      res.push(await attempt(tx, `update public.automation_rules set actions = '[{"type":"teleport"}]' where org_id = $1`, [ORG]));
      return res;
    });
    for (const x of out) expect(x).toMatch(/automation_rules_valid/);
  });

  it("only point at people and things of their own organization", async () => {
    const r = await asMany(async (tx, become) => {
      await root(tx);
      await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Gamma', 'gamma')`, [OTHER]);
      await tx.query(`insert into auth.users (id, email) values ($1, 'bob@gamma.test')`, [BOB]);
      await tx.query(`insert into public.profiles (id, full_name) values ($1, 'Bob') on conflict do nothing`, [BOB]);
      await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [OTHER, BOB]);
      const team = await one<{ id: string }>(tx, `insert into public.teams (org_id, name) values ($1, 'Gamma desk') returning id`, [OTHER]);
      const ticket = (await tx.query<{ id: string }>(`select id from public.tickets where org_id = $1 limit 1`, [ORG])).rows[0]!.id;
      await become(LEILA);
      const foreignTeam = await attempt(tx, `insert into public.automation_rules (org_id, name, trigger, actions) values ($1, 'X', '{"type":"ticket_created"}', $2)`,
        [ORG, JSON.stringify([{ type: "assign_team", team: team.id }])]);
      const foreignPerson = await attempt(tx, `insert into public.automation_rules (org_id, name, trigger, actions) values ($1, 'X', '{"type":"ticket_created"}', $2)`,
        [ORG, JSON.stringify([{ type: "notify", to: [BOB] }])]);
      const intoOther = await attempt(tx, `insert into public.automation_rules (org_id, name, trigger, actions) values ($1, 'X', '{"type":"ticket_created"}', '[{"type":"escalate"}]')`, [OTHER]);
      await become(BOB);
      const bobSees = (await tx.query(`select 1 from public.automation_rules`)).rows.length + (await tx.query(`select 1 from public.automation_runs`)).rows.length;
      const dry = await attempt(tx, `select public.automation_test($1, $2, $3)`,
        [OTHER, JSON.stringify({ trigger: { type: "ticket_created" }, actions: [{ type: "escalate" }] }), ticket]);
      return { foreignTeam, foreignPerson, intoOther, bobSees, dry };
    });
    expect(r.foreignTeam).toMatch(/outside this organization/);
    expect(r.foreignPerson).toMatch(/outside this organization/);
    expect(r.intoOther).toMatch(/row-level security/);
    expect(r.bobSees).toBe(0);
    expect(r.dry).toMatch(/not found/);
  });
});

describe("event triggers", () => {
  it("fire on a new ticket and act as the system, whoever made the change", async () => {
    const r = await asMany(async (tx, become) => {
      await become(LEILA);
      const id = await rule(tx, {
        name: "Critical to Infrastructure",
        trigger: { type: "ticket_created" },
        conditions: [{ field: "priority", op: "is", value: ["critical"] }],
        actions: [{ type: "assign_team", team: INFRA }, { type: "add_note", body: "Routed by {rule} for {requester}" }, { type: "notify", to: ["managers"] }],
      });
      await become(ALICE); // a requester can neither assign nor write internal notes herself
      const quiet = await newTicket(tx, "Mouse is slow", "low");
      const loud = await newTicket(tx, "Core switch down", "critical");
      await root(tx);
      const t = await one<{ assignee_id: string; status: string }>(tx, `select assignee_id, status from public.tickets where id = $1`, [loud]);
      const note = await one<{ body: string; is_internal: boolean; automation: string; author_id: string }>(tx,
        `select body, is_internal, automation, author_id from public.ticket_comments where ticket_id = $1`, [loud]);
      const events = (await tx.query<{ type: string; actor_id: string | null; automation: string | null }>(
        `select type, actor_id, automation from public.ticket_events where ticket_id = $1 and automation is not null order by id`, [loud])).rows;
      const notes = (await tx.query<{ user_id: string; title: string }>(`select user_id, title from public.notifications where entity_id = $1 and type = 'automation'`, [loud])).rows;
      return { log: await runs(tx, id), quiet, loud, t, note, events, notes,
        count: (await one<{ run_count: number }>(tx, `select run_count from public.automation_rules where id = $1`, [id])).run_count };
    });
    expect(r.log.map((x) => [x.entity_id, x.matched])).toEqual([[r.quiet, false], [r.loud, true]]);
    expect(r.log[1]!.actions.map((a) => [a.type, a.ok])).toEqual([["assign_team", true], ["add_note", true], ["notify", true]]);
    expect([OMAR, KARIM]).toContain(r.t.assignee_id);
    expect(r.t.status).toBe("assigned");
    expect(r.note).toEqual({ body: "Routed by Critical to Infrastructure for Alice Martin", is_internal: true, automation: "Critical to Infrastructure", author_id: LEILA });
    expect(r.events.map((e) => e.type)).toContain("note");
    expect(r.events.every((e) => e.actor_id === null && e.automation === "Critical to Infrastructure")).toBe(true);
    expect(r.notes.map((n) => n.title)).toEqual(expect.arrayContaining(["Automation: Critical to Infrastructure"]));
    expect(r.notes.map((n) => n.user_id)).toContain(LEILA);
    expect(r.count).toBe(1);
  });

  it("fire on status, priority, assignment and comments, with their from/to and author filters", async () => {
    const r = await asMany(async (tx, become) => {
      await become(LEILA);
      const status = await rule(tx, { trigger: { type: "ticket_status_changed", to: "in_progress" }, actions: [{ type: "add_note", body: "started" }] });
      const prio = await rule(tx, { trigger: { type: "ticket_priority_changed", to: "high" }, actions: [{ type: "add_note", body: "raised" }] });
      const assigned = await rule(tx, { trigger: { type: "ticket_assigned" }, actions: [{ type: "add_note", body: "owned" }] });
      const byRequester = await rule(tx, { trigger: { type: "comment_added", by: "requester" }, actions: [{ type: "add_note", body: "requester spoke" }] });
      const byStaff = await rule(tx, { trigger: { type: "comment_added", by: "staff" }, actions: [{ type: "add_note", body: "staff spoke" }] });
      await become(ALICE);
      const id = await newTicket(tx); // routed: assigned
      await tx.query(`insert into public.ticket_comments (ticket_id, author_id, body) values ($1, $2, 'any news?')`, [id, ALICE]);
      await become(LEILA);
      await tx.query(`update public.tickets set priority = 'high' where id = $1`, [id]);
      await tx.query(`update public.tickets set status = 'in_progress' where id = $1`, [id]);
      await root(tx);
      const n = async (rid: string) => (await runs(tx, rid)).filter((x) => x.matched).length;
      return { status: await n(status), prio: await n(prio), assigned: await n(assigned), byRequester: await n(byRequester), byStaff: await n(byStaff) };
    });
    expect(r).toEqual({ status: 1, prio: 1, assigned: 1, byRequester: 1, byStaff: 0 });
  });

  it("fire on tasks: created and status changed, with labels and assignees", async () => {
    const r = await asMany(async (tx, become) => {
      await become(LEILA);
      const created = await rule(tx, {
        trigger: { type: "task_created" }, conditions: [{ field: "project", op: "is", value: [PROJECT] }],
        actions: [{ type: "add_label", label: SECURITY }, { type: "assign_person", user: SARAH }, { type: "set_priority", value: "high" }],
      });
      const done = await rule(tx, { trigger: { type: "task_status_changed", from: "todo", to: "done" }, actions: [{ type: "notify", to: ["project_owner"] }] });
      const task = await one<{ id: string }>(tx, `insert into public.tasks (org_id, project_id, title, created_by) values ($1, $2, 'Rotate keys', $3) returning id`, [ORG, PROJECT, LEILA]);
      await tx.query(`update public.tasks set status = 'done' where id = $1`, [task.id]);
      await root(tx);
      return {
        task: await one(tx, `select priority, (select array_agg(user_id) from public.task_assignees where task_id = $1) who,
          (select array_agg(label_id) from public.task_labels where task_id = $1) labels from public.tasks where id = $1`, [task.id]),
        created: (await runs(tx, created))[0]?.matched, done: (await runs(tx, done))[0]?.actions,
      };
    });
    expect(r.task).toEqual({ priority: "high", who: [SARAH], labels: [SECURITY] });
    expect(r.created).toBe(true);
    expect(r.done).toEqual([expect.objectContaining({ type: "notify", ok: true })]);
  });
});

describe("time-based triggers (sweep)", () => {
  it("fire once per occurrence for SLA at risk, SLA breached, idle tickets, overdue tasks and project health", async () => {
    const r = await asMany(async (tx, become) => {
      await root(tx);
      await tx.query(`update public.automation_rules set enabled = false`); // demo rules out of the way
      await become(LEILA);
      const risk = await rule(tx, { trigger: { type: "ticket_sla_at_risk", percent: 50 }, actions: [{ type: "notify", to: ["assignee"] }] });
      const breach = await rule(tx, { trigger: { type: "ticket_sla_breached" }, actions: [{ type: "escalate" }] });
      const idle = await rule(tx, { trigger: { type: "ticket_idle", hours: 24 }, conditions: [{ field: "status", op: "is", value: ["pending_user"] }],
        actions: [{ type: "reply", body: "Hi {requester}, any update on {ref}?" }] });
      const overdue = await rule(tx, { trigger: { type: "task_overdue" }, actions: [{ type: "notify", to: ["assignee", "project_owner"] }] });
      const health = await rule(tx, { trigger: { type: "project_health_changed", to: "off_track" }, actions: [{ type: "create_task", title: "Recovery plan for {title}", project: "this", assignee: "project_owner", due_days: 3 }] });
      await become(ALICE);
      const t1 = await newTicket(tx, "Risky one"), t2 = await newTicket(tx, "Late one"), t3 = await newTicket(tx, "Quiet one");
      await root(tx);
      await tx.query(`update public.tickets set created_at = now() - interval '6 hours', resolution_due = now() + interval '2 hours' where id = $1`, [t1]);
      await tx.query(`update public.tickets set resolution_due = now() - interval '1 minute' where id = $1`, [t2]);
      await tx.query(`select public.run_automations()`); // baseline for project health
      // make t3 a long-silent ticket waiting on its requester, a task overdue, and the project off track
      await become(LEILA);
      await tx.query(`update public.tickets set assignee_id = $2 where id = $1`, [t3, LEILA]);
      await tx.query(`update public.tickets set status = 'in_progress' where id = $1`, [t3]);
      await tx.query(`update public.tickets set status = 'pending_user' where id = $1`, [t3]);
      await root(tx);
      await tx.query(`update public.tickets set created_at = now() - interval '3 days' where id = $1`, [t3]);
      const task = await one<{ id: string }>(tx, `insert into public.tasks (org_id, project_id, title, due_date, created_by) values ($1, $2, 'Old chore', current_date - 3, $3) returning id`, [ORG, RUNNING, LEILA]);
      await tx.query(`insert into public.milestones (org_id, project_id, name, due_date) values ($1, $2, 'M1', current_date - 10), ($1, $2, 'M2', current_date - 9)`, [ORG, RUNNING]);
      await tx.query(`select public.run_automations()`);
      const n2 = await one<{ n: number }>(tx, `select public.run_automations() n`); // nothing new: marks prevent repeats
      const matched = async (rid: string, entity?: string) => (await runs(tx, rid)).filter((x) => x.matched && (!entity || x.entity_id === entity)).length;
      return {
        n2: n2.n,
        risk: await matched(risk, t1), breach: await matched(breach, t2), idle: await matched(idle, t3), overdue: await matched(overdue, task.id),
        health: await matched(health),
        escalated: (await one<{ e: boolean }>(tx, `select escalated_at is not null e from public.tickets where id = $1`, [t2])).e,
        reply: (await tx.query<{ body: string }>(`select body from public.ticket_comments where ticket_id = $1`, [t3])).rows.map((x) => x.body),
        recovery: (await tx.query<{ title: string }>(`select title from public.tasks where project_id = $1 and title like 'Recovery plan%'`, [RUNNING])).rows.length,
      };
    });
    expect(r.risk).toBe(1);
    expect(r.breach).toBe(1);
    expect(r.escalated).toBe(true);
    expect(r.overdue).toBe(1);
    expect(r.health).toBe(1);
    expect(r.recovery).toBe(1);
    expect(r.idle).toBe(1);
    expect(r.reply).toEqual([expect.stringMatching(/^Hi Alice Martin, any update on TCK-\d{4}\?$/)]);
    expect(r.n2).toBe(0);
  });
});

describe("conditions", () => {
  it("evaluate business hours in the org's time zone, days and holidays", async () => {
    const r = await asMany(async (tx) => {
      await root(tx);
      await tx.query(`update public.organizations set timezone = 'Europe/Paris', work_start = '09:00', work_end = '18:00', work_days = '{1,2,3,4,5}' where id = $1`, [ORG]);
      const at = async (ts: string) => (await one<{ x: boolean }>(tx, `select public.automation_in_hours($1, $2::timestamptz) x`, [ORG, ts])).x;
      const res = {
        mondayMorning: await at("2026-06-01 07:30:00+00"), // 09:30 Paris
        mondayEarly: await at("2026-06-01 06:30:00+00"), // 08:30
        mondayEvening: await at("2026-06-01 16:30:00+00"), // 18:30
        saturday: await at("2026-06-06 10:00:00+00"),
        holiday: false,
      };
      await tx.query(`insert into public.holidays (org_id, day, name) values ($1, '2026-06-01', 'Whit Monday') on conflict do nothing`, [ORG]);
      res.holiday = await at("2026-06-01 07:30:00+00");
      return res;
    });
    expect(r).toEqual({ mondayMorning: true, mondayEarly: false, mondayEvening: false, saturday: false, holiday: false });
  });

  it("match all or any, with text, people, teams and empty checks", async () => {
    const r = await asMany(async (tx, become) => {
      await become(ALICE);
      const id = await newTicket(tx, "VPN drops every hour", "high");
      await root(tx);
      // now always inside working hours: every day, all day
      await tx.query(`update public.organizations set work_days = '{1,2,3,4,5,6,7}', work_start = '00:00', work_end = '23:59:59', timezone = 'UTC' where id = $1`, [ORG]);
      await tx.query(`delete from public.holidays where org_id = $1`, [ORG]);
      await become(LEILA);
      const test = (match: string, conditions: object[]) => one<{ r: { matched: boolean; conditions: { ok: boolean }[] } }>(tx,
        `select public.automation_test($1, $2, $3) r`, [ORG, JSON.stringify({ trigger: { type: "ticket_created" }, match, conditions, actions: [{ type: "escalate" }] }), id]);
      const conds = [
        { field: "title", op: "contains", value: "vpn" },
        { field: "priority", op: "is", value: ["high", "critical"] },
        { field: "requester", op: "is", value: [ALICE] },
        { field: "status", op: "is_not", value: ["closed"] },
        { field: "business_hours", op: "is", value: "inside" },
        { field: "application", op: "is_empty" },
        { field: "description", op: "not_contains", value: "password" },
      ];
      const all = (await test("all", conds)).r;
      const allWithMiss = (await test("all", [...conds, { field: "team", op: "is", value: ["50000000-0000-4000-a000-000000000002"] }])).r;
      const anyWithMiss = (await test("any", [{ field: "business_hours", op: "is", value: "outside" }, { field: "priority", op: "is", value: ["high"] }])).r;
      return { all, allWithMiss, anyWithMiss };
    });
    expect(r.all.conditions.map((c) => c.ok)).toEqual([true, true, true, true, true, true, true]);
    expect(r.all.matched).toBe(true);
    expect(r.allWithMiss.matched).toBe(false);
    expect(r.anyWithMiss.conditions.map((c) => c.ok)).toEqual([false, true]);
    expect(r.anyWithMiss.matched).toBe(true);
  });
});

describe("actions", () => {
  it("never move a ticket outside the system's legal transitions", async () => {
    const r = await asMany(async (tx, become) => {
      await become(LEILA);
      const close = await rule(tx, { trigger: { type: "ticket_status_changed" }, actions: [{ type: "set_status", value: "closed" }] });
      await become(ALICE);
      const id = await newTicket(tx);
      await become(LEILA);
      await tx.query(`update public.tickets set status = 'in_progress' where id = $1`, [id]); // in_progress → closed: not for the system
      const after1 = (await one<{ status: string }>(tx, `select status from public.tickets where id = $1`, [id])).status;
      await tx.query(`update public.tickets set status = 'resolved' where id = $1`, [id]); // resolved → closed: allowed
      const after2 = (await one<{ status: string }>(tx, `select status from public.tickets where id = $1`, [id])).status;
      await root(tx);
      return { after1, after2, log: (await runs(tx, close)).filter((x) => x.entity_id === id).map((x) => x.actions[0]) };
    });
    expect(r.after1).toBe("in_progress");
    expect(r.after2).toBe("closed");
    // assigned → closed and in_progress → closed were refused, resolved → closed done; its own close did not re-fire it
    expect(r.log).toEqual([
      expect.objectContaining({ ok: false, reason: "transition", from: "assigned" }),
      expect.objectContaining({ ok: false, reason: "transition", from: "in_progress" }),
      expect.objectContaining({ ok: true, from: "resolved", to: "closed" }),
    ]);
  });

  it("are loop-safe: a rule ignores its own change and chains stop at depth 3", async () => {
    const r = await asMany(async (tx, become) => {
      await become(LEILA);
      const self = await rule(tx, { name: "Self", trigger: { type: "ticket_priority_changed" }, actions: [{ type: "set_priority", value: "high" }] });
      await become(ALICE);
      const a = await newTicket(tx);
      await become(LEILA);
      await tx.query(`update public.tickets set priority = 'low' where id = $1`, [a]);
      const selfRuns = (await runs(tx, self)).filter((x) => x.entity_id === a).length;
      const selfPrio = (await one<{ priority: string }>(tx, `select priority from public.tickets where id = $1`, [a])).priority;
      await tx.query(`update public.automation_rules set enabled = false where id = $1`, [self]);
      // a ring of four rules: low → normal → high → critical → low …
      const ring = [["low", "normal"], ["normal", "high"], ["high", "critical"], ["critical", "low"]];
      const ids: string[] = [];
      for (const [from, to] of ring) ids.push(await rule(tx, { name: `${from} to ${to}`, trigger: { type: "ticket_priority_changed", to: from }, actions: [{ type: "set_priority", value: to }] }));
      await become(ALICE);
      const b = await newTicket(tx, "Chain reaction", "high");
      await become(LEILA);
      await tx.query(`update public.tickets set priority = 'low' where id = $1`, [b]);
      await root(tx);
      const log = (await tx.query<{ rule_name: string; matched: boolean; error: string | null }>(
        `select rule_name, matched, error from public.automation_runs where entity_id = $1 and rule_id = any ($2) order by id`, [b, ids])).rows;
      const prio = (await one<{ priority: string }>(tx, `select priority from public.tickets where id = $1`, [b])).priority;
      return { selfRuns, selfPrio, log, prio };
    });
    expect(r.selfRuns).toBe(1);
    expect(r.selfPrio).toBe("high");
    expect(r.log.filter((x) => x.error === "loop_guard")).toHaveLength(1);
    expect(r.log.filter((x) => x.matched).length).toBe(3);
    expect(r.prio).toBe("critical");
  });

  it("reply, create tasks and escalate with placeholders filled in", async () => {
    const r = await asMany(async (tx, become) => {
      await become(LEILA);
      await rule(tx, { name: "Welcome", trigger: { type: "ticket_created" }, actions: [
        { type: "reply", body: "Hello {requester}, {ref} ({title}) is {status}." },
        { type: "create_task", title: "Follow up {ref}", project: PROJECT, assignee: "assignee", due_days: 2 },
        { type: "escalate" },
      ] });
      await become(ALICE);
      const id = await newTicket(tx, "Laptop will not boot");
      await root(tx);
      const reply = await one<{ body: string; is_internal: boolean }>(tx, `select body, is_internal from public.ticket_comments where ticket_id = $1`, [id]);
      const task = await one<{ title: string; due: number; assignees: number }>(tx, `select title, due_date - current_date due,
        (select count(*)::int from public.task_assignees a where a.task_id = t.id) assignees from public.tasks t where title like 'Follow up TCK-%' order by created_at desc limit 1`);
      const esc = await one<{ n: number }>(tx, `select count(*)::int n from public.notifications where entity_id = $1 and type = 'ticket_escalated'`, [id]);
      return { reply, task, esc: esc.n };
    });
    expect(r.reply.is_internal).toBe(false);
    expect(r.reply.body).toMatch(/^Hello Alice Martin, TCK-\d{4} \(Laptop will not boot\) is (assigned|queued)\.$/);
    expect(r.task).toMatchObject({ due: 2, assignees: 1 });
    expect(r.esc).toBeGreaterThan(0);
  });
});

describe("dry run", () => {
  it("shows what would happen without changing anything", async () => {
    const r = await asMany(async (tx, become) => {
      const ticket = (await tx.query<{ id: string }>(`select id from public.tickets where org_id = $1 and status = 'in_progress' limit 1`, [ORG])).rows[0]!.id;
      const draft = { name: "Draft", trigger: { type: "ticket_created" }, conditions: [{ field: "status", op: "is", value: ["in_progress"] }], actions: [
        { type: "set_priority", value: "critical" }, { type: "assign_team", team: INFRA }, { type: "add_note", body: "{ref}" },
        { type: "notify", to: ["managers"] }, { type: "set_status", value: "closed" }, { type: "create_task", title: "Check {ref}" }, { type: "escalate" },
      ] };
      const count = () => one<{ s: string }>(tx, `select concat_ws('/', (select count(*) from public.ticket_events), (select count(*) from public.ticket_comments),
        (select count(*) from public.notifications), (select count(*) from public.tasks), (select count(*) from public.automation_runs),
        (select string_agg(priority::text || assignee_id::text, ',' order by id) from public.tickets)) s`);
      await root(tx);
      const before = (await count()).s;
      await become(KARIM);
      const agent = await attempt(tx, `select public.automation_test($1, $2, $3)`, [ORG, JSON.stringify(draft), ticket]);
      await become(LEILA);
      const res = (await one<{ r: { matched: boolean; actions: { type: string; ok: boolean; reason?: string; user?: string }[] } }>(tx,
        `select public.automation_test($1, $2, $3) r`, [ORG, JSON.stringify(draft), ticket])).r;
      const invalid = await attempt(tx, `select public.automation_test($1, $2, $3)`, [ORG, JSON.stringify({ ...draft, actions: [] }), ticket]);
      await root(tx);
      return { before, after: (await count()).s, agent, res, invalid };
    });
    expect(r.agent).toMatch(/only managers and admins/);
    expect(r.invalid).toMatch(/incomplete/);
    expect(r.res.matched).toBe(true);
    expect(r.res.actions.map((a) => a.type)).toEqual(["set_priority", "assign_team", "add_note", "notify", "set_status", "create_task", "escalate"]);
    expect(r.res.actions.find((a) => a.type === "set_status")).toMatchObject({ ok: false, reason: "transition" });
    expect(r.after).toBe(r.before);
  });
});

describe("run log", () => {
  it("is readable by support staff only", async () => {
    const r = await asMany(async (tx, become) => {
      await become(LEILA);
      await rule(tx, { trigger: { type: "ticket_created" }, actions: [{ type: "notify", to: ["assignee"] }] });
      await become(ALICE);
      await newTicket(tx);
      const alice = (await tx.query(`select 1 from public.automation_runs`)).rows.length;
      await become(SARAH);
      const sarah = (await tx.query(`select 1 from public.automation_runs`)).rows.length;
      const write = await attempt(tx, `insert into public.automation_runs (org_id, rule_name, entity_type, entity_id, trigger, matched) values ($1, 'x', 'ticket', $1, 'x', true)`, [ORG]);
      return { alice, sarah, write };
    });
    expect(r.alice).toBe(0);
    expect(r.sarah).toBeGreaterThan(0);
    expect(r.write).toMatch(/permission/);
  });
});
