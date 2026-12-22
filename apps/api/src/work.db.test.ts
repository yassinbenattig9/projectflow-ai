/** Work management rules: task details, labels, dependencies, comments, history, projects, milestones, health. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, OMAR, ORG, PROJECT, SAMI, SARAH, as, asMany, bootDb, db, fails, one } from "./test/db";

beforeAll(bootDb, 120_000);

const RUNNING = "40000000-0000-4000-a000-000000000020"; // Leila's project, Omar co-owns, Karim is a member
const ENROL = "50000000-0000-4000-a000-000000000002"; // in RUNNING
const API = "50000000-0000-4000-a000-000000000003"; // blocked by ENROL
const TRAINING = "50000000-0000-4000-a000-000000000004"; // blocked by API
const LABEL = "51000000-0000-4000-a000-000000000001";

/** Returns "ok" or the error message, keeping the transaction usable. */
async function attempt(tx: Transaction, sql: string, params: unknown[] = []) {
  await tx.exec("savepoint a");
  try { const r = await tx.query(sql, params); await tx.exec("release savepoint a"); return r.affectedRows === 0 && /^\s*(update|delete)/i.test(sql) ? "no rows" : "ok"; }
  catch (e) { await tx.exec("rollback to savepoint a"); return (e as Error).message; }
}

async function newTask(tx: Transaction, uid: string, title = "probe") {
  return (await one<{ id: string }>(tx, `insert into public.tasks (org_id, title, created_by) values ($1, $2, $3) returning id`, [ORG, title, uid])).id;
}

