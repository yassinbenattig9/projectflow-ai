import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { type App, type Vars, admin, body, env, role } from "../lib/ctx.js";
import { ENDED, type Sub, closeCheckout, liveSubs, patch, rowOf, rpc, stripe, stripeEnabled, verifySignature } from "../lib/stripe.js";

/**
 * Paying with Stripe. Rights come from Postgres (apply_subscription, migration 20261224000330) and only the webhook or a fresh read
 * of the subscription changes them, never the page people land on after paying. Setup: docs/BILLING.md.
 */
const Plan = z.enum(["team", "business"]); // Enterprise is by quote
const Choice = z.object({ orgId: z.string().uuid(), plan: Plan, period: z.enum(["month", "year"]), seats: z.number().int().min(1).max(1000) });
const Lang = z.enum(["en", "fr"]).default("en");
const home = () => `${env.WEB_ORIGIN.split(",")[0]!.replace(/\/$/, "")}/app/settings/plan`;

/** Reads a subscription from Stripe and stores what it says. `at`: the database's clock before the read, so an older read can't win. */
async function sync(subId: string, at?: string, otherChecked = false): Promise<void> {
  const asOf = at ?? await rpc<string>("billing_event_begin");
  const sub = await stripe<Sub>("GET", `subscriptions/${encodeURIComponent(subId)}`);
  if (sub.status === "incomplete") return; // not paid yet: no rights
  const orgId = sub.metadata.org_id;
  const row = z.string().uuid().safeParse(orgId).success ? await rowOf(orgId!) : null;
  if (!row) {
    // also what a second environment on the same Stripe account looks like, so never cancel it from here
    console.error("[billing] subscription of an unknown workspace, check it in Stripe", { subscription: sub.id, status: sub.status });
    return;
  }
  const item = sub.items.data[0];
  const live = !ENDED.includes(sub.status);
  const plan = Plan.safeParse(item?.price.lookup_key?.split("_")[0]).data ?? Plan.safeParse(item?.price.metadata?.plan).data ?? null;
  const end = sub.cancel_at ?? item?.current_period_end;
  const result = await rpc<string>("apply_subscription", live ? {
    p_org: orgId, p_plan: plan, p_seats: item!.quantity, p_period: item!.price.recurring.interval,
    p_status: sub.status === "past_due" ? "past_due" : ["active", "trialing"].includes(sub.status) ? "active" : "paused",
    p_period_end: end ? new Date(end * 1000).toISOString() : null, p_cancel_at_period_end: sub.cancel_at_period_end || sub.cancel_at != null,
    p_customer: sub.customer, p_subscription: sub.id, p_as_of: asOf,
  } : { p_org: orgId, p_plan: "free", p_subscription: sub.id, p_as_of: asOf });

  if (result !== "duplicate" || !live) return;
  // The workspace is billed by another subscription. It may have ended without us knowing yet; if not, this one was bought twice.
  if (!otherChecked) {
    if (row.provider_subscription_id) await sync(row.provider_subscription_id);
    return sync(sub.id, undefined, true);
  }
  console.error("[billing] second subscription for one workspace, cancelled; what it cost is credited", { subscription: sub.id, org: orgId });
  await stripe("DELETE", `subscriptions/${sub.id}`, { prorate: true, invoice_now: true });
}

/** The Stripe price for a plan, refused when it isn't what we show people. */
async function priceOf(plan: string, period: "month" | "year"): Promise<string> {
  const [found, { data: p }] = await Promise.all([
    stripe<{ data: { id: string; currency: string; unit_amount: number | null; tax_behavior: string; recurring: { interval: string; interval_count: number } | null }[] }>("GET", "prices",
      { lookup_keys: [`${plan}_${period === "month" ? "monthly" : "annual"}`], active: true, limit: 1 }),
    admin.from("plans").select("monthly_cents, annual_cents").eq("key", plan).single(),
  ]);
  const x = found.data[0], want = period === "month" ? p?.monthly_cents : p?.annual_cents;
  if (!x || x.currency !== "eur" || x.unit_amount !== want || x.tax_behavior !== "exclusive" || x.recurring?.interval !== period || x.recurring.interval_count !== 1)
    throw new Error(`[billing] the Stripe price for ${plan}/${period} is missing or differs from the plans table`);
  return x.id;
}

