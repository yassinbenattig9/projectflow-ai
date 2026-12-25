import { locale, t } from "../../lib/prefs";
import type { FeatureKey, PlanKey } from "./plans";

/** Plan names are product names: the same in every language. */
export const planName = (k: PlanKey) => k[0]!.toUpperCase() + k.slice(1);

/** Only what exists today. branding, sso and custom_roles are in plans.ts but not built: add a line here when they ship. */
export const FEATURE_LABELS: [FeatureKey, () => string][] = [
  ["portal", () => t("Customer portal")],
  ["sla", () => t("Your own SLA targets")],
  ["import", () => t("Import from CSV, Trello or Jira")],
  ["autopilot", () => t("Autopilot replies")],
  ["audit_log", () => t("Audit log")],
  ["api", () => t("API")],
  ["webhooks", () => t("Webhooks")],
];

export const euros = (cents: number) => new Intl.NumberFormat(locale(), { style: "currency", currency: "EUR", minimumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
export const day = (iso: string) => new Date(iso).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" });
export const count = (n: number) => n.toLocaleString(locale());
export const gigabytes = (bytes: number) => t("{n} GB", { n: (bytes / 1024 ** 3).toLocaleString(locale(), { maximumFractionDigits: bytes < 1024 ** 3 ? 2 : 1 }) });
/** Whole days left, rounded up: the last day counts as one. */
export const daysLeft = (iso: string, now = Date.now()) => Math.max(0, Math.ceil((Date.parse(iso) - now) / 86_400_000));
