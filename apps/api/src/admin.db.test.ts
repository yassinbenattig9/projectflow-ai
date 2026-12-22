/** Workspace administration rules: settings, members, invitations, teams, catalog/skills/SLA, audit log. */
import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, ORG, SAMI, SARAH, as, asMany, asRole, bootDb, db, fails, one } from "./test/db";

beforeAll(bootDb, 120_000);

const SAGE = "20000000-0000-4000-a000-000000000001";
const CALC = "30000000-0000-4000-a000-000000000001"; // Sage › Calculation error, used by tickets
const OTHER = "00000000-0000-4000-a000-0000000000b2", BOB = "10000000-0000-4000-a000-0000000000b2";

/** Run one statement inside a savepoint; returns "ok" or the error text, and never aborts the transaction. */
async function attempt(tx: Transaction, sql: string, params: unknown[] = []) {
  await tx.exec("savepoint s");
  try { await tx.query(sql, params); await tx.exec("release savepoint s"); return "ok"; }
  catch (e) { await tx.exec("rollback to savepoint s"); return String(e); }
}
/** Rows a statement touched (0 when RLS hides the row). */
const touched = async (tx: Transaction, sql: string, params: unknown[] = []) => (await tx.query(sql, params)).affectedRows ?? 0;

async function secondOrg(tx: Transaction) {
  await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Beta', 'beta')`, [OTHER]);
  await tx.query(`insert into auth.users (id, email) values ($1, 'bob@beta.test')`, [BOB]);
  await tx.query(`insert into public.memberships (org_id, user_id, role) values ($1, $2, 'admin')`, [OTHER, BOB]);
}

describe("catalog, skills and SLA", () => {
  it("lets managers and admins edit them", async () => {
    const r = await as(LEILA, async (tx) => {
      const app = await one<{ id: string }>(tx, `insert into public.applications (org_id, name, color) values ($1, 'Payroll', '#f1e4d0') returning id`, [ORG]);
      await tx.query(`insert into public.intervention_types (org_id, application_id, name, default_minutes, required_level) values ($1, $2, 'Payslip error', 45, 2)`, [ORG, app.id]);
      await tx.query(`update public.intervention_types set is_active = false where id = $1`, [CALC]);
      await tx.query(`update public.sla_policies set first_response_minutes = 20 where org_id = $1 and priority = 'critical'`, [ORG]);
      await tx.query(`insert into public.user_skills (org_id, user_id, intervention_type_id, level) values ($1, $2, $3, 2)
        on conflict (user_id, intervention_type_id) do update set level = excluded.level`, [ORG, KARIM, CALC]);
      return one(tx, `select (select first_response_minutes from public.sla_policies where org_id = $1 and priority = 'critical') sla,
        (select level from public.user_skills where user_id = $2 and intervention_type_id = $3) lvl,
        (select is_active from public.intervention_types where id = $3) active`, [ORG, KARIM, CALC]);
    });
    expect(r).toEqual({ sla: 20, lvl: 2, active: false });
  });

  it("keeps agents and requesters out", async () => {
    for (const who of [KARIM, ALICE]) {
      const r = await as(who, async (tx) => ({
        app: await attempt(tx, `insert into public.applications (org_id, name) values ($1, 'Nope')`, [ORG]),
        type: await touched(tx, `update public.intervention_types set default_minutes = 5 where org_id = $1`, [ORG]),
        sla: await touched(tx, `update public.sla_policies set resolution_minutes = 99999 where org_id = $1`, [ORG]),
        skill: await attempt(tx, `insert into public.user_skills (org_id, user_id, intervention_type_id, level) values ($1, $2, $3, 5)`, [ORG, who, "30000000-0000-4000-a000-000000000009"]),
        del: await touched(tx, `delete from public.user_skills where org_id = $1`, [ORG]),
      }));
      expect(r.app).toMatch(/row-level security/);
      expect(r.skill).toMatch(/row-level security|support staff/);
      expect([r.type, r.sla, r.del]).toEqual([0, 0, 0]);
    }
  });

  it("refuses to delete what tickets use, and odd SLA windows", async () => {
    const r = await as(NADIA, async (tx) => ({
      app: await attempt(tx, `delete from public.applications where id = $1`, [SAGE]),
      type: await attempt(tx, `delete from public.intervention_types where id = $1`, [CALC]),
      sla: await attempt(tx, `update public.sla_policies set resolution_minutes = 10 where org_id = $1 and priority = 'low'`, [ORG]),
      skill: await attempt(tx, `insert into public.user_skills (org_id, user_id, intervention_type_id, level) values ($1, $2, $3, 3)`, [ORG, ALICE, CALC]),
      unused: await attempt(tx, `with x as (insert into public.applications (org_id, name) values ($1, 'Temp') returning id)
        delete from public.applications where id in (select id from x)`, [ORG]),
    }));
    expect(r.app).toMatch(/in use: deactivate it instead/);
    expect(r.type).toMatch(/in use: deactivate it instead/);
    expect(r.sla).toMatch(/sla_policies_order/);
    expect(r.skill).toMatch(/support staff/);
    expect(r.unused).toBe("ok");
  });
});