describe("task details", () => {
  it("lets staff edit any task's checklist, labels and dependencies, and requesters only their own", async () => {
    const r = await asMany(async (tx, become) => {
      await become(KARIM);
      const staff = [
        await attempt(tx, `insert into public.task_checklist_items (org_id, task_id, title) values ($1, $2, 'step')`, [ORG, API]),
        await attempt(tx, `insert into public.task_labels (task_id, label_id, org_id) values ($1, $2, $3)`, [API, LABEL, ORG]),
        await attempt(tx, `update public.task_checklist_items set done = true where task_id = $1`, [ENROL]),
      ];
      await become(ALICE);
      const mine = await newTask(tx, ALICE);
      const requester = [
        await attempt(tx, `insert into public.task_checklist_items (org_id, task_id, title) values ($1, $2, 'step')`, [ORG, API]),
        await attempt(tx, `insert into public.task_labels (task_id, label_id, org_id) values ($1, $2, $3)`, [API, LABEL, ORG]),
        await attempt(tx, `update public.task_checklist_items set done = false where task_id = $1`, [ENROL]),
        await attempt(tx, `delete from public.task_dependencies where task_id = $1`, [API]),
        await attempt(tx, `insert into public.task_checklist_items (org_id, task_id, title) values ($1, $2, 'mine')`, [ORG, mine]),
        await attempt(tx, `insert into public.task_labels (task_id, label_id, org_id) values ($1, $2, $3)`, [mine, LABEL, ORG]),
        await attempt(tx, `update public.tasks set start_date = current_date where id = $1`, [mine]),
      ];
      return { staff, requester };
    });
    expect(r.staff).toEqual(["ok", "ok", "ok"]);
    expect(r.requester.slice(0, 2).every((x) => /row-level security/.test(x))).toBe(true);
    expect(r.requester.slice(2)).toEqual(["no rows", "no rows", "ok", "ok", "ok"]);
  });

  it("keeps labels to staff and server fields out of reach", async () => {
    await as(ALICE, (tx) => fails(tx.query(`insert into public.labels (org_id, name) values ($1, 'Mine')`, [ORG]), /row-level security/));
    const r = await as(KARIM, async (tx) => {
      const { id } = await one<{ id: string }>(tx, `insert into public.labels (org_id, name, color) values ($1, 'Urgent fix', 'orange') returning id`, [ORG]);
      const dup = await attempt(tx, `insert into public.labels (org_id, name) values ($1, ' urgent FIX ')`, [ORG]);
      const badColor = await attempt(tx, `insert into public.labels (org_id, name, color) values ($1, 'Neon', '#00ff00')`, [ORG]);
      const events = await attempt(tx, `insert into public.task_events (org_id, task_id, kind) values ($1, $2, 'forged')`, [ORG, API]);
      const edited = await attempt(tx, `update public.task_comments set created_at = now() - interval '1 year'`);
      return { id, dup, badColor, events, edited };
    });
    expect(r.id).toBeTruthy();
    expect(r.dup).toMatch(/duplicate|unique/);
    expect(r.badColor).toMatch(/check constraint/);
    expect(r.events).toMatch(/permission denied/);
    expect(r.edited).toMatch(/permission denied/);
  });

  it("rejects dependency cycles and cross-org links", async () => {
    const r = await asMany(async (tx, become) => {
      await become(KARIM);
      const direct = await attempt(tx, `insert into public.task_dependencies (task_id, blocked_by, org_id) values ($1, $2, $3)`, [ENROL, API, ORG]);
      const longer = await attempt(tx, `insert into public.task_dependencies (task_id, blocked_by, org_id) values ($1, $2, $3)`, [ENROL, TRAINING, ORG]);
      const self = await attempt(tx, `insert into public.task_dependencies (task_id, blocked_by, org_id) values ($1, $1, $2)`, [ENROL, ORG]);
      const fine = await attempt(tx, `insert into public.task_dependencies (task_id, blocked_by, org_id) values ($1, $2, $3)`, [TRAINING, ENROL, ORG]);
      await tx.exec("reset role");
      const other = await one<{ id: string }>(tx, `insert into public.organizations (name, slug) values ('Other', 'other-deps') returning id`);
      const foreign = await one<{ id: string }>(tx, `insert into public.tasks (org_id, title) values ($1, 'theirs') returning id`, [other.id]);
      await become(KARIM);
      const cross = await attempt(tx, `insert into public.task_dependencies (task_id, blocked_by, org_id) values ($1, $2, $3)`, [API, foreign.id, ORG]);
      return { direct, longer, self, fine, cross };
    });
    expect(r.direct).toMatch(/cycle/);
    expect(r.longer).toMatch(/cycle/);
    expect(r.self).toMatch(/cycle|check constraint/);
    expect(r.fine).toBe("ok");
    expect(r.cross).toMatch(/row-level security/);
  });

  it("notifies members mentioned in a comment who can open the task, once, and never the author or outsiders", async () => {
    const r = await asMany(async (tx, become) => {
      await become(SARAH);
      await tx.query(`insert into public.task_comments (org_id, task_id, author_id, body, mentions) values ($1, $2, $3, $4, $5)`,
        [ORG, API, SARAH, "@Karim Haddad @Leila Mansouri can you look?", [KARIM, LEILA, KARIM, SARAH, ALICE, "10000000-0000-4000-a000-000000000099"]]);
      await tx.exec("reset role");
      const n = (await tx.query<{ user_id: string; title: string }>(
        `select user_id, title from public.notifications where type = 'task_mention' and entity_id = $1 order by user_id`, [API])).rows;
      const ev = await one<{ n: number }>(tx, `select count(*)::int n from public.task_events where task_id = $1 and kind = 'commented'`, [API]);
      await become(KARIM);
      const forged = await attempt(tx, `insert into public.task_comments (org_id, task_id, author_id, body) values ($1, $2, $3, 'as Sarah')`, [ORG, API, SARAH]);
      const edit = await attempt(tx, `update public.task_comments set body = 'rewritten' where task_id = $1`, [API]);
      await become(ALICE); // a requester can't comment on a task she can't see
      const hidden = await attempt(tx, `insert into public.task_comments (org_id, task_id, author_id, body) values ($1, $2, $3, 'hi')`, [ORG, API, ALICE]);
      return { n, ev: ev.n, forged, edit, hidden };
    });
    expect(r.n.map((x) => x.user_id)).toEqual([KARIM, LEILA]); // Alice (requester, not involved) is skipped
    expect(r.n[0]!.title).toBe("Sarah Benali mentioned you on Stock API integration");
    expect(r.ev).toBe(1);
    expect(r.forged).toMatch(/row-level security/);
    expect(r.edit).toBe("no rows"); // only the author edits a comment
    expect(r.hidden).toMatch(/row-level security/);
  });

  it("writes the activity history from triggers", async () => {
    const kinds = await asMany(async (tx, become) => {
      await become(KARIM);
      const id = await newTask(tx, KARIM, "History");
      await tx.query(`update public.tasks set status = 'in_progress', due_date = current_date + 3, rank = 99 where id = $1`, [id]);
      await tx.query(`update public.tasks set rank = 100 where id = $1`, [id]); // rank alone is not history
      await tx.query(`insert into public.task_assignees (task_id, user_id) values ($1, $2)`, [id, OMAR]);
      await tx.query(`insert into public.task_labels (task_id, label_id, org_id) values ($1, $2, $3)`, [id, LABEL, ORG]);
      const rows = (await tx.query<{ kind: string; data: { field?: string; to?: string } }>(
        `select kind, data from public.task_events where task_id = $1 order by seq`, [id])).rows;
      await tx.exec("reset role");
      const notified = await one<{ n: number }>(tx, `select count(*)::int n from public.notifications where type = 'task_assigned' and user_id = $1 and entity_id = $2`, [OMAR, id]);
      await become(KARIM);
      await tx.query(`delete from public.tasks where id = $1`, [id]); // cascades cleanly
      return { rows: rows.map((x) => x.kind + (x.data.field ? `:${x.data.field}` : "")).sort(), notified: notified.n };
    });
    expect(kinds.rows).toEqual(["assigned", "created", "labeled", "updated:due_date", "updated:status"]);
    expect(kinds.notified).toBe(1);
  });
});

