/**
 * Pure file reading and mapping for the importer: no React, no network, no translations (it runs in a Web Worker).
 * Messages are returned as { code, x } and turned into sentences by the page.
 */
export const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_ROWS = 10_000;

export type Source = "csv" | "trello" | "jira";
export type Kind = "tickets" | "tasks" | "contacts" | "board";
export interface Msg { code: string; x?: string; n?: number }
export interface Person { id?: string; email?: string; name?: string }
export interface Comment { key: string; author: Person; body: string; created_at: string; internal?: boolean }
export interface Item {
  key: string; entity: "project" | "ticket" | "task" | "contact";
  title?: string; description?: string; status?: string; priority?: string;
  created_at?: string; updated_at?: string; resolved_at?: string; due_date?: string; start_date?: string; estimate_hours?: number; rank?: number;
  project_key?: string; project_id?: string;
  requester?: Person; assignees?: Person[];
  labels?: { name: string; color?: string }[];
  checklist?: { key: string; title: string; done: boolean; rank: number }[];
  comments?: Comment[];
  email?: string; full_name?: string; company?: string;
  notes: string[];
}

// ───────────────────────────────────────────── text
/** UTF-8 (with or without BOM), UTF-16 with BOM, else Windows-1252 (what Excel writes on a French or English PC). */
export function decode(buf: ArrayBuffer): { text: string; encoding: string } {
  const b = new Uint8Array(buf);
  const utf16 = b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : null;
  if (utf16) return { text: new TextDecoder(utf16).decode(buf), encoding: utf16 };
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(buf), encoding: "utf-8" }; }
  catch { return { text: new TextDecoder("windows-1252").decode(buf), encoding: "windows-1252" }; }
}

/** RFC 4180: quoted fields may hold the delimiter, doubled quotes and newlines. Blank lines are dropped. */
export function parseCsv(text: string, delimiter: string, maxRows = Infinity): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const end = () => {
    row.push(cell); cell = "";
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length && rows.length < maxRows; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === delimiter) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; end(); }
    else cell += c;
  }
  if (rows.length < maxRows && (cell !== "" || row.length)) end();
  return rows;
}

/** The delimiter that splits the header into the most columns while keeping the next lines the same width. */
export function detectDelimiter(text: string): string {
  let best = ",", score = 0;
  for (const d of [",", ";", "\t", "|"]) {
    const rows = parseCsv(text.slice(0, 200_000), d, 25);
    const width = rows[0]?.length ?? 0;
    if (width < 2) continue;
    const same = rows.filter((r) => r.length === width).length / rows.length;
    const s = same * 1000 + width;
    if (s > score) { score = s; best = d; }
  }
  return best;
}

export interface Table { headers: string[]; rows: string[][]; delimiter: string }
export function readTable(text: string): Table {
  const sep = /^sep=(.)\r?\n/i.exec(text); // Excel's own hint line
  if (sep) text = text.slice(sep[0].length);
  const delimiter = sep?.[1] ?? detectDelimiter(text);
  const [headers = [], ...rows] = parseCsv(text, delimiter);
  return { headers: headers.map((h) => h.trim()), rows, delimiter };
}

