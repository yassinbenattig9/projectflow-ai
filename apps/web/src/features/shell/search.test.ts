import { beforeEach, expect, it, vi } from "vitest";
import { hitLink, readRecent, saveRecent, type Hit } from "./search";

const store = new Map<string, string>();
beforeEach(() => { store.clear(); vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }); });
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

it("opens a file where it is attached", () => {
  const file = (parent: string, slug: string | null = null) => hitLink({ kind: "file", id: "f", parent, parent_id: "P", slug } as Hit);
  expect([file("ticket"), file("task"), file("project"), file("kb_article", "vpn"), file("doc", "D")])
    .toEqual(["/app/tickets/P", "/app/work/list?task=P", "/app/projects/P", "/app/kb/vpn", "/app/projects/P/docs/D"]);
});
it("remembers the last six records, once each, per workspace", () => {
  for (let i = 1; i <= 7; i++) saveRecent("a", `/app/tickets/${id(i)}`, "");
  saveRecent("a", `/app/tickets/${id(5)}`, "");
  saveRecent("a", "/app/tickets", "");
  saveRecent("a", "/app", `?task=${id(1)}`);
  expect(readRecent("a").slice(0, 3)).toEqual([`tasks:${id(1)}`, `tickets:${id(5)}`, `tickets:${id(7)}`]);
  expect(readRecent("a")).toHaveLength(6);
  expect(readRecent("b")).toEqual([]);
  store.set("pf-recent:b", "{broken");
  expect(readRecent("b")).toEqual([]);
});
