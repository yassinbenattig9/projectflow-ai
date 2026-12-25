import { beforeAll, describe, expect, it, vi } from "vitest";
vi.hoisted(() => { process.env.SUPABASE_URL ??= "http://127.0.0.1:1"; process.env.SUPABASE_ANON_KEY ??= "x"; process.env.SUPABASE_SERVICE_ROLE_KEY ??= "x"; process.env.MAIL_LINK_SECRET ??= "x".repeat(40); });
import type { Transaction } from "@electric-sql/pglite";
import { hasProof } from "./routes/security.js";
import { ALICE, KARIM, LEILA, NADIA, ORG, SARAH, asRole, bootDb, db, fails, one } from "./test/db";

const ORG2 = "00000000-0000-4000-a000-0000000000f2", sid = (u: string) => u.replace(/^1/, "9");
/** What GoTrue owns, as far as the migration touches it (checked against the real GoTrue 2.199 by hand). */
const AUTH = `
  create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid not null, created_at timestamptz default now(), updated_at timestamptz,
    refreshed_at timestamp, not_after timestamptz, aal text, user_agent text, ip inet);
  create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid not null, status text not null);
  create table auth.mfa_amr_claims (id uuid primary key default gen_random_uuid(), session_id uuid references auth.sessions on delete cascade, updated_at timestamptz default now(), authentication_method text);
  select public.security_attach();`;
beforeAll(async () => { await bootDb(); await db.exec(AUTH); }, 120_000);

type Become = (uid: string, aal?: string | null) => Promise<void>;
/** One rolled-back transaction. `sudo()` is the server; `be(user, "aal1")` is that person's browser session. */
async function world(fn: (tx: Transaction, be: Become, sudo: () => Promise<unknown>) => Promise<void>) {
  await db.transaction(async (tx) => {
    const claims = (c: object) => tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(c)]);
    const sudo = async () => { await tx.exec("reset role"); await claims({}); };
    const be: Become = async (uid, aal = "aal1") => {
      await sudo();
      if (aal) {
        await tx.query("insert into auth.sessions (id, user_id, aal, user_agent, ip) values ($1, $2, $3, 'Chrome/1 Mac OS X', '203.0.113.9') on conflict (id) do nothing", [sid(uid), uid, aal]);
        if (aal === "aal2") await tx.query("insert into auth.mfa_amr_claims (session_id, authentication_method) values ($1, 'totp')", [sid(uid)]);
      }
      await claims({ sub: uid, role: "authenticated", ...(aal && { aal, session_id: sid(uid) }) });
      await tx.exec("set local role authenticated");
    };
    await fn(tx, be, sudo);
    await tx.rollback();
  }).catch((e) => { if (!String(e).includes("rollback")) throw e; });
}
const factor = (tx: Transaction, uid: string) => tx.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [uid]);
const count = async (tx: Transaction, sql: string) => Number((await one<{ n: number }>(tx, `select count(*) as n from ${sql}`)).n);
/** A refused statement would end the transaction: try it in a savepoint. */
async function refused(tx: Transaction, sql: string, msg: RegExp, params: unknown[] = []) {
  await tx.exec("savepoint s"); await fails(tx.query(sql, params), msg); await tx.exec("rollback to savepoint s");
}

