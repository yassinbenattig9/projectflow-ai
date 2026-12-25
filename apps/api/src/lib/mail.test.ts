import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(process.env, { SUPABASE_URL: "http://localhost:54321", SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "service", CRON_SECRET: "cron" });
const env = { MAIL_API_KEY: "k", MAIL_FROM: "PF <no-reply@mail.test>", MAIL_WEBHOOK_SECRET: `whsec_${Buffer.from("hook").toString("base64")}`, MAIL_INBOUND_DOMAIN: "in.test", WEB_ORIGIN: "https://app.test", API_ORIGIN: "https://api.test" };
const { mailEnv, readReplyAddress, readToken, replyAddress, signToken, verifyWebhook, MailError } = await import("./mail.js");
const { render } = await import("./mail-templates.js");
const { fromReceived } = await import("./mail-inbound.js");
const { htmlToText } = await import("./mail-html.js");
const { NOTES_FR, localizeNote } = await import("./mail-notes.js");
const { runMail } = await import("../jobs/mail.js");
const { runJobs } = await import("../jobs/runner.js");
const { admin } = await import("./ctx.js");
const { default: app } = await import("../app.js");
beforeEach(() => { Object.assign(process.env, env); vi.restoreAllMocks(); });

const TICKET = "3f2b8c1e-0000-4abc-8def-0123456789ab", USER = "10000000-0000-4000-a000-000000000002", ORG = "00000000-0000-4000-a000-000000000001";
const row = (over: Record<string, unknown> = {}) => ({ id: "r1", org_id: ORG, to_email: "c@example.com", user_id: null, template: "ticket_reply", lang: "en" as const, ticket_id: TICKET, attempts: 1,
  data: { ticket_id: TICKET, number: 7, title: "Printer", author: "Sam", body: "Hello", path: "/p/acme#key" }, ...over });

describe("signatures", () => {
  it("round-trips a reply address whatever its case, and rejects changes", () => {
    const local = replyAddress(TICKET, "C@example.com", "in.test").split("@")[0]!;
    expect(local.length).toBeLessThanOrEqual(64);
    expect(readReplyAddress(local.toUpperCase(), "c@example.com")).toEqual({ ticketId: TICKET, verified: true });
    expect(readReplyAddress(local, "else@example.com")).toEqual({ ticketId: TICKET, verified: false });
    expect(readReplyAddress(local.slice(0, -1) + (local.endsWith("a") ? "b" : "a"), "c@example.com")).toBeNull();
  });
  it("keeps a token to its purpose", () => {
    const tok = signToken("rate", "x|y");
    expect(readToken("rate", tok)).toBe("x|y"); expect(readToken("unsubscribe", tok)).toBeNull(); expect(readToken("rate", `${tok}a`)).toBeNull(); expect(readToken("rate", "")).toBeNull();
  });
  it("checks webhooks on the raw body and refuses old ones", () => {
    const now = 1_800_000_000_000, ts = String(now / 1000), sig = (b: string, t = ts) => `v1,${createHmac("sha256", Buffer.from("hook")).update(`id.${t}.${b}`).digest("base64")}`;
    const ok = (signature: string, body = "{}", timestamp = ts) => verifyWebhook(env.MAIL_WEBHOOK_SECRET, { id: "id", timestamp, signature }, body, now);
    expect(ok(`v1,AAAA ${sig("{}")}`)).toBe(true); expect(ok(sig("{}"), "{ }")).toBe(false); expect(ok("")).toBe(false);
    const old = String(now / 1000 - 600); expect(ok(sig("{}", old), "{}", old)).toBe(false);
  });
});

