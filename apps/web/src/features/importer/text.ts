/** Codes from parse.ts and reasons from the database, as sentences in the reader's language. */
import { t } from "../../lib/prefs";
import { errorText } from "../../lib/supabase";
import type { Msg } from "./parse";

export function loadError(code: string): string {
  if (code === "not_json") return t("This file is not JSON. In Trello, open the board menu, choose Print, export, and share, then Export as JSON.");
  if (code === "not_trello") return t("This JSON file is not a Trello board export. Export the board itself as JSON and try again.");
  if (code === "empty") return t("This file has no rows. Check that the first line holds the column names and export again.");
  if (code === "too_many_rows") return t("This file has more than 10,000 rows. Split it (by date or by project) and import the parts one after the other.");
  return t("This file couldn't be read. Export it again and retry.");
}

export function problemText(p: Msg): string {
  const line = p.n ?? 0, value = p.x ?? "";
  if (p.code === "trello_action_cap") return t("Trello puts only the 1,000 latest actions in an export, so older comments are missing from this file. Cards with missing comments are listed in the report.");
  if (p.code === "trello_custom_fields") return t("This board has custom fields. They are not imported.");
  if (p.code === "bad_date") return t("Line {line}: the date “{value}” is not understood; the import date is used instead.", { line, value });
  if (p.code === "duplicate_id") return t("Line {line}: the ID “{value}” appears twice; both rows are imported.", { line, value });
  if (p.code === "bad_email") return t("Line {line}: “{value}” is not an email address; this contact will be skipped.", { line, value });
  return t("Line {line}: no title, or shorter than 3 characters; this row will be skipped.", { line });
}

/** "Not carried over" lines stored with each item. Server notes are already sentences. */
export function noteText(note: string): string {
  const i = note.indexOf(":");
  const code = i < 0 ? note : note.slice(0, i), x = i < 0 ? "" : note.slice(i + 1);
  if (code === "long_title") return t("Title over 200 characters: shortened, full text kept in the description");
  if (code === "long_description") return t("Very long description: the end continues in comments");
  if (code === "long_label") return t("Label shortened to 40 characters: {value}", { value: x });
  if (code === "long_checklist") return t("Checklist line shortened to 300 characters: {value}", { value: x });
  if (code === "attachment") return t("Attachment not copied: {value}", { value: x });
  if (code === "missing_comments") return t("Comments missing from the export file: {value}", { value: x });
  if (code === "column") return t("Column not imported: {value}", { value: x });
  if (code === "bad_date") return t("Date not understood: {value}", { value: x });
  if (code === "start_after_due") return t("Start date after the due date, not kept: {value}", { value: x });
  if (note.startsWith("Assignee not in this workspace: ")) return t("Assignee not in this workspace: {name}", { name: x.trim() });
  if (note.startsWith("Requester has no member account or email, name kept in the description: ")) return t("Requester has no account or email, name kept in the description: {name}", { name: x.trim() });
  return note;
}

export const reasonText = (reason: string | null) => (reason ? errorText({ message: reason }) : "");

export function entityLabel(e: string): string {
  if (e === "project") return t("Project");
  if (e === "ticket") return t("Ticket");
  if (e === "task") return t("Task");
  if (e === "contact") return t("Contact");
  if (e === "label") return t("Label");
  if (e === "checklist") return t("Checklist line");
  return t("Comment");
}
export function outcomeLabel(o: string): string {
  return o === "imported" ? t("Imported") : o === "updated" ? t("Updated") : t("Skipped");
}
export function valueLabel(v: string): string {
  const labels: Record<string, () => string> = {
    new: () => t("New"), assigned: () => t("Assigned"), in_progress: () => t("In progress"), pending_user: () => t("Waiting on requester"),
    resolved: () => t("Resolved"), closed: () => t("Closed"), cancelled: () => t("Cancelled"), todo: () => t("To do"), blocked: () => t("Blocked"), done: () => t("Done"),
    low: () => t("Low"), normal: () => t("Normal"), high: () => t("High"), critical: () => t("Critical"),
  };
  return labels[v]?.() ?? v;
}