export const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[’']/g, "'").replace(/[\s_.\-]+/g, " ").trim();

// ───────────────────────────────────────────── columns
export type Field = "id" | "title" | "description" | "status" | "priority" | "created" | "updated" | "resolved" | "due" | "start"
  | "estimate" | "requester_name" | "requester_email" | "assignee" | "labels" | "project" | "comment" | "attachment"
  | "email" | "full_name" | "company";
export const FIELDS: Record<Exclude<Kind, "board">, Field[]> = {
  tickets: ["id", "title", "description", "status", "priority", "created", "updated", "resolved", "requester_name", "requester_email", "assignee", "comment", "attachment"],
  tasks: ["id", "title", "description", "status", "priority", "created", "updated", "due", "start", "estimate", "assignee", "labels", "project", "comment", "attachment"],
  contacts: ["email", "full_name", "company", "created"],
};
export const REQUIRED: Record<Exclude<Kind, "board">, Field> = { tickets: "title", tasks: "title", contacts: "email" };
/** Fields that take several columns (Jira repeats the header once per value). */
export const MULTI: Field[] = ["assignee", "labels", "comment", "attachment"];
const NAMES: Record<Field, string[]> = {
  id: ["id", "key", "issue key", "ticket id", "ticket number", "number", "reference", "ref", "cle", "numero", "identifiant"],
  title: ["title", "summary", "subject", "name", "task", "task name", "titre", "resume", "objet", "sujet", "intitule", "nom de la tache", "tache"],
  description: ["description", "body", "details", "content", "message", "contenu", "detail"],
  status: ["status", "state", "list", "statut", "etat"],
  priority: ["priority", "urgency", "severity", "priorite", "urgence", "criticite"],
  created: ["created", "created at", "creation date", "date created", "opened", "cree", "creee le", "cree le", "date de creation", "date d'ouverture"],
  updated: ["updated", "updated at", "last updated", "modified", "mis a jour", "mise a jour", "date de modification", "modifie le"],
  resolved: ["resolved", "resolved at", "closed", "closed at", "completed at", "resolu", "resolue", "date de resolution", "ferme le", "cloture le"],
  due: ["due", "due date", "deadline", "echeance", "date d'echeance", "date limite"],
  start: ["start", "start date", "date de debut", "debut"],
  estimate: ["estimate", "estimate hours", "original estimate", "estimation", "estimation originale", "charge"],
  requester_name: ["requester", "requester name", "reporter", "customer", "customer name", "from", "demandeur", "rapporteur", "client", "auteur"],
  requester_email: ["requester email", "email", "customer email", "reporter email", "e mail", "courriel", "email du demandeur", "adresse e mail", "mail"],
  assignee: ["assignee", "assigned to", "owner", "agent", "responsable", "assigne a", "assigne", "attribue a", "technicien", "personne assignee"],
  labels: ["labels", "label", "tags", "sprint", "components", "component s", "etiquettes", "etiquette"],
  project: ["project", "project name", "projet", "nom du projet"],
  comment: ["comment", "comments", "commentaire", "commentaires"],
  attachment: ["attachment", "attachments", "piece jointe", "pieces jointes"],
  email: ["email", "e mail", "courriel", "email address", "adresse e mail", "mail"],
  full_name: ["name", "full name", "contact", "contact name", "nom", "nom complet"],
  company: ["company", "organization", "organisation", "societe", "entreprise", "account"],
};

export type Mapping = Partial<Record<Field, number[]>>;
export function guessMapping(headers: string[], kind: Exclude<Kind, "board">): Mapping {
  const out: Mapping = {}, used = new Set<number>(), folded = headers.map(fold);
  // Jira's "Project key" / "Issue id" sit next to the columns we want; names are tried in order of preference
  for (const f of FIELDS[kind]) {
    for (const name of NAMES[f]) {
      const hits = folded.flatMap((h, i) => (h === name && !used.has(i) ? [i] : []));
      if (!hits.length) continue;
      const take = MULTI.includes(f) ? [...(out[f] ?? []), ...hits] : [hits[0]!];
      out[f] = take; take.forEach((i) => used.add(i));
      if (!MULTI.includes(f)) break;
    }
  }
  return out;
}

// ───────────────────────────────────────────── dates
export type DateOrder = "dmy" | "mdy";
const MONTHS: [RegExp, number][] = [
  [/^(jan|janv)/, 1], [/^(feb|fev|fevr)/, 2], [/^(mar|mars)/, 3], [/^(apr|avr)/, 4], [/^(may|mai)/, 5], [/^(jun|juin)/, 6],
  [/^(jul|juil)/, 7], [/^(aug|aou)/, 8], [/^sep/, 9], [/^oct/, 10], [/^nov/, 11], [/^dec/, 12],
];
const NUMERIC = /^(\d{1,2})([/.\-])(\d{1,2})\2(\d{2}|\d{4})(?:[ T,]+(.*))?$/;

function time(rest = ""): [number, number, number] | null {
  if (!rest.trim()) return [0, 0, 0];
  const m = /^(\d{1,2})[:h](\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([ap])?\.?(?:m\.?)?$/i.exec(rest.trim());
  if (!m) return null;
  let h = +m[1]!;
  if (m[4]) h = (h % 12) + (m[4].toLowerCase() === "p" ? 12 : 0);
  return h < 24 && +m[2]! < 60 ? [h, +m[2]!, +(m[3] ?? 0)] : null;
}
const year = (y: string) => (y.length === 4 ? +y : +y < 70 ? 2000 + +y : 1900 + +y);
function build(y: number, m: number, d: number, t: [number, number, number] | null): { day: string; iso: string } | null {
  const at = new Date(y, m - 1, d, ...(t ?? [0, 0, 0]));
  if (!t || at.getFullYear() !== y || at.getMonth() !== m - 1 || at.getDate() !== d || y < 1900) return null;
  const p = (n: number) => String(n).padStart(2, "0");
  return { day: `${y}-${p(m)}-${p(d)}`, iso: at.toISOString() };
}

/** `order` settles 03/04/2024. Times without a zone are read as this computer's local time. */
export function parseDate(raw: string, order: DateOrder = "dmy"): { day: string; iso: string } | null {
  const s = raw.trim();
  if (!s) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](.*))?$/.exec(s);
  if (m) {
    const zone = /(Z|[+-]\d{2}:?\d{2})$/i.exec(m[4] ?? "");
    if (zone) { const at = new Date(s.replace(" ", "T")); return Number.isNaN(+at) ? null : { day: `${m[1]}-${m[2]}-${m[3]}`, iso: at.toISOString() }; }
    return build(+m[1]!, +m[2]!, +m[3]!, time(m[4]));
  }
  m = NUMERIC.exec(s);
  if (m) {
    const [a, b] = [+m[1]!, +m[3]!];
    return build(year(m[4]!), order === "dmy" ? b : a, order === "dmy" ? a : b, time(m[5]));
  }
  // 15/Mar/24 10:00 AM · 15 mars 2024 · 15-Mar-2024
  m = /^(\d{1,2})(?:er)?[/ \-]([\p{L}.]+)[/ \-](\d{2}|\d{4})(?:[ ,]+(.*))?$/u.exec(s);
  if (m) { const mo = month(m[2]!); return mo ? build(year(m[3]!), mo, +m[1]!, time(m[4])) : null; }
  // Mar 15, 2024
  m = /^([\p{L}.]+) (\d{1,2}),? (\d{4})(?:[ ,]+(?:at )?(.*))?$/u.exec(s);
  if (m) { const mo = month(m[1]!); return mo ? build(+m[3]!, mo, +m[2]!, time(m[4])) : null; }
  return null;
}
function month(word: string) {
  const w = fold(word);
  return /^juil/.test(w) ? 7 : MONTHS.find(([re]) => re.test(w))?.[1];
}