describe("templates", () => {
  it("escape everything, keep headers on one line and links on our site", () => {
    const evil = `<img src=x onerror=alert(1)>"\r\nBcc: z@z.z`;
    for (const template of ["invitation", "ticket_received", "ticket_reply", "ticket_resolved", "ticket_assigned", "mention", "approval_requested", "sla_at_risk", "digest", "notification", "trial_ending"]) for (const lang of ["en", "fr"] as const) {
      const m = render(row({ template, lang, data: { number: 1, title: evil, author: evil, body: evil, org: evil, inviter: evil, reason: evil, path: "//evil.test/x", ends_at: "2027-01-01", expires_at: "2027-01-01", items: [{ title: evil, body: evil, path: "https://evil.test" }] } }), evil, mailEnv());
      expect(m.html).not.toMatch(/<img|href="[^"]*evil/); expect(m.subject + m.from).not.toMatch(/[\r\n]/);
      expect(m.text.length).toBeGreaterThan(20); expect(m.html).not.toContain("undefined"); expect(m.text).not.toMatch(/undefined|Invalid Date/);
    }
  });
  it("confirm a request without its title when the address is not proven", () => {
    for (const lang of ["en", "fr"] as const) {
      const m = render(row({ template: "ticket_received", lang, data: { number: 42, path: "/p/x#k" } }), "Acme", mailEnv());
      expect(m.subject).toMatch(lang === "en" ? /^\[TCK-0042\] We received your request$/ : /^\[TCK-0042\] Nous avons bien reçu votre demande$/);
      expect(m.text).toMatch(/TCK-0042\./); expect(m.text + m.html).not.toMatch(/undefined|TCK-0042 ?:/);
    }
  });
  it("gives members one-click unsubscribe, and customers a signed reply address", () => {
    const n = render(row({ template: "ticket_assigned", user_id: USER, data: { title: "x", number: 1, type: "ticket_assigned", path: "/app" } }), "Acme", mailEnv());
    expect(n.headers["List-Unsubscribe"]).toMatch(/^<https:\/\/api\.test\/mail\/unsubscribe\?token=/); expect(n.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click"); expect(n.replyTo).toBeUndefined();
    const r = render(row({ data: { ...row().data, refs: ["<a@x>", "bad\r\nX: y"] } }), "Acme", mailEnv());
    expect(r.replyTo).toMatch(/^r-.*@in\.test$/); expect(r.headers.References).toBe("<a@x>"); expect(r.html).toContain("https://app.test/p/acme#key");
    expect(render(row({ template: "ticket_resolved" }), "Acme", mailEnv()).text).toMatch(/https:\/\/app\.test\/rate\/\S+\?score=5/);
  });
  it("know every notification line the app translates", () => {
    const src = readFileSync(join(import.meta.dirname, "../../../web/src/lib/notes.ts"), "utf8");
    const list = src.slice(src.indexOf("PATTERNS = ["), src.indexOf("];"));
    expect([...list.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!).filter((p) => !(p in NOTES_FR))).toEqual([]);
    expect(localizeNote("TCK-7 is now pending user", "fr")).toBe("TCK-0007 est maintenant en attente de votre réponse");
  });
});

describe("received mail", () => {
  const mail = (over: Record<string, unknown> = {}) => ({ from: "Cust <c@example.com>", subject: "Hi", text: null, html: "<p>Hello</p><blockquote>old</blockquote>", message_id: "<m@x>", created_at: "2026-12-24T10:00:00Z", headers: {}, authentication: { spf: "pass", dkim: "pass", dmarc: "gray" }, attachments: [], ...over });
  it("reads text, sender and DMARC only", () => {
    expect(fromReceived(mail())).toMatchObject({ from: "c@example.com", body: "Hello", auth: "unknown", autoReply: false });
    expect(fromReceived(mail({ from: `"alice@atlas.test <alice@atlas.test>" <evil@example.com>` }))!.from).toBe("evil@example.com");
    expect(fromReceived(mail({ from: "nobody" }))).toBeNull();
  });
  it("recognises robots and our own mail", () => {
    for (const headers of [{ "Auto-Submitted": "auto-replied" }, { Precedence: "bulk" }, { "List-Id": "<l>" }, { "Return-Path": "<>" }]) expect(fromReceived(mail({ headers }))!.autoReply, JSON.stringify(headers)).toBe(true);
    for (const from of ["no-reply@mail.test", "x@in.test"]) expect(fromReceived(mail({ from }))!.autoReply).toBe(true);
  });
  it("reads hostile HTML in linear time and never keeps a script", () => {
    expect(htmlToText("<script>x</script><b>ok</b><style>y</style> a < b")).toBe("ok a < b");
    const t0 = Date.now();
    for (const s of ["<", "<a ", "<!--", "<blockquote>", "&", "<script>"]) htmlToText(s.repeat(200_000));
    expect(Date.now() - t0).toBeLessThan(3000);
  });
});

