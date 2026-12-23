import { HTTPException } from "hono/http-exception";
import { admin } from "./ctx.js";

/** Rate limits and AI quotas, counted in Postgres (consume_quota) so every API instance shares them. Limits: table quota_limits. */
export type QuotaKind = "ai" | "copilot" | "email_check";
type Quota = { allowed: boolean; reason: "window" | "day" | "global" | null; retry_after_s: number; remaining_day: number | null };

// The short-window texts predate the shared limits: kept word for word so the web's French translations still match.
const SLOW: Record<QuotaKind, string> = {
  ai: "Too many AI requests, try again in a minute",
  copilot: "The copilot needs a short break. Try again in a minute.",
  email_check: "Checked less than 30 seconds ago, try again shortly",
};
export const DAY_LIMIT = "You reached today's AI limit. Try again tomorrow.";
export const GLOBAL_LIMIT = "AI is paused until tomorrow: today's budget is used up.";

/**
 * Counts one request of `kind` for `key` (a user id, or the org id for email_check); throws a 429 with a Retry-After header
 * and a JSON body {error, retryAfter} when the database says the window, the daily cap or the global budget is spent.
 * If the database call itself fails, the request is allowed and logged: refusing every AI call whenever Postgres hiccups
 * would take the app down for a cost control, while the provider key's own spending cap still bounds the worst case.
 */
export async function limit(kind: QuotaKind, key: string, cost = 1): Promise<void> {
  const { data, error } = await admin.rpc("consume_quota", { p_user: key, p_kind: kind, p_cost: cost });
  if (error || !data) {
    console.warn(`quota check failed for ${kind}, allowing the request:`, error?.message ?? "no data");
    return;
  }
  const q = data as Quota;
  if (q.allowed) return;
  const retryAfter = Math.max(1, Math.ceil(q.retry_after_s));
  const message = q.reason === "global" ? GLOBAL_LIMIT : q.reason === "day" ? DAY_LIMIT : SLOW[kind];
  throw new HTTPException(429, {
    message,
    res: Response.json({ error: message, retryAfter }, { status: 429, headers: { "Retry-After": String(retryAfter) } }),
  });
}
