import type { Transaction } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, ORG, as, asMany, asRole, bootDb, fails, one } from "./test/db";

const EMAIL_MSG = "a7000000-0000-4000-a000-000000000001"; // seeded: Alice's email that became a ticket
const OTHER = "00000000-0000-4000-a000-0000000000ff";
let job: typeof import("./jobs/outbox");
let ticket: { id: string; number: number };
let plainTicket: string;
beforeAll(async () => {
  Object.assign(process.env, { SUPABASE_URL: "http://localhost:54321", SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
  job = await import("./jobs/outbox");
  await bootDb();
  ticket = (await as(LEILA, (tx) => one<{ id: string; number: number }>(tx,
    `select t.id, t.number from public.email_messages e join public.tickets t on t.id = e.ticket_id where e.id = $1`, [EMAIL_MSG])));
  plainTicket = (await as(LEILA, (tx) => one<{ id: string }>(tx,
    `select id from public.tickets where org_id = $1 and id not in (select ticket_id from public.email_messages where ticket_id is not null) limit 1`, [ORG]))).id;
}, 120_000);

const comment = (tx: Transaction, author: string, body: string, internal = false, tk = ticket.id) =>
  tx.query(`insert into public.ticket_comments (ticket_id, author_id, body, is_internal) values ($1, $2, $3, $4)`, [tk, author, body, internal]);
type Row = { to_email: string; subject: string; body: string; kind: string; status: string; thread_id: string | null; ticket_id: string };
const outbox = (tx: Transaction) => tx.query<Row>(`select to_email, subject, body, kind, status, thread_id, ticket_id from public.email_outbox order by created_at`).then((r) => r.rows);

describe("outbox: what gets queued", () => {
  it("queues a staff member's public comment on an email ticket as a reply in the thread", () => asMany(async (tx, become) => {
    await become(KARIM);
    await comment(tx, KARIM, "We reset your Outlook profile, try again.");
    await become(LEILA);
    expect(await outbox(tx)).toEqual([{
      to_email: "alice@atlas.test", subject: `Re: [TCK-${String(ticket.number).padStart(4, "0")}] Outlook keeps asking for my password`,
      body: "We reset your Outlook profile, try again.", kind: "reply", status: "queued", thread_id: "demo-thread-1", ticket_id: ticket.id,
    }]);
  }));

  it("never queues internal notes, the requester's own comments, or comments on tickets that did not come from email", () => asMany(async (tx, become) => {
    await become(KARIM);
    await comment(tx, KARIM, "Internal: password policy issue.", true);
    await comment(tx, KARIM, "Public, but not an email ticket.", false, plainTicket);
    await become(ALICE);
    await comment(tx, ALICE, "Thanks!");
    await become(LEILA);
    expect(await outbox(tx)).toEqual([]);
  }));

  it("does not echo a reply that arrived by email", () => asRole("service_role", null, async (tx) => {
    const r = await one<{ s: string }>(tx, `select public.email_intake_record($1, $2::jsonb) s`, [ORG, JSON.stringify({
      message_id: "reply-1", thread_id: "demo-thread-1", from_email: "karim@atlas.test", subject: "Re: Outlook", body: "Done on my side.",
      received_at: new Date().toISOString(), verdict: "request", confidence: 0.9, reason: "", auth: "pass",
    })]);
    expect(r.s).toBe("commented");
    expect(await outbox(tx)).toEqual([]);
  }));
});

describe("outbox: who sees and changes it", () => {
  it("shows the org's outbox to leads only, never another org's, and nobody writes it directly", () => asMany(async (tx, become) => {
    await tx.query(`insert into public.organizations (id, name, slug) values ($1, 'Other', 'other')`, [OTHER]);
    await tx.query(`insert into public.email_outbox (org_id, to_email, subject, body) values ($1, 'x@ex.com', 's', 'b'), ($2, 'y@ex.com', 's', 'b')`, [ORG, OTHER]);
    for (const u of [LEILA, NADIA]) {
      await become(u);
      expect((await outbox(tx)).map((r) => r.to_email)).toEqual(["x@ex.com"]);
    }
    for (const u of [KARIM, ALICE]) {
      await become(u);
      expect(await outbox(tx)).toEqual([]);
    }
  }));

  it("refuses direct writes and the claim function to signed-in users", async () => {
    await as(LEILA, (tx) => fails(tx.query(`insert into public.email_outbox (org_id, to_email, subject, body) values ($1, 'a@b.c', 's', 'b')`, [ORG]), /permission denied/));
    await as(LEILA, (tx) => fails(tx.query(`update public.email_outbox set status = 'sent'`), /permission denied/));
    await as(LEILA, (tx) => fails(tx.query(`select public.email_outbox_claim(10)`), /permission denied/));
  });

  it("lets a lead send a failed email again, nothing else", () => asMany(async (tx, become) => {
    const { id } = await one<{ id: string }>(tx, `insert into public.email_outbox (org_id, to_email, subject, body, status, attempts, last_error) values ($1, 'a@b.c', 's', 'b', 'failed', 5, 'quota') returning id`, [ORG]);
    const { id: sent } = await one<{ id: string }>(tx, `insert into public.email_outbox (org_id, to_email, subject, body, status) values ($1, 'a@b.c', 's', 'b', 'sent') returning id`, [ORG]);
    for (const u of [KARIM, ALICE]) {
      await become(u);
      await tx.query("savepoint s");
      await fails(tx.query(`select public.email_outbox_retry($1)`, [id]), /Email not found/);
      await tx.query("rollback to savepoint s");
    }
    await become(LEILA);
    expect(await one(tx, `select status, attempts, last_error from public.email_outbox_retry($1)`, [id])).toEqual({ status: "queued", attempts: 0, last_error: null });
    await fails(tx.query(`select public.email_outbox_retry($1)`, [sent]), /Only a failed email/);
  }));
});

describe("outbox: sending", () => {
  const cfg = {
    command: process.execPath, args: [fileURLToPath(new URL("../scripts/email-fixture-server.mjs", import.meta.url))],
    listTool: "search_emails", listArgs: "{}", readTool: "read_email", readIdArg: "messageId", sendTool: "send_email",
    sendArgs: '{"to":["{to}"],"subject":"{subject}","body":"{body}","threadId":"{threadId}","inReplyTo":"{inReplyTo}"}',
  };
  const store = (tx: Transaction): import("./jobs/outbox").OutboxStore => ({
    claim: (n) => tx.query<import("./jobs/outbox").OutboxRow>(`select * from public.email_outbox_claim($1)`, [n]).then((r) => r.rows),
    update: async (id, p) => { await tx.query(`update public.email_outbox set status = $2, last_error = $3, sent_message_id = coalesce($4, sent_message_id), next_attempt_at = coalesce($5::timestamptz, next_attempt_at) where id = $1`, [id, p.status, p.last_error, p.sent_message_id ?? null, p.next_attempt_at ?? null]); },
  });
  const queue = (tx: Transaction, source: string | null, attempts = 0) => one<{ id: string }>(tx,
    `insert into public.email_outbox (org_id, source, to_email, subject, body, thread_id, attempts) values ($1, $2, 'alice@atlas.test', 'Re: x', 'Hello', 'th', $3) returning id`, [ORG, source, attempts]).then((r) => r.id);
  const row = (tx: Transaction, id: string) => one<{ status: string; attempts: number; sent_message_id: string | null; last_error: string | null; next_attempt_at: string }>(tx,
    `select status, attempts, sent_message_id, last_error, next_attempt_at from public.email_outbox where id = $1`, [id]);

  it("sends due rows through their server and records the sent id; servers without a send tool are skipped", () => asRole("service_role", null, async (tx) => {
    const a = await queue(tx, "gmail"), b = await queue(tx, "outlook"), c = await queue(tx, "gone");
    const r = await job.drainOutbox(store(tx), [{ ...cfg, name: "gmail" }, { ...cfg, name: "outlook", sendTool: undefined }]);
    expect(r).toEqual({ sent: 1, failed: 0, retrying: 0, skipped: 2 });
    expect(await row(tx, a)).toMatchObject({ status: "sent", attempts: 1, sent_message_id: expect.stringMatching(/^fx-sent-/), last_error: null });
    expect(await row(tx, b)).toMatchObject({ status: "skipped", last_error: expect.stringContaining("EMAIL_MCP_OUTLOOK_SEND_TOOL") });
    expect(await row(tx, c)).toMatchObject({ status: "skipped", last_error: expect.stringContaining("No mail server named gone") });
    expect(await job.drainOutbox(store(tx), [{ ...cfg, name: "gmail" }])).toEqual({ sent: 0, failed: 0, retrying: 0, skipped: 0 }); // nothing due twice
  }), 30_000);

  it("backs off after a failure and gives up after 5 attempts", () => asRole("service_role", null, async (tx) => {
    const a = await queue(tx, null), b = await queue(tx, null, 4);
    const r = await job.drainOutbox(store(tx), [{ ...cfg, sendTool: "nope" }]);
    expect(r).toEqual({ sent: 0, failed: 1, retrying: 1, skipped: 0 });
    const ra = await row(tx, a);
    expect(ra).toMatchObject({ status: "queued", attempts: 1, last_error: expect.stringContaining("Unknown tool") });
    expect(Date.parse(ra.next_attempt_at) - Date.now()).toBeGreaterThan(60_000);
    expect(await row(tx, b)).toMatchObject({ status: "failed", attempts: 5 });
  }), 30_000);

  it("waits 2, 4, 8, 16 minutes between attempts", () => {
    expect([1, 2, 3, 4].map((n) => job.backoffMs(n) / 60_000)).toEqual([2, 4, 8, 16]);
    expect(job.afterFailure(4, "x", 0)).toEqual({ status: "queued", last_error: "x", next_attempt_at: new Date(16 * 60_000).toISOString() });
    expect(job.afterFailure(5, "x")).toEqual({ status: "failed", last_error: "x" });
  });
});
