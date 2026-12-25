import { t } from "../../lib/prefs";

/** What the user has open, read from the URL: sent with each message so "this ticket" means something. */
export interface PageContext { ticketId?: string; taskId?: string; projectId?: string; page?: "my-work" }
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

export function contextFrom(pathname: string, search: string): PageContext {
  const task = new URLSearchParams(search).get("task");
  if (task && new RegExp(`^${UUID}$`, "i").test(task)) return { taskId: task };
  const ticket = pathname.match(new RegExp(`^/app/tickets/(${UUID})`, "i"))?.[1];
  if (ticket) return { ticketId: ticket };
  const project = pathname.match(new RegExp(`^/app/projects/(${UUID})`, "i"))?.[1];
  if (project) return { projectId: project };
  if (/^\/app(\/my-work)?\/?$/.test(pathname)) return { page: "my-work" };
  return {};
}

export interface QuickAction { label: string; prompt: string }

/** Suggested questions for the page: ticket, task, project, My work, or anywhere else. */
export function quickActions(c: PageContext, isStaff: boolean): QuickAction[] {
  if (c.ticketId) return [
    { label: t("Summarize"), prompt: t("Summarize this ticket: what happened, what has been done, and where it stands.") },
    isStaff
      ? { label: t("Draft a reply"), prompt: t("Draft a reply to the requester on this ticket.") }
      : { label: t("Draft a follow-up"), prompt: t("Draft a short follow-up message on this ticket.") },
    { label: t("Suggest next step"), prompt: t("What should the next step on this ticket be, and why?") },
  ];
  if (c.taskId) return [
    { label: t("Summarize"), prompt: t("Summarize this task and where it stands.") },
    { label: t("Suggest next step"), prompt: t("What should the next step on this task be?") },
  ];
  if (c.projectId) return [
    { label: t("What's at risk?"), prompt: t("What's at risk on this project? Look at overdue and blocked tasks and milestones.") },
    { label: t("Status update"), prompt: t("Write a short status update for this project.") },
  ];
  if (c.page === "my-work") return [{ label: t("Plan my day"), prompt: t("Plan my day: what should I work on first, given my tickets, tasks and due dates?") }];
  return [
    { label: t("Plan my day"), prompt: t("Plan my day: what should I work on first, given my tickets, tasks and due dates?") },
    ...(isStaff ? [
      { label: t("Projects at risk"), prompt: t("Which projects are at risk right now, and why?") },
      { label: t("Time this week"), prompt: t("How much time have I logged this week, and on what?") },
    ] : [{ label: t("My open requests"), prompt: t("Where do my open requests stand?") }]),
  ];
}
