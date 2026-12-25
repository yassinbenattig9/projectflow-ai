import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { admin } from "./ctx.js";

/** Stripe over fetch. Neither keys nor request bodies are ever logged. */
const VERSION = "2026-12-16.endive"; // pinned: responses keep this shape until we change it on purpose
const key = () => process.env.STRIPE_SECRET_KEY || "";
export const stripeEnabled = () => !!key() && !!process.env.STRIPE_WEBHOOK_SECRET; // without the webhook nobody would ever get what they paid for

/** A live key on a developer's machine or a preview deployment would charge real cards: refuse to start. */
export function checkKey(env: Record<string, string | undefined>) {
  if (/^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY ?? "") && (env.NODE_ENV !== "production" || (env.VERCEL_ENV && env.VERCEL_ENV !== "production")))
    throw new Error("STRIPE_SECRET_KEY is a live key: use a test key outside production");
}
checkKey(process.env);

export class StripeError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, message: string) { super(message); }
}

type Value = string | number | boolean | undefined | { [k: string]: Value } | Value[];
/** Stripe's form encoding: {items: [{price: "x"}]} → items[0][price]=x */
export function encode(params: Record<string, Value>): URLSearchParams {
  const out = new URLSearchParams();
  const add = (name: string, v: Value) => {
    if (v === undefined) return;
    if (typeof v === "object") for (const [k, x] of Object.entries(v)) add(`${name}[${k}]`, x as Value);
    else out.append(name, String(v));
  };
  for (const [k, v] of Object.entries(params)) add(k, v);
  return out;
}

/** One API call. A lost answer is retried once with the same Idempotency-Key, so nothing is ever done twice. */
export async function stripe<T>(method: "GET" | "POST" | "DELETE", path: string, params: Record<string, Value> = {}, idempotencyKey: string = randomUUID()): Promise<T> {
  const form = encode(params).toString();
  const url = `https://api.stripe.com/v1/${path}${method !== "POST" && form ? `?${form}` : ""}`;
  const headers: Record<string, string> = { Authorization: `Bearer ${key()}`, "Stripe-Version": VERSION };
  if (method === "POST") Object.assign(headers, { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": idempotencyKey });
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, { method, headers, body: method === "POST" ? form : undefined, signal: AbortSignal.timeout(20_000) });
    } catch (e) {
      if (attempt < 2) continue;
      throw new StripeError(0, "unreachable", `Stripe ${method} ${path.split("/")[0]}: ${(e as Error).name}`);
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 2) { await new Promise((r) => setTimeout(r, 500)); continue; }
    const json = (await res.json().catch(() => null)) as (T & { error?: { code?: string; type?: string; message?: string } }) | null;
    if (res.ok && json) return json;
    throw new StripeError(res.status, json?.error?.code ?? json?.error?.type, `Stripe ${method} ${path.split("/")[0]}: ${res.status} ${json?.error?.code ?? json?.error?.type ?? ""}`);
  }
}

/** Checks a Stripe-Signature header against the raw body: HMAC of "t.body", any of its v1 values, at most 5 minutes old. */
export function verifySignature(raw: string, header: string | undefined, secret: string, now = Date.now()): boolean {
  const parts = (header ?? "").split(",").map((p) => p.trim().split("=", 2));
  const t = parts.find(([k]) => k === "t")?.[1];
  if (!secret || !t || !/^\d{1,12}$/.test(t) || Math.abs(now / 1000 - Number(t)) > 300) return false;
  const want = createHmac("sha256", secret).update(`${t}.${raw}`).digest();
  return parts.some(([k, v]) => k === "v1" && /^[0-9a-f]{64}$/.test(v ?? "") && timingSafeEqual(Buffer.from(v!, "hex"), want));
}

// ───────────────────────────────── a workspace and what it pays for (the routes are in routes/billing.ts)
export interface Sub {
  id: string; status: string; customer: string; cancel_at: number | null; cancel_at_period_end: boolean; metadata: Record<string, string>; pending_update: unknown;
  items: { data: { id: string; quantity: number; current_period_end: number; price: { id: string; lookup_key: string | null; metadata: Record<string, string>; recurring: { interval: "month" | "year" } } }[] };
  latest_invoice?: { hosted_invoice_url?: string | null } | string | null;
}
export interface Row { org_id: string; provider_customer_id: string | null; provider_subscription_id: string | null; checkout_session_id: string | null }

export const ENDED = ["canceled", "incomplete_expired"];

export async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await admin.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}
export async function rowOf(orgId: string): Promise<Row | null> {
  const { data, error } = await admin.from("subscriptions").select("org_id, provider_customer_id, provider_subscription_id, checkout_session_id").eq("org_id", orgId).maybeSingle();
  if (error) throw new Error(error.message);
  return data as Row | null;
}
export async function patch(orgId: string, values: Partial<Row>) {
  const { error } = await admin.from("subscriptions").update(values).eq("org_id", orgId);
  if (error) throw new Error(error.message);
}

export async function liveSubs(customer: string): Promise<Sub[]> {
  const { data } = await stripe<{ data: Sub[] }>("GET", "subscriptions", { customer, status: "all", limit: 100 });
  return data.filter((s) => !ENDED.includes(s.status));
}
export const closeCheckout = (id: string) => stripe("POST", `checkout/sessions/${id}/expire`)
  .catch((e) => { if (!(e instanceof StripeError) || ![400, 404].includes(e.status)) throw e; }); // already paid or expired

/**
 * Ends a workspace's paid plan now, without refund: call it before deleting the workspace, and don't delete when it throws.
 * Safe to call again, and without Stripe or a subscription it does nothing.
 */
export async function cancelSubscription(orgId: string): Promise<void> {
  const row = await rowOf(orgId);
  if (!row?.provider_customer_id) return;
  if (row.checkout_session_id) await closeCheckout(row.checkout_session_id);
  // everything of this customer, not just what we know: a purchase may be finishing right now
  for (const s of await liveSubs(row.provider_customer_id)) await stripe("DELETE", `subscriptions/${s.id}`, { prorate: false, invoice_now: false });
  if (row.provider_subscription_id) await rpc("apply_subscription", { p_org: orgId, p_plan: "free", p_subscription: row.provider_subscription_id });
}
