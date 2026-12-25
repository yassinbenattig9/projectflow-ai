import type { Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, ORG, as, asMany, asRole, bootDb, db, fails, one } from "./test/db";

const OTHER = "00000000-0000-4000-a000-0000000000c5";
beforeAll(async () => {
  await bootDb();
  await db.query(`insert into public.organizations (id, name, slug) values ($1, 'Beta', 'beta-mail')`, [OTHER]);
  await db.query(`delete from public.mail_outbox`); // whatever the seeds queued
  await db.query(`update public.notifications set email_at = null`);
}, 120_000);

const rows = async <T = Record<string, unknown>>(tx: Transaction, sql: string, p: unknown[] = []) => (await tx.query<T>(sql, p)).rows;
/** Database owner, no signed-in user; rolled back. `claims` null = system. */
const asOwner = (fn: (tx: Transaction, who: (role: "service_role" | "owner", uid?: string) => Promise<void>) => Promise<void>) => asMany(async (tx) => {
  const who = async (role: "service_role" | "owner", uid?: string) => {
    await tx.exec("reset role");
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [uid ? JSON.stringify({ sub: uid, role: "authenticated" }) : role === "service_role" ? '{"role":"service_role"}' : ""]);
    if (role === "service_role") await tx.exec("set local role service_role");
  };
  await who("owner");
  await fn(tx, who);
});
const enqueue = (tx: Transaction, over: { org?: string; to?: string; template?: string; data?: unknown; dedupe?: string | null } = {}) =>
  one<{ id: string | null }>(tx, `select public.mail_enqueue($1, $2, $3, 'en', $4, $5) id`, [over.org ?? ORG, over.to ?? "someone@example.com", over.template ?? "notification", JSON.stringify(over.data ?? { title: "x" }), over.dedupe ?? null]).then((r) => r.id);
const ticketOf = (tx: Transaction, uid: string) => one<{ id: string; number: number }>(tx, `select id, number from public.tickets where requester_id = $1 order by number limit 1`, [uid]);