/** What the file itself says about day/month order. "ambiguous" means only a person can say. */
export function dateOrder(values: string[]): { order: DateOrder | "ambiguous" | "mixed" | null; example?: string } {
  let dmy = false, mdy = false, example: string | undefined;
  for (const v of values) {
    const m = NUMERIC.exec(v.trim());
    if (!m) continue;
    const [a, b] = [+m[1]!, +m[3]!];
    if (a > 12) dmy = true;
    else if (b > 12) mdy = true;
    else if (a !== b) example ??= v.trim();
  }
  if (dmy && mdy) return { order: "mixed" };
  if (dmy) return { order: "dmy" };
  if (mdy) return { order: "mdy" };
  return example ? { order: "ambiguous", example } : { order: null };
}

// ───────────────────────────────────────────── values
export const TICKET_STATUSES = ["new", "assigned", "in_progress", "pending_user", "resolved", "closed", "cancelled"] as const;
export const TASK_STATUSES = ["todo", "in_progress", "blocked", "done"] as const;
export const PRIORITIES = ["low", "normal", "high", "critical"] as const;

export function guessStatus(value: string, entity: "ticket" | "task"): string {
  const v = fold(value), t = entity === "ticket";
  const is = (re: RegExp) => re.test(v);
  if (is(/cancel|annul|wont|won't|rejected|rejete|duplicate|doublon|abandon/)) return t ? "cancelled" : "done";
  if (is(/block|bloque|imped/)) return t ? "pending_user" : "blocked";
  if (is(/wait|pending|attente|on hold|info needed/)) return t ? "pending_user" : "blocked";
  if (is(/resolv|resolu/)) return t ? "resolved" : "done";
  if (is(/clos|done|complet|termine|ferme|cloture|fini|livre|shipped|released/)) return t ? "closed" : "done";
  if (is(/progress|doing|cours|review|revue|test|active|qa|work/)) return "in_progress";
  if (is(/assign|attribue/)) return t ? "assigned" : "todo";
  return t ? "new" : "todo";
}
export function guessPriority(value: string): string {
  const v = fold(value);
  if (/highest|blocker|critical|critique|urgent|bloquant|la plus elevee|tres haute|p0|p1\b/.test(v)) return "critical";
  if (/lowest|low|minor|trivial|basse|faible|mineur|la plus basse|p4|p5/.test(v)) return "low";
  if (/high|major|haute|eleve|majeur|important|p2/.test(v)) return "high";
  return "normal";
}

export function hash(s: string): string {
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x85ebca6b); }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

const person = (v: string): Person | null => {
  const s = v.trim();
  if (!s) return null;
  const angled = /^(.*?)<([^<>@\s]+@[^<>\s]+)>$/.exec(s);
  if (angled) return { name: angled[1]!.trim().replace(/^"|"$/g, "") || angled[2], email: angled[2] };
  return s.includes("@") && !/\s/.test(s) ? { name: s, email: s } : { name: s };
};
export const personKey = (p: Person) => fold(p.email ?? p.name ?? "");

// ───────────────────────────────────────────── long values: split, never cut
function chunks(s: string, max: number) {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max));
  return out;
}
/** Fit an item inside the database limits; whatever does not fit moves into comments or the description. */
export function fit(item: Item): Item {
  const comments: Comment[] = [];
  const limit = item.entity === "ticket" ? 19_000 : 9_000;
  const at = item.created_at ?? new Date(0).toISOString();
  if (item.title && item.title.length > 200) {
    item.description = `${item.title}\n\n${item.description ?? ""}`.trim();
    item.title = `${item.title.slice(0, 199)}…`;
    item.notes.push("long_title");
  }
  if (item.entity === "ticket" && (item.description?.length ?? 0) > 19_000) {
    chunks(item.description!.slice(19_000), limit).forEach((body, i) => comments.push({ key: `desc${i}`, author: {}, body, created_at: at }));
    item.description = item.description!.slice(0, 19_000);
    item.notes.push("long_description");
  }
  for (const c of item.comments ?? []) {
    if (c.body.length <= limit) comments.push(c);
    else chunks(c.body, limit).forEach((body, i) => comments.push({ ...c, key: i ? `${c.key}#${i}` : c.key, body }));
  }
  if (item.entity === "ticket" || item.entity === "task") item.comments = comments;
  for (const l of item.labels ?? []) if (l.name.length > 40) { item.notes.push(`long_label:${l.name}`); l.name = l.name.slice(0, 40).trim(); }
  for (const c of item.checklist ?? []) if (c.title.length > 300) { item.notes.push(`long_checklist:${c.title}`); c.title = c.title.slice(0, 300); }
  return item;
}

