import { t } from "../../lib/prefs";

export type RunResult = Record<"created" | "needs_review" | "ignored" | "commented" | "duplicate" | "failed", number> & { error: string | null };

/** "Check now" outcome in one line: new = processed this run (not already known), filed = tickets + comments. */
export function checkSummary(r: RunResult): string {
  const n = r.created + r.commented + r.needs_review + r.ignored;
  const line = n ? t("{n} new, {filed} filed, {review} to review", { n, filed: r.created + r.commented, review: r.needs_review }) : t("No new email");
  return r.failed ? `${line} · ${t("{n} could not be read", { n: r.failed })}` : line;
}

const REPLY_FAILED = "Could not add the reply to the ticket: ";
/** Stored reasons: fixed strings are translated; the one with a database error keeps the error as is. */
export const reasonText = (reason: string) =>
  reason.startsWith(REPLY_FAILED) ? t("Could not add the reply to the ticket: {error}", { error: reason.slice(REPLY_FAILED.length) }) : t(reason);

/** Mail that waits because too much came at once, one line per sender: `id` is any of them (mail_inbound_release takes them all). */
export function waitingBySender<T extends { id: string; from_email: string; status: string; last_error: string | null }>(rows: T[]) {
  const by = new Map<string, { id: string; email: string; n: number; held: boolean; reason: string | null }>();
  for (const r of rows) {
    const x = by.get(r.from_email) ?? { id: r.id, email: r.from_email, n: 0, held: false, reason: r.last_error };
    x.n++;
    if (r.status === "held") { x.held = true; x.reason = r.last_error; }
    by.set(r.from_email, x);
  }
  return [...by.values()];
}

/** mail_outbox.status in words. */
export function mailState(status: string): { label: string; bad: boolean } {
  switch (status) {
    case "queued": return { label: t("Email waiting to leave"), bad: false };
    case "sent": return { label: t("Email sent"), bad: false };
    case "delivered": return { label: t("Email delivered"), bad: false };
    case "bounced": return { label: t("Email refused by the recipient's server"), bad: true };
    case "complained": return { label: t("Reported as spam"), bad: true };
    case "suppressed": return { label: t("Email not sent: this address refused one before"), bad: true };
    case "skipped": return { label: t("Email not sent: too many in a short time"), bad: true };
    case "disabled": return { label: t("Email not sent: email is not set up"), bad: true };
    default: return { label: t("Email could not be sent"), bad: true };
  }
}
/** English keys; the page translates them. */
export const TEMPLATE_LABEL: Record<string, string> = {
  invitation: "Invitation", ticket_received: "Request received", ticket_reply: "Reply", ticket_resolved: "Request resolved", ticket_assigned: "New assignment",
  mention: "Mention", approval_requested: "Approval to give", sla_at_risk: "Deadline at risk", digest: "Summary", notification: "Notification", trial_ending: "End of trial",
};
const JOBS: Record<string, () => string> = {
  "mail-inbound": () => t("Reading mail sent to your address"), notifications: () => t("Preparing notification emails"), mail: () => t("Sending emails"),
  webhooks: () => t("Delivering webhooks"), "mailbox-replies": () => t("Replies through the connected mailbox"), "mailbox-intake": () => t("Reading the connected mailbox"),
  autopilot: () => t("Automatic answers"), "storage-gc": () => t("Removing orphaned files"), purge: () => t("Erasing deleted data"), "mail-cleanup": () => t("Clearing old email records"),
  "recurring-tasks": () => t("Creating repeating tasks"), "trial-reminders": () => t("Reminding that a trial ends"),
};
export const jobLabel = (job: string) => JOBS[job]?.() ?? job;
/** What to worry about, if anything. "Started" with no end for 10 minutes means the server was stopped in the middle. */
export function jobProblem(j: { ok: boolean; failures: number; started_at: string | null; finished_at: string | null }, now = Date.now()): string | null {
  if (!j.ok) return j.failures > 1 ? t("failed {n} times in a row", { n: j.failures }) : t("the last run failed");
  if (j.started_at && now - Date.parse(j.started_at) > 600_000 && (!j.finished_at || j.finished_at < j.started_at)) return t("the last run was interrupted");
  return null;
}
