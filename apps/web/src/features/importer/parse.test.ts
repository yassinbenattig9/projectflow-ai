import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dateOrder, dateValues, decode, detectDelimiter, fit, guessMapping, parseCsv, parseDate, peopleIn, readTable, readTrello, tableItems, trelloItems, type Config, type Item } from "./parse";

const fixture = (f: string) => new Uint8Array(readFileSync(join(__dirname, "fixtures", f))).buffer as ArrayBuffer;
const cfg = (o: Partial<Config>): Config => ({ kind: "tickets", mapping: {}, statuses: {}, priorities: {}, people: {}, order: "dmy", keepExtra: true, ...o });

describe("csv", () => {
  it("reads quoted delimiters, quotes and newlines", () =>
    expect(parseCsv('a,b\r\n"1,2","say ""hi""\nbye"\r\n\r\n', ",")).toEqual([["a", "b"], ["1,2", 'say "hi"\nbye']]));
  it("detects delimiters, including Excel's sep= line", () => {
    expect(detectDelimiter("a;b;c\n1,5;2;3\n")).toBe(";");
    expect(detectDelimiter("a\tb\n1\t2")).toBe("\t");
    expect(readTable("sep=|\na|b\n1|2").headers).toEqual(["a", "b"]);
  });
  it("reads an Excel file from a French PC: Windows-1252, semicolons, French headers", () => {
    const { text, encoding } = decode(fixture("excel-fr.csv"));
    expect(encoding).toBe("windows-1252");
    const t = readTable(text);
    expect(t.delimiter).toBe(";");
    const mapping = guessMapping(t.headers, "tickets");
    expect(mapping).toMatchObject({ title: [0], description: [1], status: [2], priority: [3], created: [4], requester_name: [5], requester_email: [6], assignee: [7] });
    expect(dateOrder(dateValues(t, mapping)).order).toBe("dmy"); // 25/04 settles it
    const { items } = tableItems(t, "csv", cfg({ mapping }));
    expect(items[0]).toMatchObject({ entity: "ticket", title: "Imprimante en panne", status: "in_progress", priority: "high",
      requester: { name: "Renée Dupont", email: "renee@client.fr" }, assignees: [{ name: "Karim Benali" }] });
    expect(items[0]!.description).toContain('Ligne "2"; fin');
    expect(items[0]!.description).toContain("Salle: B12"); // a column with no field is not lost
    expect(items[0]!.created_at).toBe(new Date(2024, 3, 3, 14, 30).toISOString());
    expect(items[1]).toMatchObject({ status: "resolved", priority: "low" });
    expect(tableItems(t, "csv", cfg({ mapping })).items.map((i) => i.key)).toEqual(items.map((i) => i.key)); // stable without an ID column
    expect(new Set(items.map((i) => i.key)).size).toBe(2);
  });
});

describe("dates", () => {
  it("asks instead of guessing day/month", () => {
    expect(dateOrder(["03/04/2024", "05/06/2024"])).toEqual({ order: "ambiguous", example: "03/04/2024" });
    expect(dateOrder(["03/14/2024"]).order).toBe("mdy");
    expect(dateOrder(["14/03/2024", "03/14/2024"]).order).toBe("mixed");
    expect(dateOrder(["2024-03-04", "05/05/2024"]).order).toBeNull();
    expect(parseDate("03/04/2024", "mdy")!.day).toBe("2024-03-04");
    expect(parseDate("03/04/2024", "dmy")!.day).toBe("2024-04-03");
  });
  it("reads ISO, Jira and written forms, and refuses impossible ones", () => {
    for (const s of ["2024-03-15", "15/Mar/24 10:00 AM", "15 mars 2024", "Mar 15, 2024 4:05 pm", "15.03.2024 à"]) {
      expect(parseDate(s)?.day ?? null).toBe(s.endsWith("à") ? null : "2024-03-15");
    }
    expect(parseDate("2024-03-15T10:00:00Z")!.iso).toBe("2024-03-15T10:00:00.000Z");
    expect(parseDate("31/02/2024")).toBeNull();
    expect(parseDate("soon")).toBeNull();
  });
});

