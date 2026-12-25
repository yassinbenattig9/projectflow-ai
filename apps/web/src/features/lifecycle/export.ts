import { toCsv } from "../time/lib";
import { Zip } from "./zip";

type Row = Record<string, unknown>;
export interface Page { rows: Row[]; next: string | null }

/** Everything export_page() serves (a DB test reads the same list). People and contacts first: later CSV files show their names. */
export const TABLES = ["organizations", "memberships", "contacts", "tickets", "ticket_comments", "ticket_events", "ticket_approvals", "ticket_field_values",
  "field_defs", "applications", "intervention_types", "sla_policies", "user_skills", "projects", "project_members", "milestones", "project_docs",
  "project_doc_versions", "tasks", "task_assignees", "task_comments", "task_events", "task_checklist_items", "task_dependencies", "labels", "task_labels",
  "time_entries", "time_categories", "timesheet_weeks", "leave_requests", "holidays", "kb_categories", "kb_articles", "kb_article_versions", "teams",
  "team_members", "invitations", "automation_rules", "report_views", "email_messages", "attachments", "audit_log",
  "sprints", "sprint_events", "task_repeats", "task_baselines", "task_views", "task_view_defaults", "project_templates", "ticket_statuses", "ticket_watchers", "ticket_labels", "ticket_links", "canned_replies", "ticket_views"];
/** Also written as CSV, for spreadsheets. */
export const CSV: Record<string, string> = {
  memberships: "members", contacts: "contacts", tickets: "tickets", ticket_comments: "comments", projects: "projects", tasks: "tasks",
  time_entries: "time", kb_articles: "knowledge-base", attachments: "attachments", audit_log: "audit-log",
};
const PEOPLE = new Set(["user_id", "requester_id", "assignee_id", "author_id", "owner_id", "approver_id", "actor_id", "created_by", "updated_by", "uploaded_by", "contact_id"]);

/** Rows as CSV lines; a "…_name" column follows each reference to a person. */
export function csvRows(rows: Row[], names: Map<string, string>, header: boolean): string {
  const cols = Object.keys(rows[0]!);
  const cell = (v: unknown) => (v == null || typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v ?? null : JSON.stringify(v));
  const lines = rows.map((r) => cols.flatMap((c) => (PEOPLE.has(c) ? [cell(r[c]), names.get(String(r[c])) ?? null] : [cell(r[c])])));
  return (header ? "\uFEFF" + toCsv([cols.flatMap((c) => (PEOPLE.has(c) ? [c, `${c.replace(/_(id|by)$/, (m) => (m === "_by" ? m : ""))}_name`] : [c]))]) + "\r\n" : "") + toCsv(lines) + "\r\n";
}

/** Reads every table page by page into one ZIP. `sign` adds download links to a page of attachments. */
export async function exportWorkspace(page: (table: string, after: string | null) => Promise<Page>,
  sign: (paths: string[]) => Promise<(string | null)[]>, onTable: (done: number) => void, tables = TABLES): Promise<Blob> {
  const zip = new Zip();
  const names = new Map<string, string>();
  for (const [i, table] of tables.entries()) {
    onTable(i);
    let after: string | null = null, first = true;
    do {
      const { rows, next }: Page = await page(table, after);
      if (table === "attachments" && rows.length) {
        const links = await sign(rows.map((r) => String(r.storage_path)));
        rows.forEach((r, n) => { r.download_link = links[n] ?? null; });
      }
      if (table === "memberships" || table === "contacts") for (const r of rows) names.set(String(r.user_id ?? r.id), String(r.full_name || r.email || ""));
      zip.append(`json/${table}.json`, (first ? "[\n" : rows.length ? ",\n" : "") + rows.map((r) => JSON.stringify(r)).join(",\n"));
      if (CSV[table] && rows.length) zip.append(`csv/${CSV[table]}.csv`, csvRows(rows, names, first));
      first = false;
      after = next;
    } while (after);
    zip.append(`json/${table}.json`, "\n]\n");
  }
  return zip.blob();
}
