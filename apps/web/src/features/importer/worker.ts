/** Reads and maps the file off the main thread, so a 20 MB export never freezes the page. */
import { MAX_ROWS, columnValues, dateOrder, dateValues, decode, fold, guessMapping, guessPriority, guessStatus, peopleIn, readTable, readTrello, tableItems, trelloItems, trelloPeople, type Config, type Kind, type Source, type Table } from "./parse";

export interface Analysis {
  hash: string;
  encoding: string;
  rows: number;
  delimiter?: string;
  headers: string[];
  sample: string[][];
  mapping: Config["mapping"];
  boardName?: string;
}
export interface Choices { statuses: Record<string, string>; priorities: Record<string, string>; people: { id?: string; email?: string; name?: string }[]; date: ReturnType<typeof dateOrder> }
export type Request =
  | { type: "load"; file: File; source: Source; kind: Kind }
  | { type: "choices"; kind: Kind; mapping: Config["mapping"] }
  | { type: "build"; config: Config };

let source: Source = "csv";
let table: Table | null = null;
let board: ReturnType<typeof readTrello> | null = null;

async function handle(m: Request): Promise<unknown> {
  if (m.type === "load") {
    source = m.source; table = null; board = null;
    const buf = await m.file.arrayBuffer();
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 64);
    const { text, encoding } = decode(buf);
    if (source === "trello") {
      board = readTrello(text);
      const n = board.cards!.length;
      if (!n) throw new Error("empty");
      if (n > MAX_ROWS) throw new Error("too_many_rows");
      return { hash, encoding, rows: n, headers: [], sample: [], mapping: {}, boardName: board.name } satisfies Analysis;
    }
    table = readTable(text);
    if (!table.rows.length) throw new Error("empty");
    if (table.rows.length > MAX_ROWS) throw new Error("too_many_rows");
    return { hash, encoding, rows: table.rows.length, delimiter: table.delimiter, headers: table.headers, sample: table.rows.slice(0, 3),
      mapping: guessMapping(table.headers, m.kind as Exclude<Kind, "board">) } satisfies Analysis;
  }
  if (m.type === "choices") {
    if (board) {
      const statuses = Object.fromEntries((board.lists ?? []).map((l) => [l.name, guessStatus(l.name, "task")]));
      return { statuses, priorities: {}, people: trelloPeople(board), date: { order: null } } satisfies Choices;
    }
    const t = table!, entity = m.kind === "tickets" ? "ticket" : "task";
    const date = dateOrder(dateValues(t, m.mapping));
    return {
      statuses: Object.fromEntries(columnValues(t, m.mapping, "status").slice(0, 100).map((v) => [v, guessStatus(v, entity)])),
      priorities: Object.fromEntries(columnValues(t, m.mapping, "priority").slice(0, 100).map((v) => [v, guessPriority(v)])),
      people: peopleIn(t, m.mapping, date.order === "mdy" ? "mdy" : "dmy", source).sort((a, b) => fold(a.name ?? "").localeCompare(fold(b.name ?? ""))),
      date,
    } satisfies Choices;
  }
  return board ? trelloItems(board, m.config) : tableItems(table!, source, m.config);
}

self.onmessage = (e: MessageEvent<{ id: number } & Request>) => {
  handle(e.data).then(
    (result) => self.postMessage({ id: e.data.id, result }),
    (err: Error) => self.postMessage({ id: e.data.id, error: err.message }),
  );
};
