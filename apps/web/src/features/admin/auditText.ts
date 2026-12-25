import { PRIORITY } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import type { Priority, Role } from "../../lib/types";

export interface Entry {
  id: number; actor_id: string | null; action: string; entity: string; entity_id: string | null;
  before: Record<string, unknown> | null; after: Record<string, unknown> | null; created_at: string;
}
type Row = Record<string, unknown>;
type NameOf = (id: unknown) => string | null;

/**
 * What the audit view knows about each kind of record. `tables` are the `entity` values that map to it: audit_row()
 * writes the table name, a feature may write a short name directly. Anything unlisted still renders (see entityOf).
 */
interface Kind { key: string; tables: string[]; label: () => string; noun: () => string; subject: (row: Row, ids: string[], nameOf: NameOf) => string }
const title = (row: Row) => String(row.title ?? row.name ?? "");
const day = (v: unknown) => (v ? new Date(String(v)).toLocaleDateString(locale(), { day: "numeric", month: "short" }) : "");
const who = (nameOf: NameOf, id: unknown) => nameOf(id) ?? t("former member");

export const KINDS: Kind[] = [
  { key: "memberships", tables: ["memberships"], label: () => t("Members"), noun: () => t("member"), subject: (_r, [a], n) => who(n, a) },
  { key: "invitations", tables: ["invitations"], label: () => t("Invitations"), noun: () => t("invitation"), subject: (r) => String(r.email ?? "") },
  { key: "teams", tables: ["teams", "team_members"], label: () => t("Teams"), noun: () => t("team"),
    subject: (r, [a, b], n) => (r.name ? title(r) : t("{name} in {team}", { name: who(n, b), team: n(a) ?? t("a removed team") })) },
  { key: "user_skills", tables: ["user_skills"], label: () => t("Skills"), noun: () => t("skill"),
    subject: (_r, [a, b], n) => t("{name} on {type}", { name: who(n, a), type: n(b) ?? t("a removed type") }) },
  { key: "catalog", tables: ["applications", "intervention_types"], label: () => t("Service catalog"), noun: () => t("catalog entry"), subject: title },
  { key: "sla_policies", tables: ["sla_policies"], label: () => t("SLA policies"), noun: () => t("SLA policy"),
    subject: (_r, [a]) => PRIORITY[a as Priority]?.label ?? a ?? "" },
  { key: "organizations", tables: ["organizations"], label: () => t("Organization"), noun: () => t("organization settings"), subject: title },
  { key: "projects", tables: ["project", "projects", "project_members", "milestones"], label: () => t("Projects"), noun: () => t("project"), subject: title },
  { key: "tasks", tables: ["task", "tasks"], label: () => t("Tasks"), noun: () => t("task"), subject: title },
  { key: "sprints", tables: ["sprints"], label: () => t("Sprints"), noun: () => t("sprint##audit"), subject: title },
  { key: "project_templates", tables: ["project_templates"], label: () => t("Project templates"), noun: () => t("project template"), subject: title },
  { key: "task_views", tables: ["task_views"], label: () => t("Saved views"), noun: () => t("saved view"), subject: title },
  { key: "timesheets", tables: ["timesheet", "timesheet_weeks", "time_entries"], label: () => t("Timesheets"), noun: () => t("timesheet"),
    subject: (r, _ids, n) => t("{name}, week of {date}", { name: who(n, r.user_id), date: day(r.week_start ?? r.work_date) }) },
  { key: "leave", tables: ["leave", "leave_requests"], label: () => t("Leave"), noun: () => t("leave request"),
    subject: (r, _ids, n) => t("{name}, {from} → {to}", { name: who(n, r.user_id), from: day(r.starts_on), to: day(r.ends_on) }) },
  { key: "kb", tables: ["kb_article", "kb_articles", "kb_categories"], label: () => t("Knowledge base"), noun: () => t("article"), subject: title },
  { key: "files", tables: ["attachments"], label: () => t("Files"), noun: () => t("file"), subject: (r) => String(r.filename ?? "") },
  { key: "docs", tables: ["project_docs"], label: () => t("Project docs"), noun: () => t("project doc"), subject: title },
  { key: "calendar", tables: ["holidays", "time_categories"], label: () => t("Work calendar"), noun: () => t("calendar entry"),
    subject: (r) => [title(r), day(r.day)].filter(Boolean).join(", ") },
  { key: "approvals", tables: ["ticket_approvals"], label: () => t("Approvals"), noun: () => t("approval"), subject: (r, _ids, n) => who(n, r.approver_id) },
  { key: "fields", tables: ["field_defs"], label: () => t("Request fields"), noun: () => t("request field"), subject: (r) => String(r.label ?? "") },
  { key: "automations", tables: ["automation_rules"], label: () => t("Automations"), noun: () => t("automation rule"), subject: title },
  { key: "ticket_statuses", tables: ["ticket_statuses"], label: () => t("Ticket statuses"), noun: () => t("ticket status"), subject: (r) => String(r.name || r.core || "") },
  { key: "canned_replies", tables: ["canned_replies"], label: () => t("Canned replies"), noun: () => t("canned reply"), subject: title },
  { key: "ticket_links", tables: ["ticket_links", "ticket_watchers"], label: () => t("Ticket links and followers"), noun: () => t("ticket link or follower"), subject: (r, _ids, n) => n(r.user_id) ?? String(r.kind ?? "") },
  { key: "contacts", tables: ["contacts"], label: () => t("Customers"), noun: () => t("customer"), subject: (r) => String(r.full_name || r.email || "") },
  { key: "portal", tables: ["portal_settings"], label: () => t("Customer portal"), noun: () => t("portal settings"), subject: (r) => String(r.slug ?? "") },
  { key: "exports", tables: ["workspace_export"], label: () => t("Exports"), noun: () => t("workspace export"), subject: () => "" },
  { key: "imports", tables: ["imports"], label: () => t("Imports"), noun: () => t("import"), subject: (r) => String(r.file_name ?? "") },
  { key: "billing", tables: ["subscriptions", "billing_requests"], label: () => t("Plan & usage"), noun: () => t("plan"), subject: (r) => String(r.plan ?? "") },
  { key: "api_keys", tables: ["api_keys"], label: () => t("API keys"), noun: () => t("API key"), subject: title },
  { key: "blocked-mail", tables: ["mail_suppressions"], label: () => t("Blocked addresses"), noun: () => t("blocked address"), subject: (r) => String(r.email ?? "") },
  { key: "webhooks", tables: ["webhook_endpoints"], label: () => t("Webhooks"), noun: () => t("webhook"), subject: title },
  { key: "security", tables: ["security", "security_settings", "workspace_domains"], label: () => t("Sign-in and security"), noun: () => t("security settings"), subject: (r) => String(r.domain ?? "") },
];