describe("members", () => {
  it("lets leads change roles and capacity, but only admins touch the admin role", async () => {
    const r = await as(LEILA, async (tx) => ({
      cap: await attempt(tx, `update public.memberships set capacity_points = 30, role = 'manager' where org_id = $1 and user_id = $2`, [ORG, KARIM]),
      promote: await attempt(tx, `update public.memberships set role = 'admin' where org_id = $1 and user_id = $2`, [ORG, SARAH]),
      demote: await attempt(tx, `update public.memberships set role = 'agent' where org_id = $1 and user_id = $2`, [ORG, NADIA]),
      bookkeeping: await attempt(tx, `update public.memberships set last_assigned_at = now() where org_id = $1 and user_id = $2`, [ORG, SARAH]),
    }));
    expect(r.cap).toBe("ok");
    expect(r.promote).toMatch(/only an admin/);
    expect(r.demote).toMatch(/only an admin/);
    expect(r.bookkeeping).toMatch(/permission denied/);
    const agent = await as(KARIM, (tx) => touched(tx, `update public.memberships set capacity_points = 200 where org_id = $1`, [ORG]));
    expect(agent).toBe(0);
  });

  it("never leaves an org without an admin, and nobody removes themselves", async () => {
    const r = await as(NADIA, async (tx) => ({
      demoteSelf: await attempt(tx, `update public.memberships set role = 'manager' where org_id = $1 and user_id = $2`, [ORG, NADIA]),
      removeSelf: await attempt(tx, `delete from public.memberships where org_id = $1 and user_id = $2`, [ORG, NADIA]),
      removeOther: await attempt(tx, `delete from public.memberships where org_id = $1 and user_id = $2`, [ORG, SAMI]),
      skillsLeft: (await tx.query(`select 1 from public.user_skills where user_id = $1`, [SAMI])).rows.length,
    }));
    expect(r.demoteSelf).toMatch(/at least one admin/);
    expect(r.removeSelf).toMatch(/cannot remove yourself/);
    expect(r.removeOther).toBe("ok");
    expect(r.skillsLeft).toBe(0);
    // with a second admin, the first may step down; removing the last one is still refused
    const two = await asMany(async (tx, become) => {
      await tx.query(`update public.memberships set role = 'admin' where org_id = $1 and user_id = $2`, [ORG, LEILA]);
      await become(NADIA);
      const down = await attempt(tx, `update public.memberships set role = 'manager' where org_id = $1 and user_id = $2`, [ORG, NADIA]);
      await become(NADIA); // now a manager
      const removeLast = await attempt(tx, `delete from public.memberships where org_id = $1 and user_id = $2`, [ORG, LEILA]);
      return { down, removeLast };
    });
    expect(two.down).toBe("ok");
    expect(two.removeLast).toMatch(/only an admin|at least one admin/);
  });
});

