import type { Notification } from "../../lib/types";

export interface NoteGroup { key: string; latest: Notification; ids: string[]; unread: number }
/** One line per ticket (or other record), newest first. Input is newest first; notes about nothing in particular stay on their own. */
export function groupNotes(notes: Notification[]): NoteGroup[] {
  const groups = new Map<string, NoteGroup>();
  for (const n of notes) {
    const key = n.entity_id ? `${n.entity_type}:${n.entity_id}` : n.id;
    const g = groups.get(key) ?? { key, latest: n, ids: [], unread: 0 };
    g.ids.push(n.id);
    if (!n.read_at) g.unread++;
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** Where a notification leads; null when it only informs. */
export function noteLink(n: Pick<Notification, "entity_type" | "entity_id" | "type">): string | null {
  switch (n.entity_type) {
    case "ticket": return `/app/tickets/${n.entity_id}`;
    case "project": return `/app/projects/${n.entity_id}`;
    case "task": return `/app?task=${n.entity_id}`;
    case "timesheet": return n.type === "timesheet_submitted" ? "/app/time?tab=team" : "/app/time";
    case "leave": return "/app/time?tab=leave";
    case "email": return "/app/email";
    case "billing": return "/app/settings/plan";
    case "mail": return "/app/settings/email";
    case "webhook": return "/app/settings/webhooks";
    default: return null;
  }
}