describe("two-step verification is enforced in the database", () => {
  it("closes everything to a password-only session of someone with an authenticator", () => world(async (tx, be, sudo) => {
    await factor(tx, KARIM);
    await be(KARIM, "aal1");
    for (const table of ["tickets", "tasks", "projects", "memberships", "organizations", "notifications", "copilot_threads", "time_entries", "ticket_comments"]) expect(await count(tx, `public.${table}`), table).toBe(0);
    expect(await count(tx, "public.profiles")).toBe(1); // their own
    await refused(tx, "select public.set_availability($1, 'away')", /finish two-step verification/, [ORG]); // an RPC that never asks a helper
    await refused(tx, "select public.mfa_codes_new()", /enter a code/);
    await refused(tx, "select public.end_sessions()", /finish two-step/);
    await sudo(); await tx.query("update auth.sessions set aal = 'aal2'");
    await be(KARIM, "aal2");
    expect(await count(tx, "public.tickets")).toBeGreaterThan(0);
  }));
  it("keeps API keys and jobs working: their claims carry no session", () => world(async (tx, be) => {
    await factor(tx, KARIM);
    await be(KARIM, null);
    expect(await count(tx, "public.tickets")).toBeGreaterThan(0);
  }));
  it("ends a session at once, although its token is still valid", () => world(async (tx, be, sudo) => {
    await be(KARIM);
    await sudo(); await tx.query("delete from auth.sessions where id = $1", [sid(KARIM)]);
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: KARIM, role: "authenticated", aal: "aal1", session_id: sid(KARIM) })]);
    await tx.exec("set local role authenticated");
    expect(await count(tx, "public.tickets")).toBe(0);
  }));
  it("an admin requires it, after a grace period, for their workspace only", () => world(async (tx, be, sudo) => {
    await be(LEILA, "aal2"); await refused(tx, "select public.security_require_mfa($1, 7)", /only an admin/, [ORG]);
    await be(NADIA, "aal1"); await refused(tx, "select public.security_require_mfa($1, 7)", /for yourself first/, [ORG]);
    await sudo(); await tx.query("delete from auth.sessions"); await factor(tx, NADIA);
    await tx.query("insert into public.organizations (id, name, slug) values ($1, 'Other', 'other-sec')", [ORG2]);
    await tx.query("insert into public.memberships (org_id, user_id, role) values ($1, $2, 'agent')", [ORG2, KARIM]);
    await be(NADIA, "aal2");
    await refused(tx, "select public.security_require_mfa($1, 7)", /only an admin/, [ORG2]);
    await tx.query("select public.security_require_mfa($1, 7)", [ORG]);
    await be(KARIM); expect(await count(tx, "public.tickets")).toBeGreaterThan(0); // grace
    const me = (await one<{ m: { required: { closed: boolean }[] } }>(tx, "select public.security_me() as m")).m;
    expect(me.required).toMatchObject([{ closed: false }]);
    await sudo(); await tx.query("update public.security_settings set mfa_required_from = now() - interval '1 minute'");
    expect(await count(tx, "public.mail_outbox where data->>'kind' = 'mfa_required'")).toBeGreaterThan(3);
    await be(KARIM);
    expect(await count(tx, "public.tickets")).toBe(0);
    expect(await count(tx, "public.profiles")).toBe(1); // colleagues' names are behind it too
    const { d } = await one<{ d: Record<string, unknown[]> }>(tx, "select public.my_personal_data() d");
    expect([d.left_out!.length, d.time_entries, d.kb_articles, d.ticket_comments]).toEqual([1, [], [], []]);
    expect((await tx.query("select org_id from public.memberships")).rows.map((r) => (r as { org_id: string }).org_id)).toEqual([ORG2]); // the other one stays open
    await refused(tx, "update public.security_settings set mfa_required_from = null", /permission denied/);
  }));
});

