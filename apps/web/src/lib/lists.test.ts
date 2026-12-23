import { describe, expect, it } from "vitest";
import { after, flatten, likeText, mergeRow, nextCursor, ticketNumber } from "./lists";

describe("keyset pagination", () => {
  it("continues after the last row, ties broken by id, nulls last", () => {
    expect(after("created_at", false, { v: "2026-12-20T10:00:00.5+00:00", id: "b" }))
      .toBe(`created_at.lt."2026-12-20T10:00:00.5+00:00",and(created_at.eq."2026-12-20T10:00:00.5+00:00",id.lt.b),created_at.is.null`);
    expect(after("resolution_due", true, { v: null, id: "b" })).toBe("and(resolution_due.is.null,id.gt.b)");
    expect(after("x", true, { v: 'a"b', id: "c" })).toContain(`x.gt."a\\"b"`);
  });

  it("stops after a short page", () => {
    const rows = [{ id: "a", at: "1" }, { id: "b", at: null }];
    expect(nextCursor(rows, (r) => r.at, 2)).toEqual({ v: null, id: "b" });
    expect(nextCursor(rows, (r) => r.at, 3)).toBeUndefined();
    expect(nextCursor([], (r: { id: string }) => r.id, 0)).toBeUndefined();
  });

  it("flattens pages without duplicates", () => {
    expect(flatten([[{ id: "a" }, { id: "b" }], [{ id: "b" }, { id: "c" }]]).map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(flatten(undefined)).toEqual([]);
  });
});

describe("search helpers", () => {
  it("escapes like wildcards", () => expect(likeText("50%_off\\")).toBe("%50\\%\\_off\\\\%"));
  it("reads ticket numbers", () => {
    expect(["42", "0042", "TCK-0042", "tck42"].map(ticketNumber)).toEqual([42, 42, 42, 42]);
    expect(ticketNumber("printer 42")).toBeNull();
  });
});

describe("mergeRow", () => {
  it("merges a realtime update, keeps embeds and rank order", () => {
    const list = [{ id: "a", rank: 1, tags: [1] }, { id: "b", rank: 2, tags: [2] }];
    expect(mergeRow(list, { id: "a", rank: 3 })).toEqual([{ id: "b", rank: 2, tags: [2] }, { id: "a", rank: 3, tags: [1] }]);
    expect(mergeRow(list, { id: "z", rank: 0 })).toEqual(list);
  });
});