describe("projects", () => {
  it("lets owners and leads manage milestones and members, not other members", async () => {
    const r = await asMany(async (tx, become) => {
      const add = (uid: string) => attempt(tx, `insert into public.milestones (org_id, project_id, name, due_date) values ($1, $2, 'Go live', current_date + 30)`, [ORG, RUNNING]);
      const out: Record<string, string> = {};
      for (const [name, uid] of [["lead", LEILA], ["coOwner", OMAR], ["member", KARIM], ["outsider", SARAH], ["requester", ALICE]] as const) {
        await become(uid);
        out[name] = await add(uid);
      }
      await become(SAMI); // owns the project under review
      out.ownerOfOther = await attempt(tx, `insert into public.milestones (org_id, project_id, name, due_date) values ($1, $2, 'Kickoff', current_date)`, [ORG, PROJECT]);
      await become(KARIM);
      out.memberAddsMember = await attempt(tx, `insert into public.project_members (project_id, org_id, user_id) values ($1, $2, $3)`, [RUNNING, ORG, SARAH]);
      out.memberAddsTask = await attempt(tx, `insert into public.tasks (org_id, project_id, title, created_by) values ($1, $2, 'From the team', $3)`, [ORG, RUNNING, KARIM]);
      await become(ALICE);
      out.requesterAddsTask = await attempt(tx, `insert into public.tasks (org_id, project_id, title, created_by) values ($1, $2, 'sneaky', $3)`, [ORG, RUNNING, ALICE]);
      await become(OMAR);
      out.coOwnerAddsMember = await attempt(tx, `insert into public.project_members (project_id, org_id, user_id) values ($1, $2, $3)`, [RUNNING, ORG, SARAH]);
      out.doneStamp = (await one<{ done_at: string | null }>(tx,
        `update public.milestones set done = true where project_id = $1 and name = 'Go live' returning done_at`, [RUNNING])).done_at ? "stamped" : "missing";
      return out;
    });
    expect(r).toMatchObject({
      lead: "ok", coOwner: "ok", ownerOfOther: "ok", coOwnerAddsMember: "ok", memberAddsTask: "ok", doneStamp: "stamped",
    });
    for (const k of ["member", "outsider", "requester", "memberAddsMember", "requesterAddsTask"]) expect(r[k]).toMatch(/row-level security/);
  });

  it("moves running projects through their lifecycle, and only for people who manage them", async () => {
    const r = await asMany(async (tx, become) => {
      const set = (s: string) => attempt(tx, `select public.set_project_status($1, $2)`, [RUNNING, s]);
      await become(KARIM);
      const member = await set("on_hold");
      await become(OMAR);
      const steps = [await set("on_hold"), await set("in_progress"), await set("draft"), await set("done"), await set("in_progress")];
      await become(LEILA);
      const review = await attempt(tx, `select public.set_project_status($1, 'done')`, [PROJECT]);
      const plan = await attempt(tx, `select public.update_project_plan($1, current_date, current_date - 1, null, null)`, [RUNNING]);
      const ok = await attempt(tx, `select public.update_project_plan($1, current_date, current_date + 40, 'at_risk', 'Supplier slipping')`, [RUNNING]);
      const p = await one<{ status: string; health_override: string; health_note: string }>(tx, `select status, health_override, health_note from public.projects where id = $1`, [RUNNING]);
      const direct = await attempt(tx, `update public.projects set target_date = null where id = $1`, [RUNNING]);
      await tx.exec("reset role");
      const notified = await one<{ n: number }>(tx, `select count(*)::int n from public.notifications where type = 'project_status' and user_id = $1`, [LEILA]);
      return { member, steps, review, plan, ok, p, direct, notified: notified.n };
    });
    expect(r.member).toMatch(/not allowed/);
    expect(r.steps[0]).toBe("ok");
    expect(r.steps[1]).toBe("ok");
    expect(r.steps[2]).toMatch(/status change is not allowed/);
    expect(r.steps.slice(3)).toEqual(["ok", "ok"]);
    expect(r.review).toMatch(/status change is not allowed/);
    expect(r.plan).toMatch(/projects_dates|check constraint/);
    expect(r.ok).toBe("ok");
    expect(r.p).toEqual({ status: "in_progress", health_override: "at_risk", health_note: "Supplier slipping" });
    expect(r.direct).toMatch(/permission denied/);
    expect(r.notified).toBe(4);
  });

  it("computes health from overdue tasks, slipped milestones and the target date", async () => {
    const h = async (...a: [number, number, number, string | null, number]) =>
      (await db.query<{ h: string }>(`select public.work_health($1, $2, $3, $4::date, $5, '2026-06-15') h`, a)).rows[0]!.h;
    expect(await h(0, 5, 0, "2026-09-01", 0.2)).toBe("on_track");
    expect(await h(1, 10, 0, null, 0.5)).toBe("at_risk");
    expect(await h(0, 5, 1, null, 0.5)).toBe("at_risk");
    expect(await h(0, 3, 0, "2026-06-20", 0.5)).toBe("at_risk"); // target in sight, work left
    expect(await h(0, 3, 0, "2026-06-20", 0.9)).toBe("on_track");
    expect(await h(0, 2, 0, "2026-06-10", 0.9)).toBe("off_track"); // target passed
    expect(await h(0, 0, 0, "2026-06-10", 1)).toBe("on_track"); // ... but nothing left
    expect(await h(0, 5, 2, null, 0.5)).toBe("off_track");
    expect(await h(3, 10, 0, null, 0.5)).toBe("off_track");

    const rows = await as(KARIM, async (tx) => (await tx.query<{ project_id: string; health: string; health_auto: string; overdue_tasks: number; total_tasks: number; estimate_hours: number; next_milestone: string }>(
      `select * from public.project_overview($1)`, [ORG])).rows);
    const running = rows.find((x) => x.project_id === RUNNING)!;
    expect(running).toMatchObject({ health: "at_risk", overdue_tasks: 1, total_tasks: 4, estimate_hours: 76, next_milestone: "Wave 1 live (north site)" });
    expect(rows.find((x) => x.project_id === PROJECT)!.health).toBeNull(); // under review: no health yet
    const overridden = await as(LEILA, async (tx) => {
      await tx.query(`select public.update_project_plan($1, null, null, 'off_track', 'Vendor bankrupt')`, [RUNNING]);
      return one<{ health: string; health_auto: string }>(tx, `select health, health_auto from public.project_overview($1) where project_id = $2`, [ORG, RUNNING]);
    });
    expect(overridden).toEqual({ health: "off_track", health_auto: "at_risk" });
  });
});

