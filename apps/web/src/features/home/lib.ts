import type { Ticket } from "../../lib/types";
import type { WorkTask } from "../work/data";
import { bucketOf, isoDay } from "../work/lib";

export type Later = "today" | "week" | "later" | "none" | "waiting";
export const LATER: Later[] = ["today", "week", "later", "none", "waiting"];
export type Item = { due: string | null } & ({ ticket: Ticket } | { task: WorkTask });

/**
 * What follows "Needs you": my open tickets and tasks by due date, without what is already up there
 * (late tickets, tickets due today, overdue tasks). A ticket that waits for its requester has its own group, late or not.
 */
export function comingUp(tickets: Ticket[], tasks: WorkTask[], today: string): Map<Later, Item[]> {
  const g = new Map<Later, Item[]>(LATER.map((b) => [b, []]));
  for (const ticket of tickets) {
    const due = ticket.resolution_due ? isoDay(new Date(ticket.resolution_due)) : null;
    if (ticket.status === "pending_user") { g.get("waiting")!.push({ due, ticket }); continue; }
    const b = bucketOf(due, today);
    if (b !== "overdue" && b !== "today") g.get(b)!.push({ due, ticket });
  }
  for (const task of tasks) {
    const b = bucketOf(task.due_date, today);
    if (task.status !== "done" && b !== "overdue") g.get(b)!.push({ due: task.due_date, task });
  }
  for (const list of g.values()) list.sort((a, b) => (a.due ?? "").localeCompare(b.due ?? ""));
  return g;
}