describe("sender", () => {
  const store = (rows: ReturnType<typeof row>[]) => {
    const patches: Record<string, unknown>[] = [];
    return { patches, disabled: 0, claim: async () => rows.splice(0, 5), orgNames: async () => new Map([[ORG, "Acme"]]), update: async (_: string, p: Record<string, unknown>) => { patches.push(p); }, disableAll: async () => 3 };
  };
  it("sends nothing without a key", async () => {
    delete process.env.MAIL_API_KEY; const send = vi.fn();
    expect(await runMail(undefined, store([row()]), send)).toEqual({ sent: 0, failed: 0, retrying: 0, disabled: 3 }); expect(send).not.toHaveBeenCalled();
  });
  it("uses the row id as idempotency key and forgets the link once sent", async () => {
    const s = store([row()]), send = vi.fn(async () => "p1");
    expect(await runMail(undefined, s, send)).toMatchObject({ sent: 1 });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: "c@example.com", tags: { outbox_id: "r1" } }), "r1");
    expect(s.patches[0]).toMatchObject({ status: "sent", provider_id: "p1" }); expect(JSON.stringify(s.patches[0])).not.toContain("path");
  });
  it("retries, gives up after 5, and stops on an account problem without using up attempts", async () => {
    const boom = (e: Error) => async () => { throw e; };
    let s = store([row()]); await runMail(undefined, s, boom(new MailError("x", "retry"))); expect(s.patches[0]).toHaveProperty("next_attempt_at"); expect(s.patches[0]).not.toHaveProperty("status");
    s = store([row({ attempts: 5 })]); await runMail(undefined, s, boom(new MailError("x", "retry"))); expect(s.patches[0]).toMatchObject({ status: "failed" });
    s = store([row()]); await runMail(undefined, s, boom(new MailError("bad to", "permanent"))); expect(s.patches[0]).toMatchObject({ status: "failed", last_error: "bad to" });
    s = store([row()]); await expect(runMail(undefined, s, boom(new MailError("bad key", "pause", 900)))).rejects.toThrow("bad key"); expect(s.patches[0]).toMatchObject({ attempts: 0 });
  });
});

describe("runner", () => {
  it("runs what is due, records failures, and one failure stops nothing", async () => {
    const done: [string, string | null][] = [];
    const job = (name: string, run: () => Promise<unknown>) => ({ name, everyS: 1, lane: "a", run });
    const r = await runJobs(50_000, [job("bad", async () => { throw new Error("no"); }), job("busy", async () => { throw new Error("must not run"); }), job("good", async () => {})],
      { claim: async (n) => (n === "busy" ? null : n), finish: async (n, _l, e) => { done.push([n, e]); } });
    expect(r).toEqual({ bad: "failed", good: "ok" }); expect(done).toEqual([["bad", "no"], ["good", null]]);
  });
});

describe("routes", () => {
  const hook = (body: string, secret = "hook") => { const ts = String(Math.floor(Date.now() / 1000)); return app.request("/mail/webhook", { method: "POST", body, headers: { "svix-id": "i", "svix-timestamp": ts, "svix-signature": `v1,${createHmac("sha256", secret).update(`i.${ts}.${body}`).digest("base64")}` } }); };
  it("refuse an unsigned webhook and pass a signed one on", async () => {
    const rpc = vi.spyOn(admin, "rpc").mockResolvedValue({ data: true, error: null } as never);
    const body = JSON.stringify({ type: "email.bounced", data: { email_id: "e1", tags: { outbox_id: TICKET }, bounce: { type: "Permanent", message: "gone" } } });
    expect((await hook(body, "wrong")).status).toBe(401); expect(rpc).not.toHaveBeenCalled();
    expect((await hook(body)).status).toBe(200); expect(rpc).toHaveBeenCalledWith("mail_event", expect.objectContaining({ p_type: "bounced", p_id: TICKET, p_permanent: true }));
    delete process.env.MAIL_WEBHOOK_SECRET; expect((await hook(body)).status).toBe(503);
  });
  it("unsubscribe on POST only", async () => {
    const rpc = vi.spyOn(admin, "rpc").mockResolvedValue({ data: null, error: null } as never);
    const url = `/mail/unsubscribe?token=${signToken("unsubscribe", JSON.stringify([ORG, USER, "ticket_assigned"]))}`;
    expect((await app.request(url)).status).toBe(302); expect(rpc).not.toHaveBeenCalled();
    expect((await app.request(url, { method: "POST", body: "List-Unsubscribe=One-Click", headers: { "Content-Type": "application/x-www-form-urlencoded" } })).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("mail_unsubscribe", { p_org: ORG, p_user: USER, p_type: null });
    expect((await app.request("/mail/unsubscribe?token=x.y", { method: "POST" })).status).toBe(400);
  });
  it("need the secret for the jobs, a real token for a rating, a session for the status", async () => {
    expect((await app.request("/cron/jobs", { headers: { Authorization: "Bearer nope" } })).status).toBe(401);
    expect((await app.request("/mail/rating?token=x.y")).status).toBe(404);
    expect((await app.request(`/v1/mail/status?orgId=${ORG}`)).status).toBe(401);
  });
});