describe("recovery and reset", () => {
  it("stores ten codes hashed, locks after five wrong ones, and one good code removes the authenticator", () => world(async (tx, be, sudo) => {
    await factor(tx, KARIM); await be(KARIM, "aal2");
    const { c } = await one<{ c: string[] }>(tx, "select public.mfa_codes_new() as c");
    expect(new Set(c).size).toBe(10);
    await sudo(); expect(JSON.stringify((await tx.query("select * from public.security_recovery")).rows)).not.toContain(c[0]!.replace(/-/g, ""));
    await tx.query("delete from auth.sessions"); await be(KARIM, "aal1");
    await refused(tx, "select * from public.security_recovery", /permission denied/);
    const attempt = async (x: string) => (await one<{ r: boolean }>(tx, "select public.mfa_recover($1) as r", [x])).r;
    for (let i = 0; i < 5; i++) expect(await attempt("0000")).toBe(false);
    await refused(tx, "select public.mfa_recover($1)", /15 minutes/, [c[0]]);
    await sudo(); await tx.query("update public.security_recovery set tries_from = now() - interval '16 minutes'"); await be(KARIM, "aal1");
    expect(await attempt(c[0]!.toUpperCase())).toBe(true);
    expect(await count(tx, "public.tickets")).toBeGreaterThan(0);
    await sudo(); expect(await count(tx, "auth.mfa_factors")).toBe(0); expect(await count(tx, "public.security_recovery")).toBe(0);
  }));
  it("cannot be turned off without a fresh code, even through Auth's own API", () => world(async (tx, be, sudo) => {
    await factor(tx, KARIM); await be(KARIM, "aal2"); await sudo();
    await tx.query("update auth.mfa_amr_claims set updated_at = now() - interval '11 minutes'");
    await refused(tx, "delete from auth.mfa_factors", /enter a code/);
    await tx.query("update auth.mfa_amr_claims set updated_at = now()"); await tx.query("delete from auth.mfa_factors");
    expect(await count(tx, "public.audit_log where action = 'mfa_off'")).toBe(1);
  }));
  it("an admin resets it only for someone who belongs to no other workspace", () => world(async (tx, be, sudo) => {
    await factor(tx, KARIM); await factor(tx, SARAH); await factor(tx, NADIA);
    await tx.query("insert into public.organizations (id, name, slug) values ($1, 'Other', 'other-sec')", [ORG2]);
    await tx.query("insert into public.memberships (org_id, user_id, role) values ($1, $2, 'agent')", [ORG2, KARIM]);
    await be(LEILA, "aal2"); await refused(tx, "select public.mfa_reset_member($1, $2)", /only an admin/, [ORG, SARAH]);
    await refused(tx, "select * from public.security_members($1)", /only an admin/, [ORG]);
    await be(NADIA, "aal2");
    await refused(tx, "select public.mfa_reset_member($1, $2)", /another workspace/, [ORG, KARIM]);
    await tx.query("select public.mfa_reset_member($1, $2)", [ORG, SARAH]);
    await sudo(); expect(await count(tx, "auth.mfa_factors")).toBe(2);
  }));
  it("needs a recent sign-in to change the email address", () => world(async (tx, be, sudo) => {
    await sudo(); await refused(tx, "update auth.users set email_change = 'x@y.test' where id = $1", /sign in again/, [KARIM]);
    await be(KARIM); await sudo(); await tx.query("insert into auth.mfa_amr_claims (session_id, authentication_method) values ($1, 'password')", [sid(KARIM)]);
    await tx.query("update auth.users set email_change = 'x@y.test' where id = $1", [KARIM]);
  }));
});

describe("audit log", () => {
  it("records sign-ins with address and device, and mails only for a new one", () => world(async (tx, _be, sudo) => {
    await sudo();
    const signIn = (ua: string, ip: string) => tx.query("insert into auth.sessions (user_id, user_agent, ip) values ($1, $2, $3)", [KARIM, ua, ip]);
    const mails = () => count(tx, "public.mail_outbox where data->>'kind' = 'new_device'");
    await signIn("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Chrome/140 Safari/537", "203.0.113.9"); expect(await mails()).toBe(0);
    await signIn("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Chrome/141 Safari/537", "203.0.200.1"); expect(await mails()).toBe(0);
    await signIn("Mozilla/5.0 (Windows NT 10.0) Firefox/130", "198.51.100.1"); expect(await mails()).toBe(1);
    expect(await one(tx, "select host(ip) as ip, device from public.audit_log where action = 'signed_in' order by id desc limit 1")).toEqual({ ip: "198.51.100.1", device: "Firefox · Windows" });
  }));
  it("records failed passwords for known accounts, capped, and answers the same", () => asRole("service_role", null, async (tx) => {
    await tx.exec("reset role");
    const hook = async (e: object) => (await one<{ r: object }>(tx, "select public.auth_attempt_hook($1) as r", [JSON.stringify(e)])).r;
    expect(await hook({ user_id: KARIM, valid: false })).toEqual({ decision: "continue" });
    expect(await hook({ user_id: KARIM, valid: true })).toEqual({ decision: "continue" });
    expect(await hook({ user_id: "not-a-uuid", valid: false })).toEqual({ decision: "continue" });
    expect(await count(tx, "public.audit_log where action = 'sign_in_failed'")).toBe(1);
  }));
  it("erases what is past the workspace's limit, and keeps removals of members", () => world(async (tx, be, sudo) => {
    await be(NADIA, null); await refused(tx, "select public.security_set_retention($1, 30)", /90 days/, [ORG]);
    await tx.query("select public.security_set_retention($1, 90)", [ORG]);
    await sudo(); await tx.query(`insert into public.audit_log (org_id, action, entity, created_at) values ($1, 'delete', 'memberships', now() - interval '1 year'), ($1, 'update', 'teams', now() - interval '1 year')`, [ORG]);
    await tx.query("select public.audit_purge()");
    expect(await count(tx, "public.audit_log where created_at < now() - interval '300 days'")).toBe(1);
  }));
  it("lets nobody but the admin read it", () => world(async (tx, be) => {
    await be(LEILA, null); expect(await count(tx, "public.audit_log")).toBe(0);
    await refused(tx, "select public.audit_purge()", /permission denied/); await refused(tx, "select public.security_drop_factors($1)", /permission denied/, [KARIM]);
  }));
});

