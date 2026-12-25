/** Stripe against the real SQL (PGlite) and a small in-memory Stripe: no network, no real key. Webhooks are signed here. */
import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Vars } from "../lib/ctx";
import { KARIM, NADIA, ORG, bootDb, db } from "../test/db";

const h = vi.hoisted(() => {
  Object.assign(process.env, { SUPABASE_URL: "http://localhost:54321", SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x", STRIPE_SECRET_KEY: "sk_test_fake", STRIPE_WEBHOOK_SECRET: "whsec_fake", WEB_ORIGIN: "https://app.test" });
  return { admin: null as unknown };
});
vi.mock("../lib/ctx.js", async (orig) => ({ ...(await orig<typeof import("../lib/ctx")>()), admin: new Proxy({}, { get: (_, p) => (h.admin as Record<string, unknown>)[p as string] }) }));

/** The few supabase-js calls billing.ts makes, on PGlite. */
const run = async (sql: string, params: unknown[]) => { try { return { data: (await db.query<Record<string, unknown>>(sql, params)).rows, error: null }; } catch (e) { return { data: null, error: e as Error }; } };
const client = {
  rpc: async (fn: string, args: Record<string, unknown> = {}) => {
    const r = await run(`select to_jsonb(public.${fn}(${Object.keys(args).map((k, i) => `${k} => $${i + 1}`)})) v`, Object.values(args));
    return { data: r.data?.[0]?.v ?? null, error: r.error };
  },
  from: (t: string) => ({
    select: (cols: string) => {
      const w: [string, unknown][] = [];
      const one = async () => { const r = await run(`select ${cols} from public.${t} where ${w.map(([k], i) => `${k} = $${i + 1}`).join(" and ")}`, w.map((x) => x[1])); return { data: r.data?.[0] ?? null, error: r.error }; };
      const q = { eq: (k: string, v: unknown) => { w.push([k, v]); return q; }, maybeSingle: one, single: one };
      return q;
    },
    update: (v: Record<string, unknown>) => ({ eq: (k: string, x: unknown) => run(`update public.${t} set ${Object.keys(v).map((c, i) => `${c} = $${i + 2}`)} where ${k} = $1`, [x, ...Object.values(v)]) }),
  }),
};

const DAY = 86400, now = () => Math.floor(Date.now() / 1000);
type S = Record<string, any>;
let subs: Record<string, S>, calls: { method: string; path: string; p: Record<string, string>; key?: string }[], beforeGet: ((id: string) => Promise<void>) | null, cents: number;
const sub = (id: string, over: S = {}, price = "team_monthly", quantity = 3): S => (subs[id] = {
  id, status: "active", customer: "cus_1", cancel_at: null, cancel_at_period_end: false, pending_update: null, metadata: { org_id: ORG },
  items: { data: [{ id: `si_${id}`, quantity, current_period_end: now() + 30 * DAY, price: { id: `p_${price}`, lookup_key: price, metadata: {}, recurring: { interval: price.endsWith("annual") ? "year" : "month" } } }] }, ...over,
});
const fakeStripe = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
  const u = new URL(url), path = u.pathname.slice(4), p = Object.fromEntries(new URLSearchParams(init.body ?? u.search));
  calls.push({ method: init.method, path, p, key: init.headers["Idempotency-Key"] });
  const ok = (x: unknown, status = 200) => Response.json(x, { status });
  const id = path.split("/")[1]!;
  if (path === "customers") return ok({ id: "cus_1" });
  if (path === "prices") { const [plan, per] = p["lookup_keys[0]"]!.split("_"); return ok({ data: [{ id: `p_${plan}_${per}`, currency: "eur", tax_behavior: "exclusive", unit_amount: cents, recurring: { interval: per === "annual" ? "year" : "month", interval_count: 1 } }] }); }
  if (path === "checkout/sessions") return ok({ id: `cs_${calls.length}`, url: "https://checkout.test/x" });
  if (path.endsWith("/expire")) return ok({ error: { type: "invalid_request_error", message: "done" } }, 400);
  if (path === "billing_portal/sessions") return ok({ url: "https://portal.test/x" });
  if (path === "invoices/create_preview") return ok({ total: 1800, total_excluding_tax: 1500, amount_due: 1800 });
  if (path === "subscriptions") return ok({ data: Object.values(subs) });
  if (init.method === "DELETE") return ok((subs[id] = { ...subs[id], status: "canceled" }));
  const seen = structuredClone(subs[id]);
  if (init.method === "GET") { const f = beforeGet; beforeGet = null; await f?.(id); return ok(seen); }
  if (p["items[0][quantity]"]) subs[id]!.items.data[0].quantity = Number(p["items[0][quantity]"]);
  if (p.cancel_at_period_end) subs[id]!.cancel_at_period_end = p.cancel_at_period_end === "true";
  if (p.cancel_at === "") subs[id]!.cancel_at = null;
  return ok({ ...subs[id], latest_invoice: { hosted_invoice_url: "https://pay.test/x" } });
};

let mod: typeof import("./billing"), lib: typeof import("../lib/stripe"), app: Hono<{ Variables: Vars }>, user = NADIA;
beforeAll(async () => {
  await bootDb();
  h.admin = client;
  [mod, lib] = await Promise.all([import("./billing"), import("../lib/stripe")]);
  app = new Hono<{ Variables: Vars }>();
  app.use("/v1/*", async (c, next) => { c.set("userId", user); c.set("db", client as never); await next(); });
  app.onError((e, c) => c.json({ error: e.message }, e instanceof HTTPException ? e.status : 500));
  mod.default(app);
}, 120_000);
beforeEach(async () => {
  subs = {}; calls = []; beforeGet = null; user = NADIA; cents = 1500;
  vi.stubGlobal("fetch", fakeStripe);
  vi.spyOn(console, "error").mockImplementation(() => {});
  await db.query(`delete from public.billing_events`);
  await db.query(`update public.subscriptions set plan = 'business', status = 'active', seats = null, period = null, period_end = null, cancel_at_period_end = false, provider = null,
    provider_customer_id = null, provider_subscription_id = null, checkout_session_id = null, past_due_at = null, synced_at = now() - interval '1 day' where org_id = $1`, [ORG]);
});

let n = 0;
const send = (type: string, object: object, over: { id?: string; t?: number; secret?: string; tamper?: boolean } = {}) => {
  const raw = JSON.stringify({ id: over.id ?? `evt_${++n}`, type, data: { object } }), t = over.t ?? now();
  const v1 = createHmac("sha256", over.secret ?? "whsec_fake").update(`${t}.${raw}`).digest("hex");
  return app.request("/stripe/webhook", { method: "POST", headers: { "Stripe-Signature": `t=${t},v0=abc,v1=${"0".repeat(64)},v1=${v1}` }, body: over.tamper ? raw.replace("evt", "evx") : raw });
};
const post = (path: string, body: object) => app.request(`/v1/billing/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orgId: ORG, ...body }) });
const plan = async () => (await db.query<S>(`select plan, status, seats, cancel_at_period_end c, provider_subscription_id s from public.subscriptions where org_id = $1`, [ORG])).rows[0]!;
const did = (method: string, path: RegExp) => calls.filter((c) => c.method === method && path.test(c.path));

describe("lib/stripe", () => {
  it("refuses a live key outside production", () => {
    expect(() => lib.checkKey({ STRIPE_SECRET_KEY: "sk_live_x" })).toThrow(/live key/);
    expect(() => lib.checkKey({ STRIPE_SECRET_KEY: "rk_live_x", NODE_ENV: "production", VERCEL_ENV: "preview" })).toThrow(/live key/);
    expect(() => lib.checkKey({ STRIPE_SECRET_KEY: "sk_live_x", NODE_ENV: "production", VERCEL_ENV: "production" })).not.toThrow();
    expect(() => lib.checkKey({ STRIPE_SECRET_KEY: "sk_test_x" })).not.toThrow();
  });
  it("retries a lost answer once with the same idempotency key, and never puts the key in an error", async () => {
    const keys: string[] = [];
    vi.stubGlobal("fetch", async (_: string, i: { headers: Record<string, string> }) => { keys.push(i.headers["Idempotency-Key"]!); throw new Error("sk_test_fake"); });
    await expect(lib.stripe("POST", "customers", { a: 1 })).rejects.toMatchObject({ message: "Stripe POST customers: Error" });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });
});

describe("webhook", () => {
  it("only accepts Stripe's signature over these exact bytes, at most 5 minutes old", async () => {
    sub("sub_1");
    for (const bad of [{ secret: "whsec_other" }, { t: now() - 301 }, { tamper: true }]) expect((await send("customer.subscription.created", subs.sub_1!, bad)).status).toBe(401);
    expect((await app.request("/stripe/webhook", { method: "POST", body: "{}" })).status).toBe(401);
    expect(calls).toHaveLength(0);
    expect((await send("customer.subscription.created", subs.sub_1!)).status).toBe(200);
    expect(await plan()).toMatchObject({ plan: "team", seats: 3, s: "sub_1" });
  });

  it("handles a replayed event once, and again when the first try failed", async () => {
    sub("sub_1");
    vi.stubGlobal("fetch", async () => Response.json({ error: { code: "x" } }, { status: 400 }));
    expect((await send("invoice.paid", { parent: { subscription_details: { subscription: "sub_1" } } }, { id: "evt_a" })).status).toBe(500);
    vi.stubGlobal("fetch", fakeStripe);
    expect((await send("invoice.paid", { parent: { subscription_details: { subscription: "sub_1" } } }, { id: "evt_a" })).status).toBe(200);
    expect(await plan()).toMatchObject({ plan: "team" });
    calls = [];
    expect((await send("invoice.paid", { parent: { subscription_details: { subscription: "sub_1" } } }, { id: "evt_a" })).status).toBe(200);
    expect(calls).toHaveLength(0);
  });

  it("trusts what Stripe says now, not the order events arrive in", async () => {
    const old = structuredClone(sub("sub_1", { status: "past_due" }));
    subs.sub_1!.status = "active";
    await send("customer.subscription.updated", old);
    expect(await plan()).toMatchObject({ status: "active" });
    // two handlers at once: the one that read first writes last, and must lose
    beforeGet = async () => { await new Promise((r) => setTimeout(r, 5)); subs.sub_1!.items.data[0].quantity = 8; await send("customer.subscription.updated", { id: "sub_1" }); };
    await send("customer.subscription.updated", { id: "sub_1" });
    expect(await plan()).toMatchObject({ seats: 8 });
  });

  it("gives nothing for an unpaid first invoice or an unknown workspace, and doesn't ask for a retry", async () => {
    sub("sub_1", { status: "incomplete" }); sub("sub_2", { metadata: { org_id: "00000000-0000-4000-a000-0000000000ff" } }); sub("sub_3", { metadata: {} });
    for (const id of ["sub_1", "sub_2", "sub_3"]) expect((await send("customer.subscription.created", { id })).status).toBe(200);
    expect(await plan()).toMatchObject({ plan: "business", s: null });
    expect(did("DELETE", /./)).toHaveLength(0);
  });

  it("follows failed payments, pauses, scheduled ends and the end", async () => {
    const s = sub("sub_1");
    const after = async (over: S, type = "customer.subscription.updated") => { Object.assign(s, over); await send(type, { id: "sub_1", subscription: "sub_1" }); return plan(); };
    expect(await after({ status: "past_due" }, "invoice.payment_failed")).toMatchObject({ plan: "team", status: "past_due" });
    expect(await after({ status: "unpaid" })).toMatchObject({ plan: "team", status: "paused" });
    expect(await after({ status: "active", cancel_at: now() + DAY })).toMatchObject({ status: "active", c: true });
    s.items.data[0].price.lookup_key = null; // the lookup key moved to a newer price: the plan is kept
    expect(await after({ cancel_at: null })).toMatchObject({ plan: "team", c: false });
    expect(await after({ status: "canceled" }, "customer.subscription.deleted")).toMatchObject({ plan: "free", seats: null, s: null });
  });

  it("cancels and credits a second subscription, but accepts a new one when the old has ended", async () => {
    sub("sub_1"); await send("checkout.session.completed", { id: "cs_1", subscription: "sub_1" });
    sub("sub_2"); await send("checkout.session.completed", { id: "cs_2", subscription: "sub_2" });
    expect(did("DELETE", /^subscriptions\/sub_2$/)[0]!.p).toEqual({ prorate: "true", invoice_now: "true" });
    expect(await plan()).toMatchObject({ s: "sub_1" });
    subs.sub_1!.status = "canceled"; // its event is late
    sub("sub_3", {}, "business_annual", 9); await send("checkout.session.completed", { id: "cs_3", subscription: "sub_3" });
    expect(await plan()).toMatchObject({ plan: "business", seats: 9, s: "sub_3" });
    expect(did("DELETE", /sub_3/)).toHaveLength(0);
  });
});

describe("buying and changing", () => {
  const team = { plan: "team", period: "month", seats: 50 };
  it("is for admins of that workspace", async () => {
    user = KARIM;
    for (const [path, b] of [["checkout", team], ["portal", {}], ["preview", team], ["change", { ...team, at: now() }], ["cancel", { cancel: true }]] as const) expect((await post(path, b)).status, path).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("opens Checkout with our price, the seats, tax and VAT number; twice closes the first page", async () => {
    expect((await post("checkout", { ...team, seats: 1 })).status).toBe(409); // fewer than the people who hold one
    expect((await post("checkout", { ...team, plan: "enterprise" })).status).toBe(400);
    expect(await (await post("checkout", { ...team, lang: "fr" })).json()).toEqual({ url: "https://checkout.test/x" });
    const c = did("POST", /^checkout\/sessions$/)[0]!;
    expect(c.p).toMatchObject({ mode: "subscription", customer: "cus_1", "line_items[0][price]": "p_team_monthly", "line_items[0][quantity]": "50", locale: "fr", "automatic_tax[enabled]": "true",
      "tax_id_collection[enabled]": "true", billing_address_collection: "required", "subscription_data[metadata][org_id]": ORG, success_url: "https://app.test/app/settings/plan?paid=1" });
    expect(c.key).toBeTruthy();
    expect(did("POST", /^customers$/)[0]!.key).toBe(`customer-${ORG}`);
    expect(await plan()).toMatchObject({ plan: "business", s: null }); // opening the page grants nothing
    await post("checkout", team);
    expect(did("POST", /expire$/)).toHaveLength(1);
    expect(did("POST", /^customers$/)).toHaveLength(1);
  });

  it("refuses a second purchase even before the first one's webhook arrived, and a price that isn't the one shown", async () => {
    await post("checkout", team);
    sub("sub_1", {}, "team_monthly", 50);
    expect((await post("checkout", team)).status).toBe(409);
    expect(await plan()).toMatchObject({ plan: "team", s: "sub_1" });
    subs = {}; cents = 1600;
    expect((await post("preview", team)).status).toBe(500);
  });

  it("previews, then changes with the same date; cancels and comes back", async () => {
    sub("sub_1", {}, "team_monthly", 50); await send("customer.subscription.created", { id: "sub_1" });
    const p = await (await post("preview", { ...team, seats: 60 })).json() as { at: number };
    expect(p).toMatchObject({ total_cents: 1800, tax_cents: 300, due_cents: 1800 });
    expect((await plan()).seats).toBe(50);
    expect((await post("change", { ...team, seats: 60, at: p.at - 1000 })).status).toBe(409);
    expect((await post("change", { ...team, seats: 2, at: p.at })).status).toBe(409);
    expect(await (await post("change", { ...team, seats: 60, at: p.at })).json()).toEqual({ pay_url: null });
    expect(did("POST", /^subscriptions\/sub_1$/)[0]!.p).toMatchObject({ "items[0][id]": "si_sub_1", "items[0][quantity]": "60", proration_date: String(p.at), proration_behavior: "always_invoice", payment_behavior: "pending_if_incomplete" });
    expect((await plan()).seats).toBe(60);
    await post("cancel", { cancel: true });
    expect(await plan()).toMatchObject({ plan: "team", c: true });
    await post("cancel", { cancel: false });
    expect(await plan()).toMatchObject({ c: false });
    subs.sub_1!.status = "past_due";
    expect((await post("preview", team)).status).toBe(409);
  });

  it("cancelSubscription ends everything the workspace pays for, can run twice, and does nothing without Stripe", async () => {
    await lib.cancelSubscription(ORG);
    expect(calls).toHaveLength(0);
    sub("sub_1"); await send("customer.subscription.created", { id: "sub_1" });
    sub("sub_2"); // bought a second ago, not known yet
    await lib.cancelSubscription(ORG);
    expect([subs.sub_1!.status, subs.sub_2!.status]).toEqual(["canceled", "canceled"]);
    expect(await plan()).toMatchObject({ plan: "free", s: null });
    calls = [];
    await lib.cancelSubscription(ORG);
    expect(did("DELETE", /./)).toHaveLength(0);
    vi.stubGlobal("fetch", async () => { throw new Error("down"); });
    await expect(lib.cancelSubscription(ORG)).rejects.toThrow(); // the caller must not delete the workspace
  });
});