// ───────────────────────────────────────────── CSV and Jira
export interface Config {
  kind: Kind;
  mapping: Mapping;
  statuses: Record<string, string>;
  priorities: Record<string, string>;
  people: Record<string, string>; // personKey → member id
  order: DateOrder;
  keepExtra: boolean;
  projectId?: string;   // tasks: into this project…
  projectName?: string; // …or a new one with this name (rows without a project column)
}

const col = (_t: Table, m: Mapping, f: Field, row: string[]) => (m[f]?.length ? (row[m[f]![0]!] ?? "").trim() : "");
const all = (m: Mapping, f: Field, row: string[]) => (m[f] ?? []).map((i) => (row[i] ?? "").trim()).filter(Boolean);
/** Jira writes "date;author;text"; other files just the text. */
export function splitComment(raw: string, order: DateOrder): { date?: string; author?: string; body: string } {
  const a = raw.indexOf(";"), b = raw.indexOf(";", a + 1);
  if (a > 0 && b > a) {
    const at = parseDate(raw.slice(0, a), order);
    if (at) return { date: at.iso, author: raw.slice(a + 1, b).trim(), body: raw.slice(b + 1).trim() };
  }
  return { body: raw };
}

/** Jira Cloud writes account ids as comment authors; its "Assignee" / "Assignee Id" column pairs give the names back. */
export function jiraNames(t: Table): Map<string, string> {
  const out = new Map<string, string>();
  const folded = t.headers.map(fold);
  for (const who of ["assignee", "reporter", "creator"]) {
    const n = folded.indexOf(who), i = folded.indexOf(`${who} id`);
    if (n < 0 || i < 0) continue;
    for (const r of t.rows) if (r[i] && r[n]) out.set(r[i]!.trim(), r[n]!.trim());
  }
  return out;
}