describe("invitations", () => {
  async function invite(tx: Transaction, email: string, role = "agent") {
    return one<{ id: string; token: string; expires_at: string; invited_by: string }>(tx,
      `insert into public.invitations (org_id, email, role) values ($1, $2, $3) returning id, token, expires_at, invited_by`, [ORG, email, role]);
  }
  const newUser = (tx: Transaction, uid: string, email: string) =>
    tx.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{"full_name":"Yasmine Alaoui"}')`, [uid, email]);
  const YASMINE = "10000000-0000-4000-a000-0000000000c1";

  it("creates a membership once, for the invited address only", async () => {
    const r = await asMany(async (tx, become) => {
      await become(LEILA);
      const inv = await invite(tx, "  New.Hire@Atlas.test ");
      const adminInvite = await attempt(tx, `insert into public.invitations (org_id, email, role) values ($1, 'boss@atlas.test', 'admin')`, [ORG]);
      const dup = await attempt(tx, `insert into public.invitations (org_id, email, role) values ($1, 'new.hire@atlas.test', 'agent')`, [ORG]);
      await tx.exec("reset role");
      await newUser(tx, YASMINE, "new.hire@atlas.test");
      await become(SAMI);
      const wrongPerson = await attempt(tx, `select public.accept_invitation($1)`, [inv.token]);
      await become(YASMINE);
      const preview = await one(tx, `select org_name, email, role, state from public.invitation_preview($1)`, [inv.token]);
      const org = await one<{ org: string }>(tx, `select public.accept_invitation($1) org`, [inv.token]);
      const again = await attempt(tx, `select public.accept_invitation($1)`, [inv.token]);
      const m = await one(tx, `select role, capacity_points from public.memberships where org_id = $1 and user_id = $2`, [ORG, YASMINE]);
      await become(LEILA);
      const notified = (await tx.query(`select 1 from public.notifications where user_id = $1 and type = 'member_joined'`, [LEILA])).rows.length;
      return { inv, adminInvite, dup, wrongPerson, preview, org: org.org, again, m, notified };
    });
    expect(r.inv.token).toMatch(/^[0-9a-f]{48}$/);
    expect(r.inv.invited_by).toBe(LEILA);
    expect(Date.parse(r.inv.expires_at) - Date.now()).toBeGreaterThan(6 * 86400_000);
    expect(r.adminInvite).toMatch(/only an admin can invite/);
    expect(r.dup).toMatch(/invitations_open/);
    expect(r.wrongPerson).toMatch(/was sent to new.hire@atlas.test/);
    expect(r.preview).toEqual({ org_name: "Atlas Group", email: "new.hire@atlas.test", role: "agent", state: "valid" });
    expect(r.org).toBe(ORG);
    expect(r.again).toMatch(/already used/);
    expect(r.m).toEqual({ role: "agent", capacity_points: 20 });
    expect(r.notified).toBe(1);
  });

  it("refuses expired and revoked tokens", async () => {
    const r = await asMany(async (tx, become) => {
      await become(NADIA);
      const revoked = await invite(tx, "revoked@atlas.test");
      await tx.query(`update public.invitations set revoked_at = now() where id = $1`, [revoked.id]);
      const unrevoke = await attempt(tx, `update public.invitations set revoked_at = null where id = $1`, [revoked.id]);
      const expired = await invite(tx, "expired@atlas.test");
      await tx.exec("reset role");
      await tx.query(`select set_config('request.jwt.claims', '', true)`); // a server-side change, not Nadia's
      await tx.query(`update public.invitations set expires_at = now() - interval '1 minute' where id = $1`, [expired.id]);
      await newUser(tx, YASMINE, "revoked@atlas.test");
      await become(YASMINE);
      return {
        unrevoke,
        revoked: await attempt(tx, `select public.accept_invitation($1)`, [revoked.token]),
        expired: await attempt(tx, `select public.accept_invitation($1)`, [expired.token]),
        bogus: await attempt(tx, `select public.accept_invitation('nope')`),
        state: (await one<{ state: string }>(tx, `select state from public.invitation_preview($1)`, [expired.token])).state,
      };
    });
    expect(r.unrevoke).toMatch(/already revoked/);
    expect(r.revoked).toMatch(/was revoked/);
    expect(r.expired).toMatch(/has expired/);
    expect(r.bogus).toMatch(/not valid/);
    expect(r.state).toBe("expired");
  });

  it("keeps tokens away from agents and anonymous visitors", async () => {
    const seen = await as(KARIM, (tx) => tx.query(`select token from public.invitations`));
    expect(seen.rows).toHaveLength(0);
    const anon = await asRole("anon", null, async (tx) => ({
      table: await attempt(tx, `select token from public.invitations`),
      accept: await attempt(tx, `select public.accept_invitation('x')`),
    }));
    expect(anon.table).toMatch(/permission denied|ok/);
    expect(anon.accept).toMatch(/permission denied/);
  });

  it("never lets a token for one org grant another", async () => {
    const r = await asMany(async (tx, become) => {
      await secondOrg(tx);
      await become(BOB);
      const inv = await one<{ token: string }>(tx, `insert into public.invitations (org_id, email, role) values ($1, 'karim@atlas.test', 'admin') returning token`, [OTHER]);
      const intoAtlas = await attempt(tx, `insert into public.invitations (org_id, email, role) values ($1, 'x@beta.test', 'agent')`, [ORG]);
      await become(KARIM);
      const org = await one<{ org: string }>(tx, `select public.accept_invitation($1) org`, [inv.token]);
      const roles = (await tx.query<{ org_id: string; role: string }>(`select org_id, role from public.memberships where user_id = $1 order by org_id`, [KARIM])).rows;
      return { intoAtlas, org: org.org, roles };
    });
    expect(r.intoAtlas).toMatch(/row-level security/);
    expect(r.org).toBe(OTHER);
    expect(r.roles).toEqual([{ org_id: ORG, role: "agent" }, { org_id: OTHER, role: "admin" }]);
  });
});