const humanize = (s: string) => s.replace(/_/g, " ");
const singular = (table: string) => humanize(table.replace(/^public\./, "").replace(/ies$/, "y").replace(/s$/, ""));
/** The kind for an entity value; unknown entities get a generic kind named after the table. */
export function entityOf(entity: string): Kind {
  return KINDS.find((k) => k.tables.includes(entity)) ?? {
    key: entity, tables: [entity], label: () => singular(entity), noun: () => singular(entity),
    subject: (r) => String(r.title ?? r.name ?? r.email ?? ""),
  };
}

const ACTIONS: Record<string, () => string> = { insert: () => t("added"), update: () => t("changed"), delete: () => t("removed") };
export const actionText = (a: string) => ACTIONS[a]?.() ?? humanize(a);

const FIELDS: Record<string, () => string> = {
  role: () => t("role"), capacity_points: () => t("capacity"), manager_id: () => t("manager"), level: () => t("level"), name: () => t("name"),
  title: () => t("title"), status: () => t("status"), color: () => t("colour"), is_active: () => t("active"),
  default_minutes: () => t("default estimate"), required_level: () => t("required level"), application_id: () => t("application"),
  first_response_minutes: () => t("first response (min)"), resolution_minutes: () => t("resolution (min)"), lead_id: () => t("lead"),
  email: () => t("email"), revoked_at: () => t("revoked"), accepted_at: () => t("accepted"), timezone: () => t("time zone"),
  work_start: () => t("opens at"), work_end: () => t("closes at"), work_days: () => t("working days"), default_capacity: () => t("default capacity"),
  expires_at: () => t("expires"), priority: () => t("priority"), due_date: () => t("due date"), starts_on: () => t("from"), ends_on: () => t("to"),
  decision_comment: () => t("comment"), comment: () => t("comment"), minutes: () => t("minutes"), owner_id: () => t("owner"),
};
/** Status values other features store, as words people read. Unknown ones are shown with spaces instead of underscores. */
const STATUS: Record<string, () => string> = {
  draft: () => t("draft"), pending: () => t("pending"), submitted: () => t("submitted"), approved: () => t("approved"),
  rejected: () => t("rejected"), declined: () => t("declined"), returned: () => t("returned"), cancelled: () => t("cancelled"),
  todo: () => t("to do"), in_progress: () => t("in progress"), in_review: () => t("in review"), blocked: () => t("blocked"),
  done: () => t("done"), published: () => t("published"), archived: () => t("archived"),
};
const ORDER = Object.keys(FIELDS);
// ids, bookkeeping and long bodies say nothing useful in a one-line diff
const QUIET = /^(id|org_id|user_id|team_id|intervention_type_id|task_id|project_id|created_at|updated_at|created_by|invited_by|accepted_by|slug|rank|body|content|description|search|ai_.*|.*_seq)$/;

/** Changed fields as readable label/from/to triples (from is null on insert, to is null on delete). */
export function details(e: Entry, nameOf: NameOf) {
  const before = e.before ?? {}, after = e.after ?? {};
  const show = (k: string, v: unknown) => {
    if (v == null || v === "") return "—";
    if (k === "role") return String(t(String(v) as Role));
    if (typeof v === "boolean") return v ? t("yes") : t("no");
    if (k.endsWith("_id")) return nameOf(v) ?? "…";
    if (k === "status") return STATUS[String(v)]?.() ?? humanize(String(v));
    if (/_on$|^due_date$|^week_start$|^work_date$/.test(k)) return day(v);
    if (k.endsWith("_at")) return new Date(String(v)).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" });
    const s = Array.isArray(v) ? v.join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v);
    return s.length > 80 ? `${s.slice(0, 79)}…` : s;
  };
  const rank = (k: string) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length);
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => !QUIET.test(k)).sort((a, b) => rank(a) - rank(b));
  const changed = e.action === "update" ? keys.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    : keys.filter((k) => k in FIELDS && (e.after ?? e.before)![k] != null);
  return changed.map((k) => ({
    k, label: FIELDS[k]?.() ?? humanize(k),
    from: e.action === "insert" ? null : show(k, before[k]),
    to: e.action === "delete" ? null : show(k, after[k]),
  }));
}

export function subject(e: Entry, nameOf: NameOf) {
  return entityOf(e.entity).subject(e.after ?? e.before ?? {}, (e.entity_id ?? "").split(":"), nameOf);
}