export function columnValues(t: Table, m: Mapping, f: Field): string[] {
  return [...new Set(t.rows.flatMap((r) => all(m, f, r)))];
}
export function dateValues(t: Table, m: Mapping): string[] {
  const out: string[] = [];
  for (const r of t.rows) {
    for (const f of ["created", "updated", "resolved", "due", "start"] as Field[]) out.push(col(t, m, f, r));
    for (const c of all(m, "comment", r)) out.push(c.split(";")[0]!);
  }
  return out;
}
export function peopleIn(t: Table, m: Mapping, order: DateOrder, source: Source): Person[] {
  const names = source === "jira" ? jiraNames(t) : new Map<string, string>();
  const out = new Map<string, Person>();
  const add = (v: string) => { const p = person(names.get(v) ?? v); if (p && !out.has(personKey(p))) out.set(personKey(p), p); };
  for (const r of t.rows) {
    all(m, "assignee", r).forEach(add);
    add(col(t, m, "requester_name", r));
    for (const c of all(m, "comment", r)) add(splitComment(c, order).author ?? "");
  }
  return [...out.values()];
}

export function tableItems(t: Table, source: Source, cfg: Config): { items: Item[]; problems: Msg[] } {
  const { mapping: m, order } = cfg;
  const kind = cfg.kind as Exclude<Kind, "board">;
  const names = source === "jira" ? jiraNames(t) : new Map<string, string>();
  const who = (v: string): Person | null => {
    const p = person(names.get(v) ?? v);
    if (p) { const id = cfg.people[personKey(p)]; if (id) p.id = id; }
    return p;
  };
  const used = new Set(Object.values(m).flat());
  const items: Item[] = [], projects = new Map<string, Item>(), seen = new Map<string, number>(), problems: Msg[] = [];
  const problem = (code: string, row: number, x?: string) => { if (problems.length < 500) problems.push({ code, n: row, x }); };

  t.rows.forEach((r, index) => {
    const line = index + 2;
    const notes: string[] = [];
    const date = (f: Field) => {
      const v = col(t, m, f, r);
      if (!v) return undefined;
      const d = parseDate(v, order);
      if (!d) { notes.push(`bad_date:${t.headers[m[f]![0]!]}: ${v}`); problem("bad_date", line, v); }
      return d ?? undefined;
    };
    const title = col(t, m, "title", r), created = date("created")?.iso;
    const email = col(t, m, "email", r).toLowerCase();
    let key = kind === "contacts" ? email : col(t, m, "id", r);
    if (!key) {
      // no ID column: the content is the identity, so the same file never imports twice
      const base = hash(kind === "contacts" ? r.join("\u0001") : [title, col(t, m, "created", r), col(t, m, "requester_email", r), col(t, m, "description", r)].join("\u0001"));
      const n = seen.get(base) ?? 0; seen.set(base, n + 1);
      key = `#${base}${n ? `-${n}` : ""}`;
    } else if (kind !== "contacts") {
      const n = seen.get(key) ?? 0; seen.set(key, n + 1);
      if (n) { problem("duplicate_id", line, key); key = `${key}~${n}`; }
    }

    if (kind === "contacts") {
      if (!/^[^@\s]+@[^@\s]+$/.test(email)) problem("bad_email", line, email);
      t.headers.forEach((h, i) => { if (!used.has(i) && r[i]?.trim()) notes.push(`column:${h}: ${r[i]!.trim()}`); });
      items.push({ key, entity: "contact", email, full_name: col(t, m, "full_name", r), company: col(t, m, "company", r), created_at: created, notes });
      return;
    }

    const entity = kind === "tickets" ? "ticket" : "task";
    if (!title || (entity === "ticket" && title.length < 3)) problem("no_title", line, title);
    let description = col(t, m, "description", r);
    const extra = t.headers.flatMap((h, i) => (!used.has(i) && r[i]?.trim() ? [`${h}: ${r[i]!.trim()}`] : []));
    const labels = all(m, "labels", r);
    if (entity === "ticket" && labels.length) extra.push(`Labels: ${labels.join(", ")}`); // tickets have no labels
    const attachments = all(m, "attachment", r).map((a) => a.split(";").slice(-2).join(" "));
    attachments.forEach((a) => notes.push(`attachment:${a}`));
    if (attachments.length) description += `\n\nAttachments (not copied):\n${attachments.map((a) => `- ${a}`).join("\n")}`;
    if (extra.length) {
      if (cfg.keepExtra) description += `\n\n---\n${extra.join("\n")}`;
      else extra.forEach((e) => notes.push(`column:${e}`));
    }

    const status = col(t, m, "status", r), priority = col(t, m, "priority", r);
    const item: Item = {
      key, entity, title, description: description.trim(), notes,
      status: status ? cfg.statuses[status] ?? guessStatus(status, entity) : undefined,
      priority: priority ? cfg.priorities[priority] ?? guessPriority(priority) : undefined,
      created_at: created, updated_at: date("updated")?.iso,
      assignees: all(m, "assignee", r).map(who).filter((p): p is Person => !!p),
      comments: all(m, "comment", r).map((raw) => {
        const c = splitComment(raw, order);
        const at = c.date ?? created ?? new Date(0).toISOString();
        return { key: hash(`${c.date ?? ""}|${c.author ?? ""}|${c.body}`), author: who(c.author ?? "") ?? {}, body: c.body || "…", created_at: at };
      }),
    };
    if (entity === "ticket") {
      item.resolved_at = date("resolved")?.iso;
      const name = who(col(t, m, "requester_name", r)), mail = col(t, m, "requester_email", r);
      item.requester = { ...name, ...(mail && { email: mail, name: name?.name ?? mail }) };
    } else {
      item.due_date = date("due")?.day;
      item.start_date = date("start")?.day;
      if (item.start_date && item.due_date && item.start_date > item.due_date) { notes.push(`start_after_due:${item.start_date}`); delete item.start_date; }
      const est = col(t, m, "estimate", r);
      if (est) {
        const n = Number(est.replace(",", "."));
        if (Number.isFinite(n) && n >= 0) item.estimate_hours = source === "jira" ? n / 3600 : n; // Jira exports seconds
        else notes.push(`column:${t.headers[m.estimate![0]!]}: ${est}`);
      }
      item.labels = [...new Set(labels)].map((name) => ({ name }));
      if (cfg.projectId) item.project_id = cfg.projectId;
      else {
        const project = col(t, m, "project", r) || cfg.projectName?.trim();
        if (project) {
          item.project_key = `p:${fold(project)}`;
          if (!projects.has(item.project_key)) projects.set(item.project_key, { key: item.project_key, entity: "project", title: project, notes: [] });
        }
      }
    }
    items.push(fit(item));
  });
  return { items: [...projects.values(), ...items], problems };
}

