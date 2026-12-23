/** Keyset pagination and cache merging for long lists (pure, so it is tested without a database). */

export const PAGE = 50;

/** Where the next page starts: the sort value and id of the last row seen. */
export interface Cursor { v: string | null; id: string }

const quote = (s: string) => `"${s.replace(/["\\]/g, "\\$&")}"`;

/**
 * PostgREST `or` filter for the rows after `c` in `order by col, id` (both ascending or both descending, nulls last).
 * Keyset instead of offset: rows created meanwhile never shift a page or show twice.
 */
export function after(col: string, asc: boolean, c: Cursor): string {
  const op = asc ? "gt" : "lt";
  if (c.v === null) return `and(${col}.is.null,id.${op}.${c.id})`;
  return `${col}.${op}.${quote(c.v)},and(${col}.eq.${quote(c.v)},id.${op}.${c.id}),${col}.is.null`;
}

/** The cursor after a full page, or undefined when the list is exhausted. */
export function nextCursor<T extends { id: string }>(rows: T[], value: (r: T) => string | null, size = PAGE): Cursor | undefined {
  const last = rows.at(-1);
  return rows.length < size || !last ? undefined : { v: value(last), id: last.id };
}

/** Flatten loaded pages, keeping the first copy of a row that moved between refetches. */
export function flatten<T extends { id: string }>(pages: T[][] | undefined): T[] {
  const seen = new Set<string>();
  return (pages ?? []).flat().filter((r) => !seen.has(r.id) && !!seen.add(r.id));
}

/** Escape LIKE wildcards so a search matches the text as typed. */
export const likeText = (s: string) => `%${s.replace(/[\\%_]/g, "\\$&")}%`;

/** A ticket number typed as "42", "0042" or "TCK-0042", else null. */
export function ticketNumber(q: string): number | null {
  const m = /^(?:tck-?)?0*(\d{1,9})$/i.exec(q.trim());
  return m ? Number(m[1]) : null;
}

/** Apply a realtime row update to a cached list: merge into the row (keeping embedded relations), keep rank order. */
export function mergeRow<T extends { id: string; rank: number }>(list: T[], row: Partial<T> & { id: string }): T[] {
  return list.map((x) => (x.id === row.id ? { ...x, ...row } : x)).sort((a, b) => a.rank - b.rank);
}
