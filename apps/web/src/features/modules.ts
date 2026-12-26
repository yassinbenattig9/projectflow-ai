import { t } from "../lib/prefs";

/** What a super admin can switch off for one company (organizations.modules_off, migration 20261225000100). Tickets, tasks and projects are always on. */
export const MODULES = [
  { key: "kb", label: () => t("Knowledge base"), hint: () => t("Articles, and the ones public on the portal.") },
  { key: "time", label: () => t("Time and leave"), hint: () => t("Timers, timesheets, leave requests.") },
  { key: "reports", label: () => t("Reports"), hint: () => t("Reports and saved views.") },
  { key: "portal", label: () => t("Customer portal"), hint: () => t("The public page and the website widget.") },
  { key: "automations", label: () => t("Automations"), hint: () => t("Rules stop, except SLA alerts.") },
  { key: "ai", label: () => t("AI"), hint: () => t("Copilot, autopilot and drafts. Nothing is sent to the AI provider.") },
  { key: "email", label: () => t("Email intake"), hint: () => t("No new tickets by email. Replies on existing tickets still arrive.") },
  { key: "integrations", label: () => t("API and webhooks"), hint: () => t("API keys stop working; webhooks, Slack and Teams go quiet.") },
  { key: "import", label: () => t("Import"), hint: () => t("From CSV, Trello or Jira.") },
] as const;
export type ModuleKey = (typeof MODULES)[number]["key"];

/** Postgres refuses the data by itself; this keeps the screens honest. */
export const hasModule = (me: { modulesOff?: string[] }, key?: ModuleKey) => !key || !me.modulesOff?.includes(key);