// ───────────────────────────────────────────── Trello board export (JSON)
interface TrelloBoard {
  id: string; name: string; desc?: string;
  lists?: { id: string; name: string; closed?: boolean }[];
  cards?: {
    id: string; name: string; desc?: string; idList: string; closed?: boolean; due?: string | null; dueComplete?: boolean; start?: string | null;
    pos?: number; idMembers?: string[]; idLabels?: string[]; labels?: { id: string; name?: string; color?: string | null }[];
    attachments?: { name?: string; url?: string }[]; dateLastActivity?: string; shortUrl?: string; badges?: { comments?: number; attachments?: number };
  }[];
  members?: { id: string; fullName?: string; username?: string }[];
  labels?: { id: string; name?: string; color?: string | null }[];
  checklists?: { id: string; idCard: string; name?: string; pos?: number; checkItems?: { id: string; name: string; state?: string; pos?: number }[] }[];
  actions?: { id: string; type: string; date: string; data?: { text?: string; card?: { id: string } }; memberCreator?: { id?: string; fullName?: string; username?: string } }[];
  customFields?: unknown[]; cardCustomFieldItems?: unknown[];
}
const COLORS: Record<string, string> = { green: "green", lime: "green", yellow: "amber", orange: "orange", red: "rose", pink: "rose", purple: "violet", blue: "blue", sky: "teal", black: "slate" };

