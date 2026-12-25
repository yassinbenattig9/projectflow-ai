import { describe, expect, it } from "vitest";
import { allRows } from "../../lib/data";
import { pickWorkspace } from "../../lib/session";
import { tailRank } from "../../pages/app/Board";
import { FEATURES } from "../registry";
import { linkTarget } from "./lib";

const ID = "00000000-0000-4000-a000-0000000000a1";

describe("pickWorkspace", () => {
  const mine = [{ org_id: "a" }, { org_id: "b" }, { org_id: "c" }];
  it("takes the first wanted one I still belong to", () => {
    expect(pickWorkspace(mine, ["b", "c"])?.org_id).toBe("b");
    expect(pickWorkspace(mine, ["gone", undefined, "c"])?.org_id).toBe("c"); // removed from the one on screen: the remembered one
  });
  it("falls back to my first, and to nothing without any", () => {
    expect(pickWorkspace(mine, [null, "forged"])?.org_id).toBe("a");
    expect(pickWorkspace([], ["a"])).toBeNull();
  });
});

describe("linkTarget", () => {
  it("reads the ticket, project or task a URL points at", () => {
    expect(linkTarget(`/app/tickets/${ID}`, "")).toEqual({ table: "tickets", id: ID });
    expect(linkTarget(`/app/projects/${ID}/docs/${ID}`, "")).toEqual({ table: "projects", id: ID });
    expect(linkTarget("/app/my-work", `?task=${ID}`)).toEqual({ table: "tasks", id: ID });
  });
  it("ignores everything else", () => {
    for (const [path, search] of [["/app/tickets/new", ""], ["/app/tickets", "?status=new"], ["/app/board", "?task=x"], ["/app", ""]] as const) expect(linkTarget(path, search)).toBeNull();
  });
});

describe("allRows", () => {
  const table = (n: number) => { const asked: number[] = []; return { asked, page: async (a: number, b: number) => { asked.push(a); return { data: Array.from({ length: n }, (_, i) => i).slice(a, b + 1), error: null }; } }; };
  it("reads past the 1,000-row cap, in order", async () => {
    const t2500 = table(2500);
    expect(await allRows(t2500.page)).toEqual(Array.from({ length: 2500 }, (_, i) => i));
    expect(t2500.asked).toEqual([0, 1000, 2000]);
  });
  it("asks once for a short list, and twice when the first page is exactly full", async () => {
    const small = table(3), full = table(1000);
    expect(await allRows(small.page)).toHaveLength(3);
    expect(await allRows(full.page)).toHaveLength(1000);
    expect([small.asked.length, full.asked.length]).toEqual([1, 2]);
  });
  it("throws a page's error instead of returning part of the list", async () => {
    await expect(allRows(async (a) => (a ? { data: null, error: new Error("page 2") } : { data: Array(1000).fill(0), error: null }))).rejects.toThrow("page 2");
  });
});

describe("tailRank", () => {
  const col = Array.from({ length: 60 }, (_, i) => ({ rank: (i + 1) * 1000 }));
  it("puts a dropped card after the last one on screen, before the hidden ones", () => {
    const r = tailRank(col, 50);
    expect(r).toBeGreaterThan(col[49]!.rank);
    expect(r).toBeLessThan(col[50]!.rank);
  });
  it("is the end of a column shown in full, and works in an empty one", () => {
    expect(tailRank(col, 100)).toBe(61_000);
    expect(tailRank([], 50)).toBe(1000);
  });
});

it("settings tabs added by features have distinct one-segment paths", () => {
  const paths = FEATURES.flatMap((f) => f.settings ?? []).map((s) => s.path);
  expect(new Set(paths).size).toBe(paths.length);
  for (const p of paths) expect(p).toMatch(/^[a-z][a-z-]*$/);
});