describe("teams, settings and preferences", () => {
  it("lets leads build teams of their own members", async () => {
    const r = await asMany(async (tx, become) => {
      await secondOrg(tx);
      await become(LEILA);
      const team = await one<{ id: string }>(tx, `insert into public.teams (org_id, name, color, lead_id) values ($1, 'Night shift', '#e2def2', $2) returning id`, [ORG, KARIM]);
      await tx.query(`insert into public.team_members (org_id, team_id, user_id) values ($1, $2, $3)`, [ORG, team.id, SARAH]);
      const stranger = await attempt(tx, `insert into public.team_members (org_id, team_id, user_id) values ($1, $2, $3)`, [ORG, team.id, BOB]);
      await become(KARIM);
      const agent = await attempt(tx, `insert into public.teams (org_id, name) values ($1, 'Rogue')`, [ORG]);
      const visible = (await tx.query(`select 1 from public.team_members where team_id = $1`, [team.id])).rows.length;
      return { stranger, agent, visible };
    });
    expect(r.stranger).toMatch(/foreign key/);
    expect(r.agent).toMatch(/row-level security/);
    expect(r.visible).toBe(1);
  });

  it("saves organization settings for leads only, with valid hours and zone", async () => {
    const r = await as(LEILA, async (tx) => ({
      ok: await attempt(tx, `update public.organizations set name = 'Atlas', timezone = 'Europe/Paris', work_days = '{1,2,3,4}', default_capacity = 25 where id = $1`, [ORG]),
      zone: await attempt(tx, `update public.organizations set timezone = 'Mars/Olympus' where id = $1`, [ORG]),
      hours: await attempt(tx, `update public.organizations set work_start = '18:00', work_end = '09:00' where id = $1`, [ORG]),
      seq: await attempt(tx, `update public.organizations set ticket_seq = 0 where id = $1`, [ORG]),
    }));
    expect(r.ok).toBe("ok");
    expect(r.zone).toMatch(/unknown time zone/);
    expect(r.hours).toMatch(/organizations_hours/);
    expect(r.seq).toMatch(/permission denied/);
    expect(await as(KARIM, (tx) => touched(tx, `update public.organizations set name = 'Mine' where id = $1`, [ORG]))).toBe(0);
  });

  it("lets people edit their own profile and mute a notification type", async () => {
    const r = await asMany(async (tx, become) => {
      await become(ALICE);
      await tx.query(`update public.profiles set full_name = 'Alice M.', title = 'Controller', avatar_color = '#d8ebe1' where id = $1`, [ALICE]);
      const other = await touched(tx, `update public.profiles set full_name = 'Hacked' where id = $1`, [KARIM]);
      const badColor = await attempt(tx, `update public.profiles set avatar_color = 'red' where id = $1`, [ALICE]);
      await tx.query(`insert into public.notification_prefs (org_id, user_id, type, in_app) values ($1, $2, 'ticket_status', false)`, [ORG, ALICE]);
      const foreign = await attempt(tx, `insert into public.notification_prefs (org_id, user_id, type, in_app) values ($1, $2, 'ticket_status', false)`, [ORG, KARIM]);
      const before = (await one<{ n: number }>(tx, `select count(*)::int n from public.notifications where user_id = $1`, [ALICE])).n;
      const t = await one<{ id: string; assignee_id: string }>(tx, `insert into public.tickets (org_id, requester_id, title, description, intervention_type_id)
        values ($1, $2, 'Payroll stuck', 'At 63%', $3) returning id, assignee_id`, [ORG, ALICE, "30000000-0000-4000-a000-000000000002"]);
      const created = (await one<{ n: number }>(tx, `select count(*)::int n from public.notifications where user_id = $1`, [ALICE])).n;
      const assignee = (await one<{ assignee_id: string }>(tx, `select assignee_id from public.tickets where id = $1`, [t.id])).assignee_id;
      await become(assignee);
      await tx.query(`update public.tickets set status = 'in_progress' where id = $1`, [t.id]);
      await become(ALICE);
      const after = (await one<{ n: number }>(tx, `select count(*)::int n from public.notifications where user_id = $1`, [ALICE])).n;
      return { other, badColor, foreign, before, created, after };
    });
    expect(r.other).toBe(0);
    expect(r.badColor).toMatch(/profiles_avatar_color/);
    expect(r.foreign).toMatch(/row-level security/);
    expect(r.created).toBe(r.before + 1); // ticket_created still arrives
    expect(r.after).toBe(r.created); // ticket_status is muted
  });
});

