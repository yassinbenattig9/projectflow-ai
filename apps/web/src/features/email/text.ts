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
