import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Transactional mail through one HTTP provider (Resend): settings, sending, reading received mail, webhook signatures,
 * and the signed tokens put in addresses and links. Everything is read from env at call time: no key = email is off, nothing breaks.
 * API facts from https://resend.com/docs (checked 2026-12-24): POST /emails with Idempotency-Key (24 h), GET /emails/receiving/:id,
 * Svix-signed webhooks (https://docs.svix.com/receiving/verifying-payloads/how-manual).
 */
export function mailEnv(e: NodeJS.ProcessEnv = process.env) {
  const v = (k: string) => e[k]?.trim() || undefined;
  return {
    apiKey: v("MAIL_API_KEY"),
    /** "ProjectFlow <notifications@mail.example.com>": the address must be on a domain verified at the provider. */
    from: v("MAIL_FROM"),
    webhookSecret: v("MAIL_WEBHOOK_SECRET"),
    inboundDomain: v("MAIL_INBOUND_DOMAIN")?.toLowerCase(),
    webOrigin: (v("WEB_ORIGIN") ?? "http://localhost:5173").split(",")[0]!.trim().replace(/\/$/, ""),
    /** Public URL of this API, for one-click unsubscribe (mail apps POST to it). */
    apiOrigin: (v("API_ORIGIN") ?? (v("VERCEL_PROJECT_PRODUCTION_URL") && `https://${v("VERCEL_PROJECT_PRODUCTION_URL")}`))?.replace(/\/$/, ""),
  };
}
export type MailEnv = ReturnType<typeof mailEnv>;
export const canSend = (m: MailEnv = mailEnv()) => !!(m.apiKey && m.from);
export const canReceive = (m: MailEnv = mailEnv()) => !!(m.apiKey && m.webhookSecret && m.inboundDomain);
/** The bare address of "Name <a@b>". */
export const bareAddress = (from: string) => (/<([^<>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();

/** Links are paths on our own site; anything else falls back to the home page. */
export function link(origin: string, path: unknown): string {
  try {
    const u = new URL(typeof path === "string" && /^\/(?![/\\])/.test(path) ? path : "/", origin);
    return u.origin === new URL(origin).origin ? u.href : origin;
  } catch { return origin; }
}

// ─────────────────────────────────────────── signed tokens
// One key derived from a server-only secret. MAIL_SIGNING_SECRET lets the service key be rotated without breaking links already sent.
function mac(purpose: string, payload: string, bytes: number): Buffer {
  const secret = process.env.MAIL_SIGNING_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("MAIL_SIGNING_SECRET or SUPABASE_SERVICE_ROLE_KEY is required to sign mail links");
  return createHmac("sha256", createHmac("sha256", secret).update("projectflow mail v1").digest()).update(`${purpose}\n${payload}`).digest().subarray(0, bytes);
}
export const safeEqual = (a: string | Buffer, b: string | Buffer) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** A link token: readable payload + signature. `purpose` keeps a token for one use from working for another. */
export const signToken = (purpose: string, payload: string) => `${Buffer.from(payload).toString("base64url")}.${mac(purpose, payload, 16).toString("base64url")}`;
export function readToken(purpose: string, token: string): string | null {
  const [p, sig, extra] = token.split(".");
  if (!p || !sig || extra !== undefined || token.length > 1000) return null;
  const payload = Buffer.from(p, "base64url").toString();
  return safeEqual(Buffer.from(sig, "base64url"), mac(purpose, payload, 16)) ? payload : null;
}

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const b32 = (buf: Buffer) => { let bits = 0, n = 0, out = ""; for (const b of buf) { n = (n << 8) | b; bits += 8; while (bits >= 5) { out += B32[(n >> (bits - 5)) & 31]; bits -= 5; } n &= (1 << bits) - 1; } return bits ? out + B32[(n << (5 - bits)) & 31] : out; };
const unb32 = (s: string) => { let bits = 0, n = 0; const out: number[] = []; for (const c of s) { n = (n << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((n >> (bits - 8)) & 255); bits -= 8; } n &= (1 << bits) - 1; } return Buffer.from(out); };
const personTag = (email: string) => b32(mac("reply-person", email.trim().toLowerCase(), 5));

/**
 * The reply address of an email about a ticket: r-<ticket><person><signature>@inbound. Lower-case base32 because mail servers may
 * change the case of an address. The signature proves the ticket; the person part tells whether the answer comes from whom we wrote to.
 */
export function replyAddress(ticketId: string, to: string, domain: string): string {
  const body = b32(Buffer.from(ticketId.replace(/-/g, ""), "hex")) + personTag(to); // 26 + 8 characters
  return `r-${body}${b32(mac("reply", body, 10))}@${domain}`; // + 16: 52 in all, under the 64 allowed
}
/** null: not one of our reply addresses, or a forged one. `verified`: `from` is the person this address was made for. */
export function readReplyAddress(local: string, from: string): { ticketId: string; verified: boolean } | null {
  const m = /^r-([a-z2-7]{26})([a-z2-7]{8})([a-z2-7]{16})$/.exec(local.toLowerCase());
  if (!m || !safeEqual(m[3]!, b32(mac("reply", m[1]! + m[2]!, 10)))) return null;
  const hex = unb32(m[1]!).toString("hex").slice(0, 32);
  return { ticketId: hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5"), verified: safeEqual(m[2]!, personTag(from)) };
}

// ─────────────────────────────────────────── webhook signature (Svix): HMAC of the RAW body, so check before parsing
export function verifyWebhook(secret: string, headers: { id?: string; timestamp?: string; signature?: string }, rawBody: string, now = Date.now()): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300) return false; // 5 minutes: stops replays
  const expected = createHmac("sha256", Buffer.from(secret.replace(/^whsec_/, ""), "base64")).update(`${id}.${timestamp}.${rawBody}`).digest("base64");
  return signature.split(" ").slice(0, 10).some((s) => s.startsWith("v1,") && safeEqual(s.slice(3), expected));
}

// ─────────────────────────────────────────── the provider
export interface OutMail { from: string; to: string; subject: string; html: string; text: string; replyTo?: string; headers?: Record<string, string>; tags?: Record<string, string> }
/** Why a call failed, as the queue needs to know it: try this one later, stop everything for a while, or give up. */
export class MailError extends Error {
  constructor(message: string, readonly kind: "retry" | "pause" | "permanent", readonly waitS = 0) { super(message); }
}
const API = "https://api.resend.com";

async function call(path: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<Response> {
  const { apiKey } = mailEnv();
  if (!apiKey) throw new MailError("No mail provider is configured", "pause", 3600);
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, { ...init, headers: { ...init.headers, Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000) });
  } catch (e) { throw new MailError(`The mail provider did not answer (${e instanceof Error ? e.name : "network"})`, "retry"); }
  if (res.ok) return res;
  const err = (await res.json().catch(() => ({}))) as { name?: string; message?: string };
  const text = `${err.message ?? "Mail provider error"} (${res.status}${err.name ? ` ${err.name}` : ""})`.slice(0, 300);
  if (res.status === 429) throw new MailError(text, "pause", /quota/.test(err.name ?? "") ? 3600 : Math.min(Number(res.headers.get("retry-after")) || 2, 60));
  // a wrong key or an unverified domain fails every message the same way: wait for the owner to fix it instead of burning the queue
  if (res.status === 401 || (res.status === 403 && err.name !== "email_above_quota")) throw new MailError(text, "pause", 900);
  if (res.status === 409 && err.name === "invalid_idempotent_request") throw new MailError("already sent", "permanent"); // caller treats it as sent
  if (res.status >= 500 || res.status === 409 || res.status === 404) throw new MailError(text, "retry");
  throw new MailError(text, "permanent");
}

/** Sends one email; `key` makes a second attempt within 24 h return the first one's result. Null id: an earlier attempt had gone through. */
export async function sendMail(m: OutMail, key: string): Promise<string | null> {
  try {
    const res = await call("/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({ from: m.from, to: [m.to], subject: m.subject, html: m.html, text: m.text, reply_to: m.replyTo, headers: m.headers,
        tags: m.tags && Object.entries(m.tags).map(([name, value]) => ({ name, value })) }),
    });
    return ((await res.json()) as { id?: string }).id ?? null;
  } catch (e) {
    if (e instanceof MailError && e.message === "already sent") return null; // same key, other content: a deploy changed the template between two attempts
    throw e;
  }
}

export interface ReceivedMail {
  from: string; subject: string | null; text: string | null; html: string | null; message_id: string | null; created_at: string;
  headers: Record<string, string> | null; authentication: { spf?: string; dkim?: string; dmarc?: string } | null;
  attachments: { filename: string | null }[] | null;
}
const MAX_RECEIVED = 4 * 1024 * 1024;
/** Content of a received email (webhooks carry only its metadata). Refuses anything over 4 MB; inline images stay out ("cid"). */
export async function receivedMail(id: string): Promise<ReceivedMail> {
  const res = await call(`/emails/receiving/${encodeURIComponent(id)}?html_format=cid`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
    if ((size += c.length) > MAX_RECEIVED) throw new MailError("This email is too large to read (over 4 MB of text)", "permanent");
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString()) as ReceivedMail;
}