const EVENTS = new Set(["checkout.session.completed", "invoice.paid", "invoice.payment_failed", "invoice.payment_action_required",
  ...["created", "updated", "deleted", "paused", "resumed"].map((x) => `customer.subscription.${x}`)]);
const Event = z.object({ id: z.string().min(1).max(255), type: z.string(), data: z.object({ object: z.looseObject({
  id: z.string().nullish(), subscription: z.string().nullish(), parent: z.looseObject({ subscription_details: z.looseObject({ subscription: z.string().nullish() }).nullish() }).nullish(),
}) }) });

export default (app: App) => {
  // Outside /v1: Stripe has no session. The signature covers the raw bytes, so nothing is parsed before it is checked.
  app.post("/stripe/webhook", async (c) => {
    if (!stripeEnabled()) throw new HTTPException(503, { message: "Payments are not set up on this server" });
    const raw = await c.req.text();
    if (!verifySignature(raw, c.req.header("Stripe-Signature"), process.env.STRIPE_WEBHOOK_SECRET!)) throw new HTTPException(401, { message: "Unauthorized" });
    let json: unknown = null;
    try { json = JSON.parse(raw); } catch { /* ignored below */ }
    const e = Event.safeParse(json);
    if (!e.success || !EVENTS.has(e.data.type)) return c.json({ ok: true });
    const { id, type, data: { object: o } } = e.data;
    const subId = type.startsWith("customer.subscription.") ? o.id : o.parent?.subscription_details?.subscription ?? o.subscription;
    if (!subId) return c.json({ ok: true }); // an invoice of something else
    const at = await rpc<string | null>("billing_event_begin", { p_id: id, p_type: type });
    if (!at) return c.json({ ok: true }); // already handled
    await sync(subId, at); // throws → 500 → Stripe sends it again
    const { error } = await admin.from("billing_events").update({ processed_at: new Date().toISOString() }).eq("id", id);
    if (error) throw new Error(error.message);
    return c.json({ ok: true });
  });

  /** Admin of that very workspace, with Stripe connected; returns its billing row. */
  const billing = async (c: Context<{ Variables: Vars }>, orgId: string) => {
    if ((await role(c.get("db"), orgId, c.get("userId"))) !== "admin") throw new HTTPException(403, { message: "Only admins can manage the plan" });
    if (!stripeEnabled()) throw new HTTPException(409, { message: "Card payment is not available on this server" });
    const row = await rowOf(orgId);
    if (!row) throw new HTTPException(404, { message: "Workspace not found" });
    return row;
  };
  const enoughSeats = async (orgId: string, seats: number) => {
    // shortcut: someone may join between this check and the payment; the workspace is then one over, which only stops new seats
    if (seats < await rpc<number>("staff_count", { p_org: orgId })) throw new HTTPException(409, { message: "Choose at least as many seats as people who hold one, or give someone the requester role first" });
  };

  app.get("/v1/billing/status", (c) => c.json({ stripe: stripeEnabled() }));

  app.post("/v1/billing/checkout", async (c) => {
    const { orgId, plan, period, seats, lang } = await body(c, Choice.extend({ lang: Lang }));
    let row = await billing(c, orgId);
    await enoughSeats(orgId, seats);
    // paid a moment ago, or in another tab: read it before selling a second one
    if (row.checkout_session_id) await closeCheckout(row.checkout_session_id);
    if (row.provider_customer_id) {
      for (const s of await liveSubs(row.provider_customer_id)) if (s.status !== "incomplete") await sync(s.id);
      if (row.provider_subscription_id) await sync(row.provider_subscription_id);
      row = (await rowOf(orgId))!;
    }
    if (row.provider_subscription_id) throw new HTTPException(409, { message: "This workspace already has a subscription: change it instead" });
    const price = await priceOf(plan, period);
    let customer = row.provider_customer_id;
    if (!customer) {
      // one key per workspace: two admins clicking at once get the same customer, so a double purchase can be credited
      customer = (await stripe<{ id: string }>("POST", "customers", { metadata: { org_id: orgId } }, `customer-${orgId}`)).id;
      await patch(orgId, { provider_customer_id: customer });
    }
    const session = await stripe<{ id: string; url: string }>("POST", "checkout/sessions", {
      mode: "subscription", customer, client_reference_id: orgId, locale: lang,
      line_items: [{ price, quantity: seats }],
      success_url: `${home()}?paid=1`, cancel_url: home(), expires_at: Math.floor(Date.now() / 1000) + 3600,
      automatic_tax: { enabled: true }, tax_id_collection: { enabled: true }, billing_address_collection: "required", customer_update: { address: "auto", name: "auto" },
      metadata: { org_id: orgId }, subscription_data: { metadata: { org_id: orgId }, billing_mode: { type: "flexible" } },
    });
    await patch(orgId, { checkout_session_id: session.id });
    return c.json({ url: session.url });
  });

  app.post("/v1/billing/portal", async (c) => {
    const { orgId, lang } = await body(c, z.object({ orgId: z.string().uuid(), lang: Lang }));
    const row = await billing(c, orgId);
    if (!row.provider_customer_id) throw new HTTPException(409, { message: "This workspace has no subscription yet" });
    const { url } = await stripe<{ url: string }>("POST", "billing_portal/sessions", { customer: row.provider_customer_id, return_url: home(), locale: lang });
    return c.json({ url });
  });

  /** The change as Stripe wants it: same item, new price and quantity. */
  const change = async (c: Context<{ Variables: Vars }>, input: z.infer<typeof Choice>) => {
    const row = await billing(c, input.orgId);
    if (!row.provider_subscription_id) throw new HTTPException(409, { message: "This workspace has no subscription yet" });
    await enoughSeats(input.orgId, input.seats);
    const sub = await stripe<Sub>("GET", `subscriptions/${row.provider_subscription_id}`);
    // changing an unpaid period would credit money that was never received
    if (sub.status !== "active") throw new HTTPException(409, { message: "Pay the open invoice first, then change the plan" });
    return { sub, items: [{ id: sub.items.data[0]!.id, price: await priceOf(input.plan, input.period), quantity: input.seats }] };
  };

  app.post("/v1/billing/preview", async (c) => {
    const { sub, items } = await change(c, await body(c, Choice));
    const at = Math.floor(Date.now() / 1000);
    const inv = await stripe<{ total: number; total_excluding_tax: number | null; amount_due: number }>("POST", "invoices/create_preview",
      { subscription: sub.id, subscription_details: { items, proration_behavior: "always_invoice", proration_date: at } });
    // total < 0: credited to the next invoices
    return c.json({ at, total_cents: inv.total, tax_cents: inv.total - (inv.total_excluding_tax ?? inv.total), due_cents: inv.amount_due });
  });

  app.post("/v1/billing/change", async (c) => {
    const input = await body(c, Choice.extend({ at: z.number().int() }));
    const now = Date.now() / 1000;
    if (input.at > now + 60 || input.at < now - 900) throw new HTTPException(409, { message: "This price is more than 15 minutes old: check it again" });
    const { sub, items } = await change(c, input);
    // the date of the preview, so the amount is the one that was shown; without the money the old plan stays
    const done = await stripe<Sub>("POST", `subscriptions/${sub.id}`,
      { items, proration_behavior: "always_invoice", proration_date: input.at, payment_behavior: "pending_if_incomplete", expand: ["latest_invoice"] },
      `change-${sub.id}-${input.at}-${items[0]!.price}-${input.seats}`);
    await sync(sub.id);
    const inv = done.latest_invoice;
    return c.json({ pay_url: done.pending_update && inv && typeof inv === "object" ? inv.hosted_invoice_url ?? null : null });
  });

  app.post("/v1/billing/cancel", async (c) => {
    const { orgId, cancel } = await body(c, z.object({ orgId: z.string().uuid(), cancel: z.boolean() }));
    const row = await billing(c, orgId);
    if (!row.provider_subscription_id) throw new HTTPException(409, { message: "This workspace has no subscription yet" });
    const id = row.provider_subscription_id;
    const sub = cancel ? null : await stripe<Sub>("GET", `subscriptions/${id}`);
    // cancelled from Stripe's own page it is a date, not the flag
    await stripe("POST", `subscriptions/${id}`, sub && !sub.cancel_at_period_end && sub.cancel_at ? { cancel_at: "" } : { cancel_at_period_end: cancel });
    await sync(id);
    return c.json({ ok: true });
  });
};