export function readTrello(text: string): TrelloBoard {
  let b: TrelloBoard;
  try { b = JSON.parse(text) as TrelloBoard; } catch { throw new Error("not_json"); }
  if (!b || typeof b.name !== "string" || !Array.isArray(b.cards) || !Array.isArray(b.lists)) throw new Error("not_trello");
  return b;
}
export const trelloPeople = (b: TrelloBoard): Person[] => {
  const out = new Map<string, Person>();
  for (const x of [...(b.members ?? []), ...(b.actions ?? []).filter((a) => a.type === "commentCard").flatMap((a) => (a.memberCreator ? [a.memberCreator] : []))]) {
    const name = x.fullName || x.username;
    if (name) out.set(personKey({ name }), { name });
  }
  return [...out.values()];
};

export function trelloItems(b: TrelloBoard, cfg: Pick<Config, "statuses" | "people" | "projectId">): { items: Item[]; problems: Msg[] } {
  const who = (x?: { fullName?: string; username?: string }): Person => {
    const p: Person = { name: x?.fullName || x?.username };
    const id = p.name ? cfg.people[personKey(p)] : undefined;
    return id ? { ...p, id } : p;
  };
  const members = new Map((b.members ?? []).map((m) => [m.id, m]));
  const lists = new Map((b.lists ?? []).map((l) => [l.id, l]));
  const labelById = new Map((b.labels ?? []).map((l) => [l.id, l]));
  const comments = new Map<string, Comment[]>();
  let loadedActions = 0;
  for (const a of b.actions ?? []) {
    loadedActions++;
    const card = a.data?.card?.id;
    if (a.type !== "commentCard" || !card || !a.data?.text?.trim()) continue;
    (comments.get(card) ?? comments.set(card, []).get(card)!).push({ key: a.id, author: who(a.memberCreator), body: a.data.text, created_at: a.date });
  }
  const problems: Msg[] = [];
  if (loadedActions >= 1000) problems.push({ code: "trello_action_cap" });
  if (b.customFields?.length || b.cardCustomFieldItems?.length) problems.push({ code: "trello_custom_fields" });

  const boardKey = cfg.projectId ? undefined : b.id;
  const items: Item[] = boardKey ? [{ key: boardKey, entity: "project", title: b.name, description: b.desc ?? "", notes: [] }] : [];
  for (const c of b.cards ?? []) {
    const list = lists.get(c.idList);
    const notes: string[] = [];
    // a Trello id starts with its creation time in hex seconds
    const secs = parseInt(c.id.slice(0, 8), 16);
    const created = /^[0-9a-f]{24}$/i.test(c.id) ? new Date(secs * 1000).toISOString() : c.dateLastActivity;
    const own = comments.get(c.id) ?? [];
    own.sort((x, y) => x.created_at.localeCompare(y.created_at));
    const missing = (c.badges?.comments ?? 0) - own.length;
    if (missing > 0) notes.push(`missing_comments:${missing} ${c.shortUrl ?? ""}`.trim());
    let description = c.desc ?? "";
    const attachments = (c.attachments ?? []).map((a) => [a.name, a.url].filter(Boolean).join(" "));
    if (!c.attachments && (c.badges?.attachments ?? 0) > 0) notes.push(`attachment:${c.badges!.attachments} ${c.shortUrl ?? ""}`.trim());
    attachments.forEach((a) => notes.push(`attachment:${a}`));
    if (attachments.length) description += `\n\nAttachments (not copied):\n${attachments.map((a) => `- ${a}`).join("\n")}`;
    const archived = c.closed || list?.closed;
    const labels = (c.labels ?? (c.idLabels ?? []).flatMap((i) => labelById.get(i) ?? []))
      .map((l) => ({ name: (l.name || l.color || "label").trim(), color: COLORS[(l.color ?? "").split("_")[0]!] ?? "slate" }));
    if (archived) labels.push({ name: "Trello archived", color: "slate" });
    const sets = (b.checklists ?? []).filter((k) => k.idCard === c.id).sort((x, y) => (x.pos ?? 0) - (y.pos ?? 0));
    let rank = 0;
    const checklist = sets.flatMap((k) => [...(k.checkItems ?? [])].sort((x, y) => (x.pos ?? 0) - (y.pos ?? 0)).map((i) => ({
      key: i.id, title: (sets.length > 1 && k.name ? `${k.name}: ${i.name}` : i.name).trim() || "…", done: i.state === "complete", rank: ++rank,
    })));
    items.push(fit({
      key: c.id, entity: "task", title: c.name.trim() || "…", description: description.trim(), notes,
      status: c.dueComplete ? "done" : cfg.statuses[list?.name ?? ""] ?? guessStatus(list?.name ?? "", "task"),
      due_date: c.due?.slice(0, 10), start_date: c.start && (!c.due || c.start.slice(0, 10) <= c.due.slice(0, 10)) ? c.start.slice(0, 10) : undefined,
      created_at: created, updated_at: c.dateLastActivity, rank: c.pos,
      project_key: boardKey, project_id: cfg.projectId,
      assignees: (c.idMembers ?? []).map((i) => who(members.get(i))).filter((p) => p.name),
      labels, checklist, comments: own,
    }));
  }
  return { items, problems };
}
