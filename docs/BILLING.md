# Billing

Plans, limits and the trial live in Postgres (`supabase/migrations/20261224000330_plans.sql`). A trial is limited to 11 people, and a super admin can change any plan or trial by hand ([PLATFORM.md](PLATFORM.md)). Stripe only collects the money: the webhook
tells Postgres what was paid. Without the two Stripe variables the app works the same, except that admins send an upgrade request instead of
paying by card.

Prices, excluding VAT, per seat: Team €15 a month or €144 a year, Business €29 or €288, Enterprise €468 a year (always by request).
To change one, change the `plans` table (new migration), `apps/web/src/features/billing/plans.ts` and the Stripe price together: a checkout
is refused when they differ.

## Set up Stripe, test mode first

Do all of this in a test environment (sandbox), check it, then do it again in live mode. Nothing is copied over unless you do it.

1. **Account.** Create a Stripe account for the French company (SIREN, bank account, identity check). Live payments wait for Stripe's approval.
   Under Settings, Business, fill in the public name, address, VAT number and support email: they appear on invoices.
2. **Products.** Create two products, "ProjectFlow Team" and "ProjectFlow Business", with tax code `txcd_10103001` (software as a service, business use).
   Give each two recurring prices in EUR, "per unit", tax behaviour **exclusive**, and set the **lookup key** exactly:

   | Lookup key | Amount | Billed |
   |---|---|---|
   | `team_monthly` | 15.00 | every month |
   | `team_annual` | 144.00 | every year |
   | `business_monthly` | 29.00 | every month |
   | `business_annual` | 288.00 | every year |

   On each price add the metadata `plan` = `team` or `business`: it still names the plan if you later move the lookup key to a new price.
3. **Tax.** Turn on Stripe Tax, set the head office address in France and add the French VAT registration. For consumers or businesses without a
   VAT number elsewhere in the EU, ask your accountant whether you need the EU One Stop Shop registration, and add it here too. Stripe calculates VAT; it does not file the returns.
4. **Customer portal** (Settings, Billing, Customer portal). On: invoice history, payment methods, billing address, **tax ID**, cancel **at the end of the period**.
   Off: switching plans and changing quantities. The app does those itself, because it checks how many seats are in use.
   Add links to your terms and privacy policy.
5. **Failed payments** (Settings, Billing, Revenue recovery). Turn on retries and the failed-payment emails, and after the last retry choose
   **cancel the subscription**. The app keeps the plan for 14 days after the first failure, then applies Free limits.
6. **Webhook.** Add an endpoint `https://<your API address>/stripe/webhook`, API version `2026-12-16.endive`, with these events:
   `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`,
   `customer.subscription.paused`, `customer.subscription.resumed`, `invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`.
7. **Variables on the API** (Vercel, project settings, never in the repository):
   `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` (the endpoint's signing secret). Use the live key for Production only and the test key for Preview:
   the API refuses to start with a live key anywhere but production. `WEB_ORIGIN` must start with the address people use, since Stripe sends them back there.
   Redeploy.

A restricted key is safer than the full secret key. It needs write access to Customers, Checkout Sessions, Customer portal, Subscriptions and Invoices, and read access to Prices.

Use one Stripe account per database. If two environments share one, each logs the other's subscriptions as "unknown workspace" and ignores them.

## Test it

With the test key and the Stripe CLI: `stripe listen --forward-to localhost:8787/stripe/webhook`, and put the secret it prints in `STRIPE_WEBHOOK_SECRET`.
Then in Settings, Plan & usage (any future expiry date, any CVC):

| Card | What should happen |
|---|---|
| `4242 4242 4242 4242` | Paid; the page shows the plan within seconds |
| `4000 0025 0000 3155` | The bank asks for confirmation (3-D Secure), then paid |
| `4000 0000 0000 9995` | Refused; the workspace keeps the plan it had |
| `4000 0000 0000 0341` | Accepted at first, later charges fail: use it to see the payment warning (move time with a test clock) |

Also check: an EU VAT number from another country (test value `DE123456789`) shows no VAT on the invoice; adding a seat charges the amount shown;
cancelling keeps the plan until the end date and can be undone; resending an event from the Stripe dashboard changes nothing.

Before opening to customers, make one real purchase in live mode, refund it, and have your accountant check the invoice.

## Without Stripe, and Enterprise

An admin's request is one row in `billing_requests`. **Nobody is notified**: look at it regularly.

```sql
select r.id, o.name, r.plan, r.seats, r.period, r.quoted_cents / 100.0 as euros, r.created_at
from billing_requests r join organizations o on o.id = r.org_id where r.status = 'open' order by r.created_at;
```

Once it is agreed and paid, apply it with the service role (the SQL editor). This closes the request and tells the admins:

```sql
select apply_subscription(p_org => '<workspace id>', p_plan => 'enterprise', p_seats => 20, p_period => 'year', p_period_end => now() + interval '1 year');
```

Run it again with a new end date to renew. When the date passes, Free limits apply; nothing is deleted. A workspace paying through Stripe must have
its Stripe subscription cancelled first, otherwise the answer is `duplicate` and nothing changes.

## When something looks wrong

- **Paid, but still on the old plan:** Stripe, Developers, Webhooks shows the failed delivery and its error. Fix it and press Resend. Stripe also retries for up to 3 days.
- **`second subscription for one workspace` in the logs:** two admins paid at the same time. The second subscription was cancelled and credited to the
  customer's balance; refund it to the card in Stripe.
- **`price … is missing or differs`:** the lookup key, currency, amount or tax behaviour in Stripe doesn't match the `plans` table.
- **Deleting a workspace** ends its subscription without a refund when the data is erased (`cancelSubscription` in `apps/api/src/lib/stripe.ts`).
