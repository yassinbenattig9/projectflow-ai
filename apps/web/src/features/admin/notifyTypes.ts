import { t } from "../../lib/prefs";

/**
 * Every notification type the database emits (public.notify / notify_leads calls in supabase/migrations).
 * notifyTypes.test.ts fails when a migration adds a type that isn't listed here: add one line.
 * `who`: everyone, support staff only, or managers and admins only.
 */
export type Audience = "all" | "staff" | "lead";
export interface NotifyType { type: string; area: () => string; label: () => string; hint: () => string; who: Audience;
  /** Emailed unless the person chooses otherwise: must match notify_email_default() in 20261224000350_mail.sql (tested). */
  email?: true }

const tickets = () => t("Tickets"), projects = () => t("Projects"), tasks = () => t("Tasks"),
  time = () => t("Time"), leave = () => t("Leave"), members = () => t("Members");

export const NOTIFY_TYPES: NotifyType[] = [
  { type: "ticket_created", area: tickets, who: "all", label: () => t("Request received"), hint: () => t("When a ticket you opened is registered.") },
  { type: "ticket_status", area: tickets, who: "all", label: () => t("Status changes"), hint: () => t("When a ticket you opened or own moves on.") },
  { type: "ticket_comment", area: tickets, who: "all", label: () => t("Replies"), hint: () => t("New replies on your tickets."), email: true },
  { type: "ticket_assigned", area: tickets, who: "staff", label: () => t("New assignment"), hint: () => t("When a ticket is routed to you."), email: true },
  { type: "ticket_mention", area: tickets, who: "all", label: () => t("Mentions##ticket"), hint: () => t("When someone mentions you on a ticket."), email: true },
  { type: "ticket_watch", area: tickets, who: "all", label: () => t("Tickets you follow"), hint: () => t("Replies, notes and resolution on tickets you follow.") },
  { type: "ticket_escalated", area: tickets, who: "lead", label: () => t("Escalations"), hint: () => t("SLA breaches and tickets nobody can take.") },
  { type: "project_review", area: projects, who: "lead", label: () => t("Projects to review"), hint: () => t("When a plan is sent for approval.") },
  { type: "project_approved", area: projects, who: "all", label: () => t("Project approved"), hint: () => t("When one of your projects is approved.") },
  { type: "project_decision", area: projects, who: "all", label: () => t("Project decisions"), hint: () => t("Rejections and change requests on your projects.") },
  { type: "project_status", area: projects, who: "all", label: () => t("Project progress"), hint: () => t("When a project you own changes status.") },
  { type: "task_assigned", area: tasks, who: "all", label: () => t("Task assigned"), hint: () => t("When someone puts you on a task."), email: true },
  { type: "task_mention", area: tasks, who: "all", label: () => t("Mentions"), hint: () => t("When someone mentions you in a task comment."), email: true },
  { type: "timer_auto_stopped", area: time, who: "all", label: () => t("Timer stopped automatically"), hint: () => t("When a timer left running for 10 hours is stopped for you.") },
  { type: "timesheet_submitted", area: time, who: "lead", label: () => t("Timesheets to review"), hint: () => t("When someone submits a week for approval.") },
  { type: "timesheet_decision", area: time, who: "all", label: () => t("Timesheet decisions"), hint: () => t("When your week is approved or returned.") },
  { type: "leave_requested", area: leave, who: "lead", label: () => t("Leave requests"), hint: () => t("When someone asks for time off.") },
  { type: "leave_decision", area: leave, who: "all", label: () => t("Leave decisions"), hint: () => t("When your time off is approved or declined.") },
  { type: "automation", area: () => t("Automations"), who: "all", label: () => t("Automations"), hint: () => t("When an automation notifies you.") },
  { type: "email_intake", area: tickets, who: "all", label: () => t("Requests by email"), hint: () => t("When your email becomes a ticket, and for leads, emails to review.") },
  { type: "approval_requested", area: () => t("Approvals"), who: "all", label: () => t("Approvals to give"), hint: () => t("When a ticket waits for your approval."), email: true },
  { type: "approval_decided", area: () => t("Approvals"), who: "all", label: () => t("Approval decisions"), hint: () => t("When an approval on your ticket is granted or rejected.") },
  { type: "member_joined", area: members, who: "lead", label: () => t("Invitation accepted"), hint: () => t("When someone you invited joins.") },
  { type: "workspace_deletion", area: () => t("Workspace"), who: "lead", label: () => t("Workspace deletion"), hint: () => t("For admins, when the workspace is scheduled for deletion or restored.") },
  { type: "billing", area: () => t("Plan and usage"), who: "lead", label: () => t("Plan and limits"), hint: () => t("For admins: payment problems, plan changes and limits about to be reached.") },
  { type: "webhook_disabled", area: () => t("Integrations"), who: "lead", label: () => t("Webhook switched off"), hint: () => t("For admins, when a webhook stops after a day without a single delivery.") },
];

export const visibleTo = (x: NotifyType, me: { isStaff: boolean; isLead: boolean }) =>
  x.who === "all" || (x.who === "staff" && me.isStaff) || (x.who === "lead" && me.isLead);

/** The types a viewer can tune, grouped by area in list order. */
export function groupedFor(me: { isStaff: boolean; isLead: boolean }) {
  const groups = new Map<string, NotifyType[]>();
  for (const x of NOTIFY_TYPES.filter((y) => visibleTo(y, me))) groups.set(x.area(), [...(groups.get(x.area()) ?? []), x]);
  return [...groups];
}
