/**
 * The plans, for the pricing page and the billing screen. Plain data, no imports, so anything can read it.
 * Postgres enforces them (table `plans`, migration 20261224000330); billing.db.test.ts fails when the two differ.
 * Prices are euro cents, excluding VAT, per agent: monthly_cents per month, annual_cents per year.
 */
export type PlanKey = "free" | "team" | "business" | "enterprise";
export type Period = "month" | "year";
export type FeatureKey = "portal" | "sla" | "import" | "autopilot" | "branding" | "audit_log" | "api" | "webhooks" | "sso" | "custom_roles";
export interface Plan {
  key: PlanKey;
  monthly_cents: number | null; // null: billed once a year only
  annual_cents: number;
  /** A missing key means unlimited. `ai_actions_per_seat` is pooled for the whole workspace. */
  limits: { seats?: number; projects?: number; automation_runs: number; ai_actions?: number; ai_actions_per_seat?: number; storage_bytes: number };
  features: FeatureKey[];
}
const GB = 1024 ** 3;
const TEAM: FeatureKey[] = ["portal", "sla", "import", "autopilot", "branding"];
const BUSINESS: FeatureKey[] = [...TEAM, "audit_log", "api", "webhooks", "sso", "custom_roles"];

export const PLANS: Plan[] = [
  { key: "free", monthly_cents: 0, annual_cents: 0, limits: { seats: 3, projects: 2, automation_runs: 500, ai_actions: 100, storage_bytes: 2 * GB }, features: ["portal"] },
  { key: "team", monthly_cents: 1500, annual_cents: 14400, limits: { automation_runs: 5000, ai_actions_per_seat: 200, storage_bytes: 20 * GB }, features: TEAM },
  { key: "business", monthly_cents: 2900, annual_cents: 28800, limits: { automation_runs: 25000, ai_actions_per_seat: 600, storage_bytes: 100 * GB }, features: BUSINESS },
  { key: "enterprise", monthly_cents: null, annual_cents: 46800, limits: { automation_runs: 100000, ai_actions_per_seat: 1500, storage_bytes: 1024 * GB }, features: BUSINESS },
];
export const TRIAL_DAYS = 14;
/** Everyone counts during the trial, requesters too: the admin and 10 others. */
export const TRIAL_PEOPLE = 11;

/** What N agents pay per month or per year, in cents excluding VAT. Null when the plan isn't sold that way. */
export const quote = (plan: Plan, seats: number, period: Period) => {
  const unit = period === "month" ? plan.monthly_cents : plan.annual_cents;
  return unit == null ? null : unit * seats;
};
