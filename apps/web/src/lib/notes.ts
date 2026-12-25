import { STATUS, ticketRef } from "./data";
import { t } from "./prefs";
import type { TicketStatus } from "./types";

/**
 * Notifications are stored in English by the database triggers. These patterns turn a stored line back into its
 * template + values, so it renders in the reader's language. {ref} = TCK number, {status} = ticket/project status.
 * shortcut: pattern-matching stored text; move to type + params columns when notifications get richer.
 */
const PATTERNS = [
  "Ticket {ref} received", "New ticket {ref}", "{ref} is now {status}", "New reply on {ref}", "New note on {ref}", "Requester replied on {ref}",
  "Escalation: {ref}", "{ref} was handed back", "Project approved: {x}", "Project to review: {x}", "Project {status}: {x}",
  "Assigned to you: {x}", "{x} mentioned you on {y}", "Timesheet approved", "Timesheet returned", "Timesheet to review: {x}",
  "Automation: {x}", "Leave approved", "Leave declined", "Timer stopped after 10 hours", "Check the entry of {x} and correct its duration if needed", "Leave request: {x}", "{x} joined as {role}",
  "{x} tasks created", "Week of {x}", "Week of {x}: {y}", "No other qualified engineer is free: assign it by hand",
  "Urgent ticket still unassigned", "Resolution SLA breached",
  "Your email became {ref}", "Ticket from email: {ref}", "Email to review: {x}", "Unusually many emails received", "Some wait in Settings, Email. None is lost.",
  "Approval needed: {ref}", "Approval granted on {ref}", "All approvals granted on {ref}", "Approval rejected on {ref}",
  "Approval withdrawn on {ref}", "Approver changed on {ref}", "You now own the project: {x}",
  "Workspace scheduled for deletion: {x}", "Any admin can restore it for 14 days", "Workspace restored: {x}",
  "Webhook switched off: {x}", "Nothing got through for a day. Check the address, then switch it on again.",
  "AI actions used up for this month",
  "AI actions: 80% used this month",
  "Automation runs used up for this month",
  "Automation runs: 80% used this month",
  "AI is paused until next month. Everything still works by hand.",
  "{x} of {y} used. AI pauses at the limit; there is never an extra charge.",
  "Rules are paused until next month, except SLA rules. Core notifications are not affected.",
  "{x} of {y} used. At the limit rules pause, except SLA rules.",
  "Payment failed: update your card",
  "Your plan keeps working for 14 days while you fix it.",
  "Your workspace is on the {x} plan",
  "Nothing was deleted. Limits apply to what you add from now on.",
  "Seats: {x}",
  "Workspace scheduled for deletion: {x}",
  "Any admin can restore it for 14 days",
  "Workspace restored: {x}",
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const compiled = PATTERNS.map((p) => {
  const names: string[] = [];
  const re = escape(p).replace(/\\\{(\w+)\\\}/g, (_, n: string) => {
    names.push(n);
    return n === "ref" ? "TCK-(\\d+)" : "(.+?)";
  });
  return { p, names, re: new RegExp(`^${re}$`, "s") };
});

const PROJECT_STATUS: Record<string, string> = {
  rejected: "rejected", "changes requested": "changes requested", "on hold": "on hold", "in progress": "in progress",
  done: "done", cancelled: "cancelled", approved: "approved",
};

export function localizeNote(text: string | null | undefined): string {
  if (!text) return "";
  for (const { p, names, re } of compiled) {
    const m = re.exec(text);
    if (!m) continue;
    const vars: Record<string, string> = {};
    names.forEach((n, i) => {
      const v = m[i + 1]!;
      if (n === "ref") vars.ref = ticketRef(Number(v));
      else if (n === "status") vars.status = (STATUS[v.replace(/ /g, "_") as TicketStatus]?.label ?? t(PROJECT_STATUS[v] ?? v)).toLowerCase();
      else if (n === "role") vars.role = t(v);
      else vars[n] = v;
    });
    return t(p, vars);
  }
  return text;
}
