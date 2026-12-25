import { supabase } from "../../lib/supabase";
import { linkTarget } from "../workspaces/lib";

/** One row of public.search_all() (migration 20261224000420). */
export interface Hit {
  kind: "ticket" | "task" | "project" | "article" | "contact" | "file";
  id: string; title: string; number: number | null; status: string | null; person: string | null; at: string;
  /** where the words were found when not in the title */
  place: "description" | "message" | "note" | null; snippet: string | null;
  parent: string | null; parent_id: string | null; slug: string | null;
}

export function hitLink(h: Hit): string {
  switch (h.kind) {
    case "ticket": return `/app/tickets/${h.id}`;
    case "task": return `/app/work/list?task=${h.id}`;
    case "project": return `/app/projects/${h.id}`;
    case "article": return `/app/kb/${h.slug}`;
    case "contact": return `/app/contacts/${h.id}`;
    case "file": switch (h.parent) { // a file opens where it is attached
      case "ticket": return `/app/tickets/${h.parent_id}`;
      case "task": return `/app/work/list?task=${h.parent_id}`;
      case "project": return `/app/projects/${h.parent_id}`;
      case "kb_article": return `/app/kb/${h.slug}`;
      case "doc": return `/app/projects/${h.parent_id}/docs/${h.slug}`;
      default: return "/app/files";
    }
  }
}

export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// ─── recently opened: only addresses are kept here; titles come from the database, so nothing outlives a lost access
const key = (org: string) => `pf-recent:${org}`;
export function readRecent(org: string): string[] {
  try { const v: unknown = JSON.parse(localStorage.getItem(key(org)) ?? "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
}
/** Remembers the ticket, project or task on screen, most recent first. */
export function saveRecent(org: string, pathname: string, search: string) {
  const at = linkTarget(pathname, search);
  if (!at) return;
  const ref = `${at.table}:${at.id}`;
  try { localStorage.setItem(key(org), JSON.stringify([ref, ...readRecent(org).filter((x) => x !== ref)].slice(0, 6))); } catch { /* private mode */ }
}
export interface Recent { ref: string; title: string; number?: number; to: string }
export async function loadRecent(org: string): Promise<Recent[]> {
  const refs = readRecent(org).map((r) => r.split(":") as [string, string]);
  const of = (table: string) => refs.filter(([x]) => x === table).map(([, id]) => id);
  const get = async (table: "tickets" | "projects" | "tasks", cols: string, to: (id: string) => string): Promise<Recent[]> => {
    const ids = of(table);
    if (!ids.length) return [];
    const { data, error } = await supabase.from(table).select(cols).eq("org_id", org).in("id", ids);
    if (error) throw error;
    return (data as unknown as { id: string; title: string; number?: number }[]).map((x) => ({ ref: `${table}:${x.id}`, title: x.title, number: x.number, to: to(x.id) }));
  };
  const found = (await Promise.all([
    get("tickets", "id, title, number", (id) => `/app/tickets/${id}`),
    get("projects", "id, title", (id) => `/app/projects/${id}`),
    get("tasks", "id, title", (id) => `/app/work/list?task=${id}`),
  ])).flat();
  return refs.flatMap(([table, id]) => found.find((f) => f.ref === `${table}:${id}`) ?? []);
}