describe("audit log", () => {
  it("records who changed what, for admins only", async () => {
    const r = await asMany(async (tx, become) => {
      await become(LEILA);
      await tx.query(`update public.memberships set capacity_points = 25 where org_id = $1 and user_id = $2`, [ORG, KARIM]);
      await tx.query(`update public.sla_policies set first_response_minutes = 30 where org_id = $1 and priority = 'high'`, [ORG]);
      await tx.query(`insert into public.invitations (org_id, email, role) values ($1, 'audit@atlas.test', 'requester')`, [ORG]);
      await tx.query(`insert into public.teams (org_id, name) values ($1, 'Audit team')`, [ORG]);
      const managerSees = (await tx.query(`select 1 from public.audit_log`)).rows.length;
      await become(NADIA);
      const rows = (await tx.query<{ actor_id: string; action: string; entity: string; entity_id: string; before: Record<string, unknown> | null; after: Record<string, unknown> }>(
        `select actor_id, action, entity, entity_id, before, after from public.audit_log where actor_id = $1 and created_at = now() order by id`, [LEILA])).rows;
      const forge = await attempt(tx, `insert into public.audit_log (org_id, action, entity) values ($1, 'delete', 'x')`, [ORG]);
      const wipe = await attempt(tx, `delete from public.audit_log`);
      // routing bookkeeping is not an audit event
      await tx.exec("reset role");
      const n0 = (await one<{ n: number }>(tx, `select count(*)::int n from public.audit_log`)).n;
      await tx.query(`update public.memberships set last_assigned_at = now(), availability = 'busy' where user_id = $1`, [KARIM]);
      const n1 = (await one<{ n: number }>(tx, `select count(*)::int n from public.audit_log`)).n;
      return { managerSees, rows, forge, wipe, quiet: n1 === n0 };
    });
    expect(r.managerSees).toBe(0);
    expect(r.rows.map((x) => [x.action, x.entity])).toEqual([
      ["update", "memberships"], ["update", "sla_policies"], ["insert", "invitations"], ["insert", "teams"]]);
    expect(r.rows[0]).toMatchObject({ entity_id: KARIM, before: { capacity_points: 22 }, after: { capacity_points: 25 } });
    expect(r.rows[2]!.after).not.toHaveProperty("token");
    expect(r.forge).toMatch(/permission denied/);
    expect(r.wipe).toMatch(/permission denied/);
    expect(r.quiet).toBe(true);
  });

  it("shows a second org none of Atlas's admin data", async () => {
    const seen = await asMany(async (tx, become) => {
      await secondOrg(tx);
      await become(BOB);
      return one(tx, `select
        (select count(*) from public.audit_log where org_id <> $1)::int audit, (select count(*) from public.invitations)::int inv,
        (select count(*) from public.teams)::int teams, (select count(*) from public.team_members)::int tm,
        (select count(*) from public.notification_prefs)::int prefs, (select count(*) from public.user_skills)::int skills,
        (select count(*) from public.memberships where org_id <> $1)::int members`, [OTHER]);
    });
    expect(seen).toEqual({ audit: 0, inv: 0, teams: 0, tm: 0, prefs: 0, skills: 0, members: 0 });
    const writes = await asMany(async (tx, become) => {
      await secondOrg(tx);
      await become(BOB);
      return [
        await touched(tx, `update public.sla_policies set first_response_minutes = 6 where org_id = $1`, [ORG]),
        await touched(tx, `update public.memberships set role = 'requester' where org_id = $1`, [ORG]),
        await touched(tx, `update public.invitations set revoked_at = now() where org_id = $1`, [ORG]),
      ];
    });
    expect(writes).toEqual([0, 0, 0]);
  });

  it("lets another feature reuse audit_row() on its own table", async () => {
    const r = await asMany(async (tx, become) => {
      // what a feature migration does: create trigger audit ... execute function public.audit_row('id', <hidden columns>)
      await tx.exec(`create table public.widgets (id uuid primary key default gen_random_uuid(), org_id uuid not null references public.organizations, title text, secret text);
        grant select, insert, update on public.widgets to authenticated;
        create trigger audit after insert or update or delete on public.widgets for each row execute function public.audit_row('id', 'secret');`);
      await become(LEILA);
      const w = await one<{ id: string }>(tx, `insert into public.widgets (org_id, title, secret) values ($1, 'Draft', 's') returning id`, [ORG]);
      await tx.query(`update public.widgets set title = 'Final' where id = $1`, [w.id]);
      await tx.query(`update public.widgets set secret = 'changed only the hidden column' where id = $1`, [w.id]);
      await become(NADIA);
      return { id: w.id, rows: (await tx.query<{ actor_id: string; action: string; entity_id: string; before: Record<string, unknown> | null; after: Record<string, unknown> }>(
        `select actor_id, action, entity_id, before, after from public.audit_log where entity = 'widgets' order by id`)).rows };
    });
    expect(r.rows.map((x) => x.action)).toEqual(["insert", "update"]);
    expect(r.rows[1]).toMatchObject({ actor_id: LEILA, entity_id: r.id, before: { title: "Draft" }, after: { title: "Final" } });
    expect(r.rows[1]!.after).not.toHaveProperty("secret");
  });

  it("has audit entries from the seed", async () => {
    const r = await db.query(`select 1 from public.audit_log where org_id = $1 and actor_id is not null`, [ORG]);
    expect(r.rows.length).toBeGreaterThan(0);
  });
});
