import { t } from "../../lib/prefs";

// The lists of apps/api/src/lib/openapi.ts, for the forms (developers.test.ts keeps them equal).
export const RESOURCES: { id: string; label: () => string; write: boolean }[] = [
  { id: "tickets", label: () => t("Tickets"), write: true },
  { id: "tasks", label: () => t("Tasks"), write: true },
  { id: "projects", label: () => t("Projects"), write: true },
  { id: "contacts", label: () => t("Contacts"), write: true },
  { id: "people", label: () => t("People"), write: false },
  { id: "time", label: () => t("Time entries"), write: false },
];
export const EVENTS: Record<string, () => string> = {
  "ticket.created": () => t("A ticket was opened"),
  "ticket.updated": () => t("Any field of a ticket changed"),
  "ticket.resolved": () => t("A ticket was resolved (ticket.updated is sent too)"),
  "ticket.commented": () => t("Someone replied. Internal notes only if the webhook asks for them"),
  "task.created": () => t("A task was added"),
  "task.updated": () => t("Any field of a task changed, assignees included"),
  "task.completed": () => t("A task was finished (task.updated is sent too)"),
  "project.status_changed": () => t("A project moved to another status"),
  "approval.requested": () => t("Someone was asked to approve a ticket"),
  "approval.decided": () => t("An approver decided"),
};

/** Why a delivery failed. Our own messages are translated, the rest (TLS, DNS) is shown as it came. */
export function deliveryError(e: string) {
  const status = e.match(/^The receiver answered (\d+)$/), wait = e.match(/^No answer within (\d+) seconds$/);
  return status ? t("The receiver answered {status}", { status: status[1]! }) : wait ? t("No answer within {n} seconds", { n: wait[1]! }) : t(e);
}

export type Schema = { $ref?: string; type?: string | string[]; format?: string; enum?: unknown[]; const?: unknown; items?: Schema; anyOf?: Schema[]; properties?: Record<string, Schema>; required?: string[]; description?: string };
/** A JSON Schema type in a few words: "uuid or null", "Ticket[]", "low | normal". */
export function typeOf(s: Schema): string {
  if (s.$ref) return s.$ref.split("/").pop()!;
  if (s.anyOf) return s.anyOf.map(typeOf).join(` ${t("or")} `);
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.join(" | ");
  if (s.items) return `${typeOf(s.items)}[]`;
  return s.format ?? (Array.isArray(s.type) ? s.type.join(` ${t("or")} `) : s.type) ?? "any";
}