describe("jira", () => {
  const t = readTable(decode(fixture("jira.csv")).text);
  const mapping = guessMapping(t.headers, "tasks");
  it("groups repeated columns", () => {
    expect(mapping.comment).toHaveLength(2);
    expect(mapping.labels).toHaveLength(4); // 2 Labels + 2 Sprint
    expect(mapping).toMatchObject({ id: [0], title: [3], status: [4], project: [14] });
  });
  it("builds tasks with comments, authors, dates and what is left behind", () => {
    const { items } = tableItems(t, "jira", cfg({ kind: "tasks", mapping, people: { "karim benali": "K" } }));
    expect(items[0]).toMatchObject({ entity: "project", title: "Operations" });
    const one = items[1]!;
    expect(one).toMatchObject({ key: "OPS-1", status: "in_progress", priority: "critical", due_date: "2024-03-30", estimate_hours: 2, project_key: "p:operations" });
    expect(one.labels!.map((l) => l.name)).toEqual(["safari", "auth", "Sprint 4", "Sprint 5"]);
    expect(one.comments!.map((c) => [c.author.name, c.author.id])).toEqual([["Karim Benali", "K"], ["712020:cccc", undefined]]);
    expect(one.comments![1]!.body).toBe("Still broken; see HAR\nsecond line");
    expect(one.notes).toContain("attachment:trace.har https://acme.atlassian.net/secure/attachment/1/trace.har");
    expect(one.description).toContain("Custom field (Story Points): 5");
    expect(items[2]).toMatchObject({ status: "done", priority: "low" });
    expect(peopleIn(t, mapping, "dmy", "jira").map((p) => p.name)).toEqual(["Karim Benali", "712020:cccc"]);
    expect(one.description).toContain("Reporter: Dana Lee");
  });
});

describe("trello", () => {
  const board = readTrello(decode(fixture("trello.json")).text);
  const { items, problems } = trelloItems(board, { statuses: {}, people: { "karim benali": "K" } });
  it("turns a board into a project with tasks, checklists, labels and authored comments", () => {
    expect(problems).toEqual([]);
    expect(items[0]).toMatchObject({ entity: "project", title: "Website relaunch" });
    const card = items[1]!;
    expect(card).toMatchObject({ status: "in_progress", due_date: "2024-04-10", assignees: [{ name: "Karim Benali", id: "K" }, { name: "Ex Colleague" }] });
    expect(card.labels).toEqual([{ name: "design", color: "violet" }, { name: "red_dark", color: "rose" }]);
    expect(card.checklist!.map((c) => [c.title, c.done])).toEqual([["Draft", true], ["Proofread", false]]);
    expect(card.comments!.map((c) => c.body)).toEqual(["First", "Second"]);
    expect(card.notes).toEqual(["missing_comments:1 https://trello.com/c/abc", "attachment:mock.png https://trello.com/1/cards/x/attachments/y/download/mock.png"]);
    expect(card.created_at).toBe(new Date(0x65f00000 * 1000).toISOString());
    expect(items[2]).toMatchObject({ status: "done", labels: [{ name: "Trello archived" }] });
  });
  it("says when the file is not a board", () => {
    expect(() => readTrello("a,b")).toThrow("not_json");
    expect(() => readTrello("{}")).toThrow("not_trello");
  });
});

describe("fit", () => {
  it("splits long text instead of cutting it", () => {
    const body = "x".repeat(25_000);
    const item = fit({ key: "k", entity: "ticket", title: "y".repeat(300), description: body, comments: [{ key: "c", author: {}, body, created_at: "2024-01-01" }], notes: [] } as Item);
    expect(item.title).toHaveLength(200);
    expect(item.description!.length + item.comments!.filter((c) => c.key.startsWith("desc")).reduce((n, c) => n + c.body.length, 0)).toBe(25_302);
    expect(item.comments!.filter((c) => c.key.startsWith("c")).map((c) => c.body).join("")).toBe(body);
  });
});