describe("org isolation", () => {
  it("shows another organisation nothing and lets it write nothing here", async () => {
    const r = await asMany(async (tx, become) => {
      await tx.exec("reset role");
      const other = await one<{ id: string }>(tx, `insert into public.organizations (name, slug) values ('Elsewhere', 'elsewhere') returning id`);
      const BOB = "10000000-0000-4000-a000-0000000000b0";
      await tx.query(`insert into auth.users (id, email) values ($1, 'bob@elsewhere.test')`, [BOB]);
      await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [other.id, BOB]);
      await become(BOB);
      const seen = await one(tx, `select
        (select count(*) from public.labels)::int labels, (select count(*) from public.milestones)::int milestones,
        (select count(*) from public.task_comments)::int comments, (select count(*) from public.task_events)::int events,
        (select count(*) from public.task_checklist_items)::int checklist, (select count(*) from public.task_dependencies)::int deps,
        (select count(*) from public.project_members)::int members, (select count(*) from public.project_overview($1))::int overview`, [ORG]);
      const writes = [
        await attempt(tx, `insert into public.labels (org_id, name) values ($1, 'x')`, [ORG]),
        await attempt(tx, `insert into public.task_comments (org_id, task_id, author_id, body) values ($1, $2, $3, 'hi')`, [ORG, API, BOB]),
        await attempt(tx, `insert into public.task_checklist_items (org_id, task_id, title) values ($1, $2, 'x')`, [other.id, API]),
        await attempt(tx, `select public.set_project_status($1, 'on_hold')`, [RUNNING]),
        await attempt(tx, `select public.update_project_plan($1, null, null, null, null)`, [RUNNING]),
      ];
      return { seen, writes };
    });
    expect(r.seen).toEqual({ labels: 0, milestones: 0, comments: 0, events: 0, checklist: 0, deps: 0, members: 0, overview: 0 });
    expect(r.writes.slice(0, 3).every((x) => /row-level security/.test(x))).toBe(true);
    expect(r.writes.slice(3).every((x) => /not allowed/.test(x))).toBe(true);
  });

  it("lets the admin of this org read everything here", async () => {
    const n = await as(NADIA, async (tx) => (await one<{ n: number }>(tx, `select count(*)::int n from public.task_comments`)).n);
    expect(n).toBeGreaterThanOrEqual(2);
  });
});