describe("joining through a proven domain", () => {
  const NEW = "20000000-0000-4000-a000-0000000000aa";
  const person = (tx: Transaction, email: string, sent: string | null) => tx.query("insert into auth.users (id, email, email_confirmed_at, confirmation_sent_at, raw_user_meta_data) values ($1, $2, now(), $3, '{}')", [NEW, email, sent]);
  const open = async (tx: Transaction, be: Become, sudo: () => Promise<unknown>) => {
    await be(NADIA, null); await tx.query("insert into public.workspace_domains (org_id, domain) values ($1, 'atlas-group.com')", [ORG]);
    await refused(tx, "update public.workspace_domains set auto_join = true", /prove that you own/);
    await refused(tx, "update public.workspace_domains set verified_at = now()", /permission denied/);
    await sudo(); await tx.query("update public.workspace_domains set verified_at = now(), auto_join = true");
  };
  it("refuses public providers and people who are not admins", () => world(async (tx, be) => {
    await be(NADIA, null);
    for (const d of ["gmail.com", "yahoo.fr", "outlook.com", "yahoo.co.uk"]) await refused(tx, "insert into public.workspace_domains (org_id, domain) values ($1, $2)", /public email provider/, [ORG, d]);
    for (const u of [LEILA, ALICE]) { await be(u, null); await refused(tx, "insert into public.workspace_domains (org_id, domain) values ($1, 'atlas-group.com')", /row-level security/, [ORG]); }
  }));
  it("lets a verified address in as a requester, once removed not again", () => world(async (tx, be, sudo) => {
    await open(tx, be, sudo); await person(tx, "New@Atlas-Group.com", "2026-01-01");
    await be(NEW); expect((await tx.query("select name from public.domain_workspaces()")).rows).toHaveLength(1);
    await tx.query("select public.domain_join($1)", [ORG]);
    expect(await one(tx, "select role from public.memberships where user_id = $1", [NEW])).toEqual({ role: "requester" });
    await be(NADIA, null); await tx.query("delete from public.memberships where user_id = $1", [NEW]);
    await be(NEW); await refused(tx, "select public.domain_join($1)", /ask an admin/, [ORG]);
  }));
  it("ignores an address nobody proved, and other domains", async () => {
    for (const [mail, sent] of [["ceo@atlas-group.com", null], ["a@sub.atlas-group.com", "2026-01-01"]] as const) {
      await world(async (tx, be, sudo) => { await open(tx, be, sudo); await person(tx, mail, sent); await be(NEW); await refused(tx, "select public.domain_join($1)", /ask an admin/, [ORG]); });
    }
  });
  it("reads the TXT record strictly", async () => {
    const dns = (...r: string[][]) => async () => r;
    expect(await hasProof("a.com", "tok", dns(["other"], ["projectflow-", "verify=tok"]))).toBe(true);
    expect(await hasProof("a.com", "tok", dns(["projectflow-verify=token"]))).toBe(false);
    expect(await hasProof("a.com", "tok", async () => { throw Object.assign(new Error(), { code: "ENOTFOUND" }); })).toBe(false);
    await expect(hasProof("a.com", "tok", async () => { throw Object.assign(new Error(), { code: "ETIMEOUT" }); })).rejects.toThrow();
  });
});

it("writes security emails in both languages, always sent, escaping the device name", async () => {
  const { render } = await import("./lib/mail-templates.js");
  const env = { from: "a@b.test", webOrigin: "https://app.test" } as Parameters<typeof render>[2];
  for (const lang of ["en", "fr"] as const) for (const kind of ["new_device", "password_changed", "email_changed", "mfa_off", "mfa_required"]) {
    const m = render({ id: "1", org_id: ORG, to_email: "k@x.test", user_id: null, template: "security_alert", lang, ticket_id: null, attempts: 1, data: { kind, at: "2027-01-01T10:00:00Z", device: "<b>x</b>", ip: "203.0.113.9", path: "/app/settings/security" } }, "Acme", env);
    expect(m.html).not.toContain("<b>x</b>"); expect(m.text).toContain("2027"); expect(m.headers["List-Unsubscribe"]).toBeUndefined();
  }
});
