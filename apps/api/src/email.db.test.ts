import type { Transaction } from "@electric-sql/pglite";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, ORG, as, asMany, asRole, bootDb, fails, one } from "./test/db";

const REVIEW = "a7000000-0000-4000-a000-000000000002", IGNORED = "a7000000-0000-4000-a000-000000000003";
let job: typeof import("./jobs/email-intake");
beforeAll(async () => {
  // the job imports lib/ctx (env validated at import) and lib/ai (no key: the deterministic fallback classifies)
  Object.assign(process.env, { SUPABASE_URL: "http://localhost:54321", SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
  delete process.env.GROQ_API_KEY; delete process.env.ANTHROPIC_API_KEY;
  job = await import("./jobs/email-intake");
  await bootDb();
}, 120_000);

const msg = (over: Record<string, unknown> = {}) => ({
  message_id: `m-${Math.random()}`, thread_id: null, from_email: "alice@atlas.test", from_name: "Alice", subject: "VPN down",
  body: "The VPN fails since this morning.", received_at: new Date().toISOString(), verdict: "request", confidence: 0.9,
  reason: "Asks for help.", title: "VPN fails", priority: "high", intervention_type_id: null, auth: "pass", ...over,
});
const record = (tx: Transaction, m: Record<string, unknown>) => one<{ s: string }>(tx, `select public.email_intake_record($1, $2::jsonb) s`, [ORG, JSON.stringify(m)]).then((r) => r.s);
const count = (tx: Transaction, sql: string, p: unknown[] = []) => one<{ n: number }>(tx, `select count(*)::int n from (${sql}) x`, p).then((r) => r.n);

describe("email intake: who sees what", () => {
  it("shows the inbox and settings to leads only", async () => {
    expect(await as(LEILA, (tx) => count(tx, "select 1 from public.email_messages"))).toBe(3);
    expect(await as(NADIA, (tx) => count(tx, "select 1 from public.email_intake_settings"))).toBe(1);
    for (const u of [ALICE, KARIM]) {
      expect(await as(u, (tx) => count(tx, "select 1 from public.email_messages"))).toBe(0);
      expect(await as(u, (tx) => count(tx, "select 1 from public.email_intake_settings"))).toBe(0);
    }
  });

  it("keeps another organization's emails out of sight", () => asMany(async (tx, become) => {
    await tx.query(`insert into public.organizations (id, name, slug) values ('00000000-0000-4000-a000-0000000000ff', 'Other', 'other')`);
    await tx.query(`insert into public.email_messages (org_id, message_id, from_email, received_at, verdict, confidence, status)
      values ('00000000-0000-4000-a000-0000000000ff', 'x', 'x@ex.com', now(), 'request', 0.9, 'needs_review')`);
    await become(LEILA);
    expect(await count(tx, "select 1 from public.email_messages where org_id <> $1", [ORG])).toBe(0);
  }));

  it("lets leads change the switches but not the job's bookkeeping or the inbox", async () => {
    await as(LEILA, async (tx) => {
      expect((await tx.query(`update public.email_intake_settings set enabled = false, auto_create = false where org_id = $1 returning 1`, [ORG])).rows).toHaveLength(1);
      await fails(tx.query(`update public.email_intake_settings set cursor = 'x'`), /permission denied/);
    });
    await as(LEILA, (tx) => fails(tx.query(`update public.email_messages set status = 'created'`), /permission denied/));
    await as(LEILA, (tx) => fails(tx.query(`insert into public.email_messages (org_id, message_id, from_email, received_at, verdict, confidence, status) values ($1, 'y', 'a@b.c', now(), 'request', 1, 'created')`, [ORG]), /permission denied/));
    await as(KARIM, async (tx) => expect((await tx.query(`update public.email_intake_settings set enabled = false returning 1`)).rows).toHaveLength(0));
    await as(LEILA, (tx) => fails(record(tx, msg()), /permission denied/));
  });

  it("accepts plain label names only, so a label can't smuggle search syntax into the mail server's query", async () => {
    for (const ok of ["Support", "it-helpdesk", "Support/Requests", "INBOX"]) {
      await as(LEILA, async (tx) => expect((await tx.query(`update public.email_intake_settings set mailbox = $2 where org_id = $1 returning 1`, [ORG, ok])).rows).toHaveLength(1));
    }
    for (const bad of ["support OR in:anywhere", "label:other", '"x"', "(a)", "-support", "a b"]) {
      await as(LEILA, (tx) => fails(tx.query(`update public.email_intake_settings set mailbox = $2 where org_id = $1`, [ORG, bad]), /email_intake_settings_mailbox_name/));
    }
  });
});

describe("email intake: recording (service role)", () => {
  it("turns a confident request from a member into a ticket and tells the requester and the leads", () => asRole("service_role", null, async (tx) => {
    expect(await record(tx, msg({ message_id: "r1" }))).toBe("created");
    const e = await one<{ ticket_id: string; sender_id: string }>(tx, `select ticket_id, sender_id from public.email_messages where message_id = 'r1'`);
    const t = await one<{ requester_id: string; number: number; priority: string; title: string }>(tx, `select requester_id, number, priority, title from public.tickets where id = $1`, [e.ticket_id]);
    expect(t).toMatchObject({ requester_id: ALICE, priority: "high", title: "VPN fails" });
    expect(e.sender_id).toBe(ALICE);
    const notes = await tx.query<{ user_id: string; title: string; entity_type: string }>(`select user_id, title, entity_type from public.notifications where type = 'email_intake' and entity_id = $1`, [e.ticket_id]);
    expect(notes.rows).toContainEqual({ user_id: ALICE, title: `Your email became TCK-${t.number}`, entity_type: "ticket" });
    expect(notes.rows).toContainEqual({ user_id: LEILA, title: `Ticket from email: TCK-${t.number}`, entity_type: "ticket" });
    // one notice for the requester, not received + assigned + became
    expect(await count(tx, `select 1 from public.notifications where user_id = $1 and entity_id = $2`, [ALICE, e.ticket_id])).toBe(1);
    expect(await one(tx, `select description from public.tickets where id = $1`, [e.ticket_id])).toEqual({ description: "The VPN fails since this morning." });
    expect(await record(tx, msg({ message_id: "r1" }))).toBe("duplicate");
    expect(await count(tx, "select 1 from public.email_messages where message_id = 'r1'")).toBe(1);
  }));

  it("holds unknown senders, low confidence and auto-create off for review; ignores non-requests", () => asRole("service_role", null, async (tx) => {
    expect(await record(tx, msg({ from_email: "stranger@ex.com", subject: "Need access" }))).toBe("needs_review");
    expect(await count(tx, `select 1 from public.notifications where type = 'email_intake' and title = 'Email to review: Need access' and user_id = $1`, [LEILA])).toBe(1);
    expect(await record(tx, msg({ confidence: 0.4 }))).toBe("needs_review");
    expect(await record(tx, msg({ verdict: "not_request", from_email: "noreply@news.example", subject: "Digest" }))).toBe("ignored");
    expect(await count(tx, `select 1 from public.notifications where title like '%Digest%'`)).toBe(0);
    await tx.query(`update public.email_intake_settings set auto_create = false where org_id = $1`, [ORG]);
    expect(await record(tx, msg())).toBe("needs_review");
  }));

  it("adds a reply in a known thread as a comment, but only from someone who may post there", () => asRole("service_role", null, async (tx) => {
    expect(await record(tx, msg({ message_id: "t1", thread_id: "th" }))).toBe("created");
    const { ticket_id } = await one<{ ticket_id: string }>(tx, `select ticket_id from public.email_messages where message_id = 't1'`);
    expect(await record(tx, msg({ message_id: "t2", thread_id: "th", body: "It is the HP printer." }))).toBe("commented");
    expect(await count(tx, `select 1 from public.ticket_comments where ticket_id = $1 and author_id = $2 and body = 'It is the HP printer.' and not is_internal`, [ticket_id, ALICE])).toBe(1);
    // another requester replying in the thread can't post on Alice's ticket
    expect(await record(tx, msg({ message_id: "t3", thread_id: "th", from_email: "sami@atlas.test" }))).toBe("needs_review");
    expect(await record(tx, msg({ message_id: "t4", thread_id: "th", from_email: "karim@atlas.test" }))).toBe("commented");
  }));
});

describe("email intake: forged senders and loops (S-3)", () => {
  it("holds a member's address that could not be verified for review, unless the org trusts unverified senders", () => asRole("service_role", null, async (tx) => {
    for (const auth of ["unknown", "fail", undefined]) {
      expect(await record(tx, msg({ message_id: `s-${auth}`, auth }))).toBe("needs_review");
    }
    expect(await one(tx, `select reason, auth, sender_id from public.email_messages where message_id = 's-fail'`)).toEqual({ reason: "Sender could not be verified", auth: "fail", sender_id: ALICE });
    expect(await count(tx, `select 1 from public.tickets where requester_id = $1 and title = 'VPN fails'`, [ALICE])).toBe(0);
    expect(await record(tx, msg({ message_id: "s-ok" }))).toBe("created"); // verified: filed as Alice
    await tx.query(`update public.email_intake_settings set trust_unverified_senders = true where org_id = $1`, [ORG]);
    expect(await record(tx, msg({ message_id: "s-trusted", auth: "unknown" }))).toBe("created");
  }));

  it("does not post a forged staff reply in a known thread", () => asRole("service_role", null, async (tx) => {
    expect(await record(tx, msg({ message_id: "f1", thread_id: "fth" }))).toBe("created");
    expect(await record(tx, msg({ message_id: "f2", thread_id: "fth", from_email: "karim@atlas.test", auth: "unknown", body: "Closing this." }))).toBe("needs_review");
    expect(await count(tx, `select 1 from public.ticket_comments where body = 'Closing this.'`)).toBe(0);
  }));

  it("ignores auto-replies, even in a known thread, and never records our own sent mail", () => asRole("service_role", null, async (tx) => {
    expect(await record(tx, msg({ message_id: "a1", thread_id: "ath" }))).toBe("created");
    expect(await record(tx, msg({ message_id: "a2", thread_id: "ath", subject: "Automatic reply: VPN", auto_reply: true }))).toBe("ignored");
    expect(await one(tx, `select reason from public.email_messages where message_id = 'a2'`)).toEqual({ reason: "Automatic reply, not processed." });
    await tx.query(`insert into public.email_outbox (org_id, to_email, subject, body, status, sent_message_id) values ($1, 'alice@atlas.test', 'Re: x', 'Hi', 'sent', 'sent-1')`, [ORG]);
    expect(await record(tx, msg({ message_id: "sent-1", from_email: "support@atlas.test" }))).toBe("duplicate");
    expect(await count(tx, `select 1 from public.email_messages where message_id = 'sent-1'`)).toBe(0);
  }));
});

describe("email intake: a lead decides", () => {
  it("creates the ticket for the sender, as a member or as a contact, once", () => as(LEILA, async (tx) => {
    const e = await one<{ status: string; ticket_id: string; decided_by: string }>(tx, `select status, ticket_id, decided_by from public.email_intake_decide($1, true)`, [REVIEW]);
    expect(e).toMatchObject({ status: "created", decided_by: LEILA });
    // the sender is nobody here: their ticket is theirs, not the lead's
    expect(await one(tx, `select t.requester_id, c.email = m.from_email as theirs from public.tickets t join public.contacts c on c.id = t.contact_id
      join public.email_messages m on m.ticket_id = t.id where t.id = $1`, [e.ticket_id])).toEqual({ requester_id: null, theirs: true });
    await fails(tx.query(`select public.email_intake_decide($1, false)`, [REVIEW]), /already handled/);
  }));

  it("ignores, and can still create from an ignored email (audited)", () => as(NADIA, async (tx) => {
    expect(await one(tx, `select status from public.email_intake_decide($1, false)`, [REVIEW])).toEqual({ status: "ignored" });
    expect(await one(tx, `select status from public.email_intake_decide($1, true)`, [IGNORED])).toEqual({ status: "created" });
    expect(await count(tx, `select 1 from public.audit_log where entity = 'email_messages' and actor_id = $1`, [NADIA])).toBe(2);
  }));

  it("refuses agents and requesters", async () => {
    for (const u of [KARIM, ALICE]) await as(u, (tx) => fails(tx.query(`select public.email_intake_decide($1, true)`, [REVIEW]), /Email not found/));
  });
});

describe("email intake pipeline (fixture MCP server → classifier → database)", () => {
  const cfg = {
    command: process.execPath, args: [fileURLToPath(new URL("../scripts/email-fixture-server.mjs", import.meta.url))],
    listTool: "search_emails", listArgs: '{"label":"{label}","since":"{since}","maxResults":"{limit}"}', readTool: "read_email", readIdArg: "messageId",
  };
  const store = (tx: Transaction): import("./jobs/email-intake").IntakeStore => ({
    settings: (org) => tx.query<{ enabled: boolean; mailbox: string; cursor: string | null }>(`select enabled, mailbox, cursor from public.email_intake_settings where org_id = $1`, [org]).then((r) => r.rows[0] ?? null),
    seen: (org, ids) => tx.query<{ message_id: string }>(`select message_id from public.email_messages where org_id = $1 and message_id = any($2)`, [org, ids]).then((r) => new Set(r.rows.map((x) => x.message_id))),
    catalog: async (org) => ({
      apps: (await tx.query<{ id: string; name: string }>(`select id, name from public.applications where org_id = $1`, [org])).rows,
      types: (await tx.query<{ id: string; name: string; application_id: string | null; default_minutes: number }>(`select id, name, application_id, default_minutes from public.intervention_types where org_id = $1`, [org])).rows,
    }),
    record: (org, m) => one<{ s: string }>(tx, `select public.email_intake_record($1, $2::jsonb) s`, [org, JSON.stringify(m)]).then((r) => r.s),
    finish: async (org, r) => { await tx.query(`update public.email_intake_settings set cursor = $2, last_error = $3, last_checked_at = now() where org_id = $1`, [org, r.cursor, r.error]); },
  });

  it("files, comments, holds and ignores each email once", () => asRole("service_role", null, async (tx) => {
    const r = await job.checkOrg(ORG, store(tx), cfg);
    expect(r).toEqual({ created: 2, commented: 1, needs_review: 1, ignored: 1, duplicate: 0, failed: 0, error: null });
    const rows = (await tx.query<{ message_id: string; status: string; subject: string; body: string }>(`select message_id, status, subject, body from public.email_messages where message_id like 'fx-%' order by message_id`)).rows;
    expect(rows.map((x) => [x.message_id, x.status])).toEqual([["fx-1", "created"], ["fx-2", "commented"], ["fx-3", "needs_review"], ["fx-4", "ignored"], ["fx-5", "created"]]);
    expect(rows[0]!.body).not.toContain("Senior Accountant"); // signature stripped
    expect(rows[1]!.body).toBe("Précision : c'est la HP près de la salle B."); // quoted reply stripped
    expect(await count(tx, `select 1 from public.ticket_comments where body = $1`, [rows[1]!.body])).toBe(1); // the sender's words, verbatim
    expect(await one(tx, `select priority, ai_instructions from public.email_messages where message_id = 'fx-5'`)).toEqual({ priority: "high", ai_instructions: true });
    const s = await one<{ cursor: string; last_error: string | null }>(tx, `select cursor, last_error from public.email_intake_settings where org_id = $1`, [ORG]);
    expect(s.last_error).toBeNull();
    expect(Date.parse(s.cursor)).toBeGreaterThan(Date.now() - 60 * 60_000);

    // same mailbox again from scratch: every message is recognised by its id, nothing is filed twice
    await tx.query(`update public.email_intake_settings set cursor = null where org_id = $1`, [ORG]);
    expect(await job.checkOrg(ORG, store(tx), cfg)).toMatchObject({ created: 0, commented: 0, needs_review: 0, ignored: 0, duplicate: 5 });
  }), 30_000);

  it("reads only the labels the operator allows when EMAIL_INTAKE_MAILBOXES is set", () => asRole("service_role", null, async (tx) => {
    const r = await job.checkOrg(ORG, store(tx), { ...cfg, mailboxes: ["support"] });
    expect(r).toMatchObject({ created: 0, needs_review: 0, error: expect.stringContaining("not allowed") });
    expect(await count(tx, `select 1 from public.email_messages where message_id like 'fx-%'`)).toBe(0);
    expect(await job.checkOrg(ORG, store(tx), { ...cfg, mailboxes: ["support", "inbox"] })).toMatchObject({ created: 2, error: null });
  }), 30_000);

  it("reads several named servers, each from its own cursor", () => asRole("service_role", null, async (tx) => {
    const r = await job.checkOrg(ORG, store(tx), [{ ...cfg, name: "gmail" }, { ...cfg, name: "outlook", labelMap: { inbox: "inbox" } }]);
    // same fixture mailbox twice: the second server finds every message already filed
    expect(r).toMatchObject({ created: 2, commented: 1, needs_review: 1, ignored: 1, duplicate: 5, error: null });
    const { cursor } = await one<{ cursor: string }>(tx, `select cursor from public.email_intake_settings where org_id = $1`, [ORG]);
    const cursors = JSON.parse(cursor) as Record<string, string>;
    expect(Object.keys(cursors).sort()).toEqual(["gmail", "outlook"]);
    expect(Date.parse(cursors.gmail!)).toBeGreaterThan(Date.now() - 60 * 60_000);
    // one server failing is reported by name and does not stop the other
    const bad = await job.checkOrg(ORG, store(tx), [{ ...cfg, name: "gmail", listTool: "nope" }, { ...cfg, name: "outlook" }]);
    expect(bad?.error).toMatch(/^gmail: .*Unknown tool/);
    expect(bad?.duplicate).toBeGreaterThan(0);
  }), 30_000);

  it("skips our own sent mail and our own address, ignores auto-replies, holds unauthenticated senders", () => asRole("service_role", null, async (tx) => {
    const dir = mkdtempSync(join(tmpdir(), "pf-email-"));
    const file = join(dir, "mail.json");
    writeFileSync(file, JSON.stringify([
      { id: "lp-1", minutesAgo: 9, from: "alice@atlas.test", subject: "Printer broken", body: "The printer is broken, please help, error 42.", headers: {} },
      { id: "lp-2", minutesAgo: 8, from: "sami@atlas.test", subject: "Réponse automatique : absent", body: "Je suis absent, problème urgent ? Appelez le support." },
      { id: "lp-3", minutesAgo: 7, from: "support@atlas.test", subject: "Re: [TCK-0001] Printer", body: "We fixed the printer error, please help yourself." },
      { id: "lp-4", minutesAgo: 6, from: "Support <help@atlas.test>", subject: "Re: [TCK-0002] VPN", body: "Please try again, error fixed." },
    ]));
    await tx.query(`insert into public.email_outbox (org_id, to_email, subject, body, status, sent_message_id) values ($1, 'alice@atlas.test', 'Re: x', 'Hi', 'sent', 'lp-3')`, [ORG]);
    const r = await job.checkOrg(ORG, store(tx), { ...cfg, args: [cfg.args[0]!, file], from: "help@atlas.test" });
    expect(r).toMatchObject({ created: 0, needs_review: 1, ignored: 1, duplicate: 2, error: null }); // lp-3 (sent by us), lp-4 (our address)
    const rows = (await tx.query<{ message_id: string; status: string; reason: string; auth: string }>(`select message_id, status, reason, auth from public.email_messages where message_id like 'lp-%' order by 1`)).rows;
    expect(rows).toEqual([
      { message_id: "lp-1", status: "needs_review", reason: "Sender could not be verified", auth: "unknown" },
      { message_id: "lp-2", status: "ignored", reason: "Automatic reply, not processed.", auth: "pass" },
    ]);
  }), 30_000);

  it("records a mail server failure instead of crashing", () => asRole("service_role", null, async (tx) => {
    const r = await job.checkOrg(ORG, store(tx), { ...cfg, listTool: "nope" });
    expect(r?.error).toContain("Unknown tool");
    expect(await one(tx, `select last_error from public.email_intake_settings where org_id = $1`, [ORG])).toEqual({ last_error: expect.stringContaining("Unknown tool") });
  }), 30_000);
});