describe("wave 2", () => {
  it("shows requesters only the tasks that concern them, and staff all of them", async () => {
    const r = await asMany(async (tx, become) => {
      await become(ALICE);
      const own = await newTask(tx, ALICE, "Alice's own");
      await tx.exec("reset role");
      const assigned = (await one<{ id: string }>(tx, `insert into public.tasks (org_id, title, created_by) values ($1, 'For Alice', $2) returning id`, [ORG, KARIM])).id;
      await tx.query(`insert into public.task_assignees (task_id, user_id) values ($1, $2)`, [assigned, ALICE]);
      await tx.query(`insert into public.task_checklist_items (org_id, task_id, title) values ($1, $2, 'x')`, [ORG, API]);
      const total = (await one<{ n: number }>(tx, `select count(*)::int n from public.tasks where org_id = $1`, [ORG])).n;
      const count = async (uid: string) => {
        await become(uid);
        return {
          tasks: (await tx.query<{ id: string }>(`select id from public.tasks`)).rows.map((x) => x.id),
          checklist: (await one<{ n: number }>(tx, `select count(*)::int n from public.task_checklist_items where task_id = $1`, [API])).n,
          events: (await one<{ n: number }>(tx, `select count(*)::int n from public.task_events where task_id = $1`, [API])).n,
          deps: (await one<{ n: number }>(tx, `select count(*)::int n from public.task_dependencies where task_id = $1`, [API])).n,
        };
      };
      const alice = await count(ALICE);
      const karim = await count(KARIM);
      await become(SAMI);
      const samiTask = await newTask(tx, SAMI, "Sami's");
      await tx.exec("reset role");
      await tx.query(`update public.tasks set project_id = $1 where id = $2`, [PROJECT, own]); // Alice's task, in Sami's project
      const sami = await count(SAMI);
      return { own, assigned, total, alice, karim, sami, samiTask };
    });
    expect(r.alice.tasks.sort()).toEqual([r.own, r.assigned].sort());
    expect([r.alice.checklist, r.alice.events, r.alice.deps]).toEqual([0, 0, 0]);
    expect(r.karim.tasks.length).toBe(r.total);
    expect(r.karim.checklist).toBeGreaterThan(0);
    expect(r.karim.deps).toBe(1);
    expect(r.sami.tasks.sort()).toEqual([r.own, r.samiTask].sort()); // his own, plus every task in the project he owns
  });

  it("moves tasks between projects only through set_task_project, with the same rights as adding a task", async () => {
    const r = await asMany(async (tx, become) => {
      await become(KARIM);
      const t = await newTask(tx, KARIM, "Movable");
      const direct = await attempt(tx, `update public.tasks set project_id = $1 where id = $2`, [RUNNING, t]);
      const moved = await one<{ n: number }>(tx, `select public.set_task_project($1, $2) n`, [[t], RUNNING]);
      const review = await attempt(tx, `select public.set_task_project($1, $2)`, [[t], PROJECT]); // in review: not open to staff
      const back = await one<{ n: number }>(tx, `select public.set_task_project($1, null) n`, [[t]]);
      const ev = (await tx.query<{ data: { field: string } }>(`select data from public.task_events where task_id = $1 and kind = 'updated' order by seq`, [t])).rows;
      await become(ALICE);
      const requester = await attempt(tx, `select public.set_task_project($1, $2)`, [[t], RUNNING]);
      const mine = await newTask(tx, ALICE);
      const intoRunning = await attempt(tx, `select public.set_task_project($1, $2)`, [[mine], RUNNING]);
      return { direct, moved: moved.n, review, back: back.n, ev: ev.map((x) => x.data.field), requester, intoRunning };
    });
    expect(r.direct).toMatch(/permission denied/);
    expect([r.moved, r.back]).toEqual([1, 1]);
    expect(r.review).toMatch(/can't add tasks to this project/);
    expect(r.ev).toEqual(["project_id", "project_id"]);
    expect(r.requester).toMatch(/can't add tasks to this project/);
    expect(r.intoRunning).toMatch(/can't add tasks to this project/);
  });

  it("logs checklist changes, created first and in write order", async () => {
    const kinds = await as(KARIM, async (tx) => {
      const id = await newTask(tx, KARIM, "Ordered");
      const { id: item } = await one<{ id: string }>(tx, `insert into public.task_checklist_items (org_id, task_id, title) values ($1, $2, 'Plug in') returning id`, [ORG, id]);
      await tx.query(`update public.task_checklist_items set done = true where id = $1`, [item]);
      await tx.query(`update public.task_checklist_items set done = false, title = 'Plug it in' where id = $1`, [item]);
      await tx.query(`delete from public.task_checklist_items where id = $1`, [item]);
      return (await tx.query<{ kind: string }>(`select kind from public.task_events where task_id = $1 order by created_at, seq`, [id])).rows.map((x) => x.kind);
    });
    expect(kinds).toEqual(["created", "checklist_added", "checklist_checked", "checklist_unchecked", "checklist_renamed", "checklist_removed"]);
  });

  it("audits project status changes and project and task deletions", async () => {
    const r = await asMany(async (tx, become) => {
      await become(LEILA);
      await tx.query(`select public.set_project_status($1, 'on_hold')`, [RUNNING]);
      await tx.query(`select public.update_project_plan($1, null, null, 'at_risk', 'note')`, [RUNNING]); // not a status change
      const t = await newTask(tx, LEILA, "Short-lived");
      await tx.query(`delete from public.tasks where id = $1`, [t]);
      await tx.exec("reset role");
      const rows = (await tx.query<{ action: string; entity: string; entity_id: string; actor_id: string; s: string | null }>(
        `select action, entity, entity_id, actor_id, after->>'status' s from public.audit_log where entity in ('projects', 'tasks') order by id`)).rows;
      await become(KARIM);
      const agent = (await one<{ n: number }>(tx, `select count(*)::int n from public.audit_log`)).n;
      return { rows, t, agent };
    });
    expect(r.rows).toEqual([
      { action: "update", entity: "projects", entity_id: RUNNING, actor_id: LEILA, s: "on_hold" },
      { action: "delete", entity: "tasks", entity_id: r.t, actor_id: LEILA, s: null },
    ]);
    expect(r.agent).toBe(0);
  });

  it("totals logged minutes per project for any member, without exposing entries", async () => {
    const r = await asMany(async (tx, become) => {
      await tx.exec("reset role");
      await tx.query(`insert into public.time_entries (org_id, user_id, task_id, started_at, ended_at, minutes) values
        ($1, $2, $3, now() - interval '2 hours', now(), 90), ($1, $4, $5, now() - interval '1 hour', now(), 30)`, [ORG, KARIM, ENROL, OMAR, API]);
      const sum = async (uid: string) => {
        await become(uid);
        return (await tx.query<{ minutes: number }>(`select minutes::int from public.project_logged_minutes($1) where project_id = $2`, [ORG, RUNNING])).rows[0]?.minutes;
      };
      return { karim: await sum(KARIM), alice: await sum(ALICE), entries: (await one<{ n: number }>(tx, `select count(*)::int n from public.time_entries`)).n };
    });
    expect(r.karim).toBeGreaterThanOrEqual(120);
    expect(r.alice).toBe(r.karim); // totals only: no names, no notes
    expect(r.entries).toBe(0);
  });
});