describe("outbox", () => {
  it("is written by the server only, and read by leads of the same workspace without the content", async () => {
    for (const u of [ALICE, KARIM, NADIA]) await as(u, (tx) => fails(tx.query(`select public.mail_enqueue($1, 'a@b.co', 'notification', 'en', '{}', null)`, [ORG]), /permission denied/));
    await as(NADIA, (tx) => fails(tx.query(`select data from public.mail_outbox`), /permission denied/));
    await as(NADIA, (tx) => fails(tx.query(`select * from public.mail_suppressions`), /permission denied/));
    await as(NADIA, (tx) => fails(tx.query(`select * from public.job_runs`), /permission denied/));
    await asMany(async (tx, become) => {
      await tx.exec("reset role");
      await enqueue(tx); await enqueue(tx, { org: OTHER });
      for (const [u, n] of [[LEILA, 1], [KARIM, 0], [ALICE, 0]] as const) {
        await become(u);
        expect(await rows(tx, `select id, org_id from public.mail_outbox`)).toHaveLength(n);
      }
    });
  });
  it("queues a key once, drops bad addresses, and stops a flood to one person", () => asRole("service_role", null, async (tx) => {
    expect(await enqueue(tx, { dedupe: "k" })).toBeTruthy();
    expect(await enqueue(tx, { dedupe: "k" })).toBeNull();
    for (const bad of ["", "nope", "a@b.co,c@d.co", "x y@b.co", "<a@b.co>"]) expect(await enqueue(tx, { to: bad })).toBeNull();
    for (let i = 0; i < 31; i++) await enqueue(tx, { to: "flood@example.com" });
    expect(await rows(tx, `select status, count(*)::int n from public.mail_outbox where to_email = 'flood@example.com' group by 1 order by 1`)).toEqual([{ status: "queued", n: 30 }, { status: "skipped", n: 1 }]);
  }));
  it("claims fairly between workspaces, and never the same row twice", () => asRole("service_role", null, async (tx) => {
    for (let i = 0; i < 5; i++) await enqueue(tx, { to: `a${i}@example.com` });
    await enqueue(tx, { org: OTHER });
    const first = await rows<{ org_id: string; attempts: number }>(tx, `select org_id, attempts from public.mail_claim(2)`);
    expect(first.map((r) => r.org_id).sort()).toEqual([ORG, OTHER].sort());
    expect(first[0]!.attempts).toBe(1);
    expect(await rows(tx, `select 1 from public.mail_claim(100)`)).toHaveLength(4);
    expect(await rows(tx, `select 1 from public.mail_claim(100)`)).toHaveLength(0);
  }));
  it("suppresses an address after a hard bounce, not a soft one, and keeps the worst news", () => asRole("service_role", null, async (tx) => {
    const event = (type: string, id: string, perm = false) => tx.query(`select public.mail_event($1, $2::uuid, 'p-' || ($2::uuid)::text, '<m@x>', null, $3, 'why')`, [type, id, perm]);
    const status = async (id: string) => (await one<{ status: string }>(tx, `select status from public.mail_outbox where id = $1`, [id])).status;
    const soft = (await enqueue(tx, { to: "soft@example.com" }))!, hard = (await enqueue(tx, { to: "hard@example.com", data: { title: "x", path: "/p/x#key" } }))!;
    await event("bounced", soft); await event("bounced", hard, true); await event("delivered", hard);
    expect(await status(hard)).toBe("bounced");
    expect(await one(tx, `select data ? 'path' p from public.mail_outbox where id = $1`, [hard])).toEqual({ p: false });
    expect(await rows(tx, `select email from public.mail_suppressions`)).toEqual([{ email: "hard@example.com" }]);
    const next = (await enqueue(tx, { to: "Hard@example.com" }))!;
    expect(await rows(tx, `select id from public.mail_claim(10) where to_email like 'hard%'`)).toEqual([]);
    expect(await status(next)).toBe("suppressed");
  }));
  it("keeps a spam complaint to its workspace, forgets a bounce after 30 days, and lets an admin allow an address again", () => asMany(async (tx, become) => {
    const server = async () => { await tx.exec("reset role"); await tx.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`); await tx.exec("set local role service_role"); };
    const event = (type: string, id: string) => tx.query(`select public.mail_event($1, $2::uuid, 'p-' || ($2::uuid)::text, '<m@x>', null, true, 'why')`, [type, id]);
    const leaves = async (org: string, to: string) => { const id = (await enqueue(tx, { org, to }))!; await tx.query(`select public.mail_claim(100)`); return (await one<{ status: string }>(tx, `select status from public.mail_outbox where id = $1`, [id])).status !== "suppressed"; };
    await server();
    await event("complained", (await enqueue(tx, { to: "angry@example.com" }))!);
    expect([await leaves(ORG, "angry@example.com"), await leaves(OTHER, "angry@example.com")]).toEqual([false, true]);
    await event("bounced", (await enqueue(tx, { to: "gone@example.com" }))!);
    expect([await leaves(ORG, "gone@example.com"), await leaves(OTHER, "gone@example.com")]).toEqual([false, false]);
    const blocked = () => rows<{ email: string }>(tx, `select email from public.mail_blocked($1)`, [ORG]).then((r) => r.map((x) => x.email).sort());
    await become(KARIM); expect(await blocked()).toEqual([]);
    await become(LEILA); expect(await blocked()).toEqual(["angry@example.com", "gone@example.com"]);
    await tx.exec("savepoint a"); await fails(tx.query(`select public.mail_release($1, 'gone@example.com')`, [ORG]), /only an admin/); await tx.exec("rollback to a");
    await become(NADIA); await tx.exec("savepoint a");
    await fails(tx.query(`select public.mail_release($1, 'gone@example.com')`, [OTHER]), /only an admin/); await tx.exec("rollback to a");
    await tx.query(`select public.mail_release($1, 'angry@example.com')`, [ORG]);
    expect(await rows(tx, `select actor_id from public.audit_log where entity = 'mail_suppressions'`)).toEqual([{ actor_id: NADIA }]);
    await server(); expect(await leaves(ORG, "angry@example.com")).toBe(true);
    await tx.exec("reset role"); await tx.query(`update public.mail_suppressions set created_at = now() - interval '31 days'`);
    await server(); expect(await leaves(ORG, "gone@example.com")).toBe(true);
  }));
  it("lets leads send a failed email again, not agents, not another workspace's, not a sent one", () => asMany(async (tx, become) => {
    await tx.exec("reset role");
    const mine = await enqueue(tx), theirs = await enqueue(tx, { org: OTHER }), gone = await enqueue(tx);
    await tx.query(`update public.mail_outbox set status = 'failed', sent_at = case when id = $1 then now() end`, [gone]);
    await become(KARIM); await tx.exec("savepoint a"); await fails(tx.query(`select public.mail_retry($1)`, [mine]), /Email not found/); await tx.exec("rollback to a");
    await become(LEILA); await tx.exec("savepoint a"); await fails(tx.query(`select public.mail_retry($1)`, [theirs]), /Email not found/); await tx.exec("rollback to a");
    await fails(tx.query(`select public.mail_retry($1)`, [gone]), /was not sent/); await tx.exec("rollback to a");
    await tx.query(`select public.mail_retry($1)`, [mine]);
    expect(await rows(tx, `select 1 from public.mail_outbox where status = 'queued'`)).toHaveLength(1);
  }));
});

describe("invitations", () => {
  const invite = (tx: Transaction) => one<{ id: string }>(tx, `insert into public.invitations (org_id, email, role) values ($1, 'new@example.com', 'agent') returning id`, [ORG]);
  it("go out by email, follow their status, and can be resent with limits", () => asMany(async (tx, become) => {
    await become(LEILA);
    const { id } = await invite(tx);
    expect(await one(tx, `select email_status, email_count from public.invitations where id = $1`, [id])).toEqual({ email_status: "queued", email_count: 1 });
    await tx.exec("savepoint a"); await fails(tx.query(`select public.invitation_resend($1)`, [id]), /less than 5 minutes/); await tx.exec("rollback to a");
    await tx.exec("reset role"); await tx.query(`select set_config('pf.system','on',true)`);
    await tx.query(`update public.invitations set emailed_at = now() - interval '1 hour' where id = $1`, [id]); await tx.query(`select set_config('pf.system','',true)`);
    await become(KARIM); await tx.exec("savepoint b"); await fails(tx.query(`select public.invitation_resend($1)`, [id]), /Invitation not found/); await tx.exec("rollback to b");
    await become(LEILA);
    await tx.query(`select public.invitation_resend($1)`, [id]);
    expect(await one(tx, `select email_count, revoked_at from public.invitations where id = $1`, [id])).toEqual({ email_count: 2, revoked_at: null });
  }));
});

describe("notifications by email", () => {
  const collect = (tx: Transaction) => one<{ n: number }>(tx, `select public.notification_mail_collect(100) n`).then((r) => r.n);
  const note = (tx: Transaction, type: string, title = "New ticket TCK-1", entity: string | null = null) =>
    tx.query(`select public.notify($1, $2, $3, $4, 'body', 'ticket', $5)`, [ORG, KARIM, type, title, entity]);
  const due = (tx: Transaction) => tx.query(`update public.notifications set email_at = now() where email_at is not null`);
  const mails = (tx: Transaction) => rows<{ template: string; user_id: string; data: { count?: number } }>(tx, `select template, user_id, data from public.mail_outbox order by created_at`);

  it("emails only the calm defaults, after a pause, and nothing that was read", () => asOwner(async (tx) => {
    const t = await ticketOf(tx, ALICE);
    await note(tx, "ticket_status", "TCK-1 is now closed", t.id); await note(tx, "ticket_assigned", "New ticket TCK-1", t.id);
    expect(await collect(tx)).toBe(0); // the 2 minutes are not over
    await due(tx);
    expect(await collect(tx)).toBe(1); expect(await collect(tx)).toBe(0);
    expect(await mails(tx)).toMatchObject([{ template: "ticket_assigned", user_id: KARIM }]);
    await note(tx, "ticket_assigned", "New ticket TCK-2", t.id); await due(tx);
    await tx.query(`update public.notifications set read_at = now()`);
    expect(await collect(tx)).toBe(0);
  }));
  it("groups a bulk change in one message", () => asOwner(async (tx) => {
    for (let i = 0; i < 40; i++) await note(tx, "ticket_assigned", `New ticket TCK-${i}`);
    await due(tx);
    expect(await collect(tx)).toBe(1);
    const [m] = await mails(tx);
    expect(m).toMatchObject({ template: "digest", data: { count: 40 } });
  }));
  it("respects off, unsubscribe, the daily summary and quiet hours", () => asOwner(async (tx) => {
    const set = (sql: string) => tx.query(`insert into public.notification_settings (org_id, user_id) values ($1, $2) on conflict do nothing`, [ORG, KARIM]).then(() => tx.query(`update public.notification_settings set ${sql} where user_id = $1`, [KARIM]));
    await tx.query(`select public.mail_unsubscribe($1, $2, 'ticket_assigned')`, [ORG, KARIM]);
    await note(tx, "ticket_assigned"); await due(tx); expect(await collect(tx)).toBe(0);
    await tx.query(`select public.mail_unsubscribe($1, $2, null)`, [ORG, KARIM]);
    await note(tx, "task_assigned"); await due(tx); expect(await collect(tx)).toBe(0);
    await set(`email_paused = false, timezone = 'UTC', quiet_from = (now() at time zone 'UTC' - interval '1 hour')::time, quiet_to = (now() at time zone 'UTC' + interval '1 hour')::time`);
    await note(tx, "task_assigned"); await due(tx); expect(await collect(tx)).toBe(0);
    expect(await rows(tx, `select 1 from public.notifications where email_at > now() + interval '50 minutes'`)).toHaveLength(1); // waits, not lost
    await set(`quiet_from = null, quiet_to = null, delivery = 'daily', digest_hour = extract(hour from now() at time zone 'UTC')`);
    await due(tx); expect(await collect(tx)).toBe(0); // written after today's summary
    await due(tx); await tx.query(`update public.notifications set created_at = now() - interval '1 day' where email_at is not null`);
    expect(await collect(tx)).toBe(1);
    expect((await mails(tx))[0]).toMatchObject({ template: "digest", data: { daily: true } });
  }));
  it("waits while the person has the item open", () => asOwner(async (tx, who) => {
    const t = await ticketOf(tx, ALICE);
    await who("owner", KARIM); await tx.query(`select public.notifications_seen($1, 'ticket', $2)`, [ORG, t.id]); await who("owner");
    await note(tx, "ticket_assigned", "New ticket TCK-1", t.id); await due(tx);
    expect(await collect(tx)).toBe(0);
    await tx.query(`update public.item_views set seen_at = now() - interval '10 minutes'`); await due(tx);
    expect(await collect(tx)).toBe(1);
  }));
  it("never emails for an automation unless its rule says so and the person agrees", () => asOwner(async (tx) => {
    const pending = async () => (await rows(tx, `select 1 from public.notifications where email_at is not null`)).length;
    await tx.query(`select set_config('pf.automation', 'My rule', true)`);
    await note(tx, "ticket_assigned"); expect(await pending()).toBe(0);
    await tx.query(`select set_config('pf.automation_email', 'on', true)`);
    await note(tx, "automation"); expect(await pending()).toBe(1);
    await tx.query(`select public.mail_unsubscribe($1, $2, 'automation')`, [ORG, KARIM]);
    await note(tx, "automation"); expect(await pending()).toBe(1);
  }));
  it("keeps settings private and in-app writes to read_at", async () => {
    await asMany(async (tx, become) => {
      await become(KARIM); await tx.query(`insert into public.notification_settings (org_id, user_id) values ($1, $2)`, [ORG, KARIM]);
      await become(NADIA); expect(await rows(tx, `select 1 from public.notification_settings`)).toHaveLength(0);
    });
    await as(KARIM, (tx) => fails(tx.query(`insert into public.notification_settings (org_id, user_id) values ($1, $2)`, [ORG, ALICE]), /row-level security/));
    await as(KARIM, (tx) => fails(tx.query(`insert into public.notification_settings (org_id, user_id) values ($1, $2)`, [OTHER, KARIM]), /row-level security/));
    await as(KARIM, (tx) => fails(tx.query(`insert into public.notification_settings (org_id, user_id, timezone) values ($1, $2, 'Mars/One')`, [ORG, KARIM]), /unknown time zone/));
    await as(KARIM, (tx) => fails(tx.query(`update public.notifications set title = 'x'`), /permission denied/));
  });
});

describe("job log", () => {
  it("gives a job to one runner, when it is due", () => asRole("service_role", null, async (tx) => {
    const claim = (every: number) => one<{ l: string | null }>(tx, `select public.job_claim('mail', $1, 60) l`, [every]).then((r) => r.l);
    const lease = await claim(0);
    expect(lease).toBeTruthy(); expect(await claim(0)).toBeNull();
    await tx.query(`select public.job_finish('mail', $1, 'boom')`, [lease]);
    expect(await one(tx, `select failures, last_error, last_success_at, lease from public.job_runs`)).toEqual({ failures: 1, last_error: "boom", last_success_at: null, lease: null });
    expect(await claim(3600)).toBeNull(); expect(await claim(0)).toBeTruthy();
  }));
});

describe("mail to a workspace address", () => {
  const msg = (over: Record<string, unknown> = {}) => JSON.stringify({ message_id: `<${Math.random()}@x>`, rfc_message_id: "<orig@x>", from_email: "customer@example.com", from_name: "Cust", subject: "Printer", body: "It is broken",
    verdict: "request", confidence: 0.5, reason: "", title: "Printer broken", priority: "normal", auth: "unknown", source: "inbound", ...over });
  const record = (tx: Transaction, over: Record<string, unknown> = {}) => one<{ s: string }>(tx, `select public.email_intake_record($1, $2::jsonb) s`, [ORG, msg(over)]).then((r) => r.s);

  it("finds the workspace, once per message, and stops loops", () => asOwner(async (tx, who) => {
    const { local_part } = await one<{ local_part: string }>(tx, `select local_part from public.mail_inboxes where org_id = $1`, [ORG]);
    await who("service_role");
    const accept = (id: string, local: string) => one<{ id: string | null }>(tx, `select public.mail_inbound_accept($1, 'c@example.com', $2, null, false) id`, [id, local]).then((r) => r.id);
    expect(await accept("a", local_part.toUpperCase())).toBeTruthy();
    expect(await accept("a", local_part)).toBeNull(); expect(await accept("b", "unknown-inbox")).toBeNull();
    for (let i = 0; i < 20; i++) await accept(`f${i}`, local_part);
    expect(await accept("last", local_part)).toBeNull();
    expect(await rows(tx, `select 1 from public.mail_inbound where status = 'held' and last_error = 'More than 20 emails from this sender in one hour'`)).toHaveLength(2);
  }));
  it("keeps what is over the caps, lets known people through, and tells leads once", () => asOwner(async (tx, who) => {
    const { local_part } = await one<{ local_part: string }>(tx, `select local_part from public.mail_inboxes where org_id = $1`, [ORG]);
    await tx.query(`insert into public.contacts (org_id, email, verified_at) values ($1, 'known@example.com', now()), ($1, 'unproven@example.com', null)`, [ORG]);
    await tx.query(`insert into public.mail_inbound (org_id, provider_id, from_email) select $1, 'flood' || n, 's' || n || '@x.test' from generate_series(1, 500) n`, [ORG]);
    const before = (await rows(tx, `select 1 from public.notifications where title = 'Unusually many emails received'`)).length;
    await who("service_role");
    const accept = (id: string, from: string) => one<{ id: string | null }>(tx, `select public.mail_inbound_accept($1, $2, $3, null, false) id`, [id, from, local_part]).then((r) => r.id);
    for (const from of ["known@example.com", "alice@atlas.test"]) expect(await accept(from, from), from).toBeTruthy();
    for (const from of ["unproven@example.com", "new@example.com"]) expect(await accept(from, from), from).toBeNull();
    await who("owner");
    expect(await rows(tx, `select from_email, status, last_error, next_attempt_at > now() + interval '50 minutes' later from public.mail_inbound where from_email in ('unproven@example.com', 'new@example.com') order by 1`))
      .toEqual(["new@example.com", "unproven@example.com"].map((from_email) => ({ from_email, status: "queued", last_error: "More than 500 emails to this workspace in one hour", later: true })));
    const leads = (await one<{ n: number }>(tx, `select count(*)::int n from public.memberships where org_id = $1 and role in ('manager', 'admin')`, [ORG])).n;
    expect(await rows(tx, `select 1 from public.notifications where title = 'Unusually many emails received'`)).toHaveLength(before + leads);
  }));
  it("lets a lead take held mail in, and nobody else", () => asMany(async (tx, become) => {
    await tx.exec("reset role");
    const { id } = await one<{ id: string }>(tx, `insert into public.mail_inbound (org_id, provider_id, from_email, status, last_error) values ($1, 'h1', 'c@example.com', 'held', 'x'), ($1, 'h2', 'c@example.com', 'held', 'x') returning id`, [ORG]);
    const theirs = await one<{ id: string }>(tx, `insert into public.mail_inbound (org_id, provider_id, from_email, status) values ($1, 'h1', 'c@example.com', 'held') returning id`, [OTHER]);
    for (const [u, x] of [[KARIM, id], [LEILA, theirs.id]] as const) { await become(u); await tx.exec("savepoint a"); await fails(tx.query(`select public.mail_inbound_release($1)`, [x]), /Email not found/); await tx.exec("rollback to a"); }
    await become(LEILA);
    expect(await one(tx, `select public.mail_inbound_release($1) n`, [id])).toEqual({ n: 2 });
    await tx.exec("reset role");
    expect(await rows(tx, `select status from public.mail_inbound where from_email = 'c@example.com' order by 1`)).toEqual([{ status: "held" }, { status: "queued" }, { status: "queued" }]);
  }));
  it("files a stranger as a contact and their answer on the ticket, even a reopened one", () => asRole("service_role", null, async (tx) => {
    const id = "<first@x>";
    expect(await record(tx, { message_id: id, rfc_message_id: id })).toBe("created");
    expect(await record(tx, { message_id: id })).toBe("duplicate");
    const t = await one<{ id: string; email: string }>(tx, `select t.id, c.email from public.tickets t join public.contacts c on c.id = t.contact_id where c.email = 'customer@example.com'`);
    expect(await one(tx, `select template, to_email, data->'refs' refs from public.mail_outbox where ticket_id = $1`, [t.id])).toMatchObject({ template: "ticket_received", to_email: "customer@example.com" });
    expect(await one(tx, `select public.mail_thread_ticket($1, array['<first@x>']) id`, [ORG])).toEqual({ id: t.id });
    expect(await one(tx, `select public.mail_thread_ticket($1, array['<first@x>']) id`, [OTHER])).toEqual({ id: null });
    // a guessed ticket without the signed address, or somebody else with it: a person decides
    expect(await record(tx, { ticket_id: t.id, reply_verified: false })).toBe("needs_review");
    expect(await record(tx, { ticket_id: t.id, reply_verified: false, from_email: "thief@example.com", auth: "pass" })).toBe("needs_review");
    expect(await record(tx, { ticket_id: t.id, reply_verified: true, auth: "fail" })).toBe("needs_review");
    expect(await rows(tx, `select 1 from public.ticket_comments where ticket_id = $1`, [t.id])).toHaveLength(0);
    expect(await record(tx, { ticket_id: t.id, reply_verified: true, body: "More" })).toBe("commented");
    expect(await rows(tx, `select body from public.ticket_comments where ticket_id = $1`, [t.id])).toEqual([{ body: "More" }]);
    expect(await record(tx, { ticket_id: t.id, reply_verified: true, auto_reply: true })).toBe("ignored");
  }));
  it("does not let a forged address speak for a member, drops nothing silently, ignores blocked contacts", () => asRole("service_role", null, async (tx) => {
    expect(await record(tx, { from_email: "alice@atlas.test" })).toBe("needs_review");
    expect(await record(tx, { from_email: "alice@atlas.test", auth: "pass" })).toBe("created");
    expect(await record(tx, { verdict: "not_request", confidence: 0.9 })).toBe("needs_review");
    expect(await record(tx, { from_email: "bad@example.com" })).toBe("created");
    await tx.query(`update public.contacts set is_blocked = true where email = 'bad@example.com'`);
    expect(await record(tx, { from_email: "bad@example.com" })).toBe("ignored");
  }));
  it("shows the queue and the switch to leads only, never another workspace's", () => asMany(async (tx, become) => {
    await tx.exec("reset role");
    await tx.query(`insert into public.mail_inbound (org_id, provider_id, from_email) values ($1, 'x', 'x@y.co'), ($2, 'y', 'x@y.co')`, [ORG, OTHER]);
    await become(LEILA);
    expect(await rows(tx, `select org_id from public.mail_inbound`)).toEqual([{ org_id: ORG }]);
    expect(await rows(tx, `update public.mail_inboxes set enabled = false returning org_id`)).toEqual([{ org_id: ORG }]);
    await become(KARIM); expect(await rows(tx, `select id from public.mail_inbound`)).toHaveLength(0); expect(await rows(tx, `update public.mail_inboxes set enabled = true returning 1`)).toHaveLength(0);
    await become(ALICE); expect(await rows(tx, `select org_id from public.mail_inboxes`)).toHaveLength(0);
  }));
});

describe("rating from an email", () => {
  it("closes a resolved request for the person it was sent to, and nobody else", () => asOwner(async (tx, who) => {
    const { id } = await one<{ id: string }>(tx, `select id from public.tickets where requester_id = $1 and status not in ('cancelled') order by number limit 1`, [ALICE]);
    await tx.exec("alter table public.tickets disable trigger user");
    await tx.query(`update public.tickets set status = 'resolved', rating = null, closed_at = null where id = $1`, [id]);
    await tx.exec("alter table public.tickets enable trigger user");
    await who("service_role");
    await tx.exec("savepoint a"); await fails(tx.query(`select public.mail_rate($1, 'other@example.com', 5, '')`, [id]), /could not find/); await tx.exec("rollback to a");
    await fails(tx.query(`select public.mail_rate($1, 'alice@atlas.test', 6, '')`, [id]), /between 1 and 5/); await tx.exec("rollback to a");
    await tx.query(`select public.mail_rate($1, 'alice@atlas.test', 4, ' ok ')`, [id]);
    expect(await one(tx, `select status, rating, rating_comment from public.tickets where id = $1`, [id])).toEqual({ status: "closed", rating: 4, rating_comment: "ok" });
  }));
});
