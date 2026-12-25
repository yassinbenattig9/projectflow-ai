import { timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { runInbound } from "../jobs/mail.js";
import { type App, admin, body, isLead, isStaff, role } from "../lib/ctx.js";
import { bareAddress, canReceive, canSend, link, mailEnv, readReplyAddress, readToken, verifyWebhook } from "../lib/mail.js";

/** The provider's events. Only what we use is described; the rest is ignored. */
const Event = z.object({
  type: z.string().max(60),
  data: z.object({
    email_id: z.string().min(1).max(200),
    from: z.string().max(1000).optional(),
    to: z.array(z.string().max(1000)).max(200).nullish(), cc: z.array(z.string().max(1000)).max(200).nullish(), received_for: z.array(z.string().max(1000)).max(200).nullish(),
    message_id: z.string().max(500).nullish(),
    bounce: z.object({ type: z.string().optional(), subType: z.string().optional(), message: z.string().optional() }).nullish(),
    failed: z.object({ reason: z.string().optional() }).nullish(),
    suppressed: z.object({ message: z.string().optional() }).nullish(),
    tags: z.unknown().optional(),
  }),
});
type Event = z.infer<typeof Event>;
const SETTLED: Record<string, string> = { "email.sent": "sent", "email.delivered": "delivered", "email.bounced": "bounced", "email.complained": "complained", "email.failed": "failed", "email.suppressed": "suppressed" };
const uuid = z.string().uuid();

/** Hands the message to the workspace it was written to (or to the ticket of a signed reply address), then reads it right away. */
async function receive(d: Event["data"]): Promise<void> {
  const domain = mailEnv().inboundDomain!, from = bareAddress(d.from ?? "");
  const locals = [...new Set([...(d.to ?? []), ...(d.cc ?? []), ...(d.received_for ?? [])].map(bareAddress))].filter((a) => a.endsWith(`@${domain}`)).map((a) => a.slice(0, -domain.length - 1));
  // reply addresses first: a message that also copies the workspace address must land on the ticket
  const targets = locals.slice(0, 20).map((local) => ({ local, reply: readReplyAddress(local, from) })).sort((a, b) => Number(!!b.reply) - Number(!!a.reply));
  for (const t of targets) {
    const { data: id, error } = await admin.rpc("mail_inbound_accept", { p_provider_id: d.email_id, p_from: from, p_local: t.local, p_ticket: t.reply?.ticketId ?? null, p_verified: t.reply?.verified ?? false });
    if (error) throw new Error(error.message); // 500: the provider delivers the event again
    // saved: from here the job runner finishes the work if we don't. Answer within 8 s, before the provider counts it as a failure.
    if (id) await Promise.race([runInbound(undefined, id as string).catch((e) => console.error("inbound mail:", e instanceof Error ? e.message : e)), new Promise((r) => setTimeout(r, 8000).unref())]);
  }
}

export default (app: App) => {
  // ─── webhook: signed by the provider, no session. The signature covers the raw bytes, so nothing is parsed before it is checked.
  app.post("/mail/webhook", async (c) => {
    const { webhookSecret } = mailEnv();
    if (!webhookSecret) throw new HTTPException(503, { message: "Email is not set up on this server" });
    const raw = await c.req.text();
    if (!verifyWebhook(webhookSecret, { id: c.req.header("svix-id"), timestamp: c.req.header("svix-timestamp"), signature: c.req.header("svix-signature") }, raw))
      throw new HTTPException(401, { message: "Unauthorized" });
    let json: unknown = null;
    try { json = JSON.parse(raw); } catch { /* not ours to fix */ }
    const e = Event.safeParse(json);
    if (!e.success) return c.json({ ok: true, ignored: true }); // signed, but an event we don't know: a retry would not help
    const { type, data: d } = e.data;
    if (type === "email.received") {
      if (canReceive()) await receive(d);
    } else if (SETTLED[type]) {
      const tag = uuid.safeParse((d.tags as { outbox_id?: unknown } | null | undefined)?.outbox_id);
      const { error } = await admin.rpc("mail_event", {
        p_type: SETTLED[type], p_id: tag.success ? tag.data : null, p_provider_id: d.email_id, p_message_id: d.message_id ?? null, p_address: null,
        p_permanent: d.bounce?.type === "Permanent", p_detail: d.bounce?.message ?? d.failed?.reason ?? d.suppressed?.message ?? null,
      });
      if (error) throw new Error(error.message);
    }
    return c.json({ ok: true });
  });

  // ─── unsubscribe. Mail apps POST here when someone presses their "Unsubscribe" button (RFC 8058); our page posts JSON.
  // A GET only shows the page: link scanners open every link in a mail.
  app.get("/mail/unsubscribe", (c) => c.redirect(link(mailEnv().webOrigin, `/unsubscribe/${encodeURIComponent(c.req.query("token") ?? "")}`)));
  app.post("/mail/unsubscribe", async (c) => {
    const b = c.req.header("content-type")?.includes("json") ? await body(c, z.object({ token: z.string().max(1000), all: z.boolean() })) : { token: c.req.query("token") ?? "", all: true };
    const payload = readToken("unsubscribe", b.token);
    if (!payload) throw new HTTPException(400, { message: "This unsubscribe link is not valid. Choose your emails in your profile instead." });
    const [org, user, type] = z.tuple([uuid, uuid, z.string().nullable()]).parse(JSON.parse(payload));
    const { error } = await admin.rpc("mail_unsubscribe", { p_org: org, p_user: user, p_type: b.all ? null : type });
    if (error) throw new Error(error.message);
    return c.json({ ok: true, all: b.all || !type }); // a summary has no single type: leaving it means leaving all
  });

  // ─── rating from the "resolved" email: the link opens a page, the page's button posts
  const rated = (token: string) => {
    const [ticket, email] = (readToken("rate", token) ?? "").split("|");
    if (!ticket || !email) throw new HTTPException(404, { message: "This link is not valid" });
    return { p_ticket: ticket, p_email: email };
  };
  // messages raised for people by mail_rate* are passed on; anything else is ours to read in the logs
  const refuse = (e: { code?: string; message: string }) => { if (e.code === "P0001") throw new HTTPException(409, { message: e.message }); throw new Error(e.message); };
  app.get("/mail/rating", async (c) => {
    const { data, error } = await admin.rpc("mail_rate_view", rated(c.req.query("token") ?? ""));
    if (error) refuse(error);
    c.header("Cache-Control", "no-store");
    return c.json(data);
  });
  app.post("/mail/rating", async (c) => {
    const b = await body(c, z.object({ token: z.string().max(1000), score: z.number().int().min(1).max(5), comment: z.string().max(1000).default("") }));
    const { error } = await admin.rpc("mail_rate", { ...rated(b.token), p_rating: b.score, p_comment: b.comment });
    if (error) refuse(error);
    return c.json({ ok: true });
  });

  // ─── what the settings page shows. Everyone: is email on. Staff: the address. Leads: the background jobs, without raw errors
  // (they are shared by every workspace and could name another one).
  app.get("/v1/mail/status", async (c) => {
    const orgId = uuid.safeParse(c.req.query("orgId"));
    if (!orgId.success) throw new HTTPException(400, { message: "orgId is required" });
    const r = await role(c.get("db"), orgId.data, c.get("userId"));
    if (!r) throw new HTTPException(403, { message: "Not a member of this organization" });
    const env = mailEnv(), out: Record<string, unknown> = { sending: canSend(env), receiving: canReceive(env) };
    if (isStaff(r) && canReceive(env)) {
      const { data } = await admin.from("mail_inboxes").select("local_part, enabled").eq("org_id", orgId.data).maybeSingle();
      if (data) Object.assign(out, { address: `${data.local_part}@${env.inboundDomain}`, enabled: data.enabled });
    }
    if (isLead(r)) {
      const { data, error } = await admin.from("job_runs").select("job, started_at, finished_at, last_success_at, duration_ms, last_error, failures").order("job");
      if (error) throw new Error(error.message);
      out.jobs = (data ?? []).map(({ last_error, ...j }) => ({ ...j, ok: !last_error }));
    }
    return c.json(out);
  });
};

/** `Authorization: Bearer <secret>`, compared in constant time. False when no secret is set. */
export function bearerIs(c: Context, secret: string | undefined): boolean {
  const got = Buffer.from(c.req.header("Authorization") ?? ""), want = Buffer.from(`Bearer ${secret}`);
  return !!secret && got.length === want.length && timingSafeEqual(got, want);
}
