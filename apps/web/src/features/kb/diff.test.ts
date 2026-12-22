import { describe, expect, it } from "vitest";
import { lineDiff } from "./diff";

describe("lineDiff", () => {
  it("marks removed and added lines around unchanged ones", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc\nd")).toEqual([
      { type: "same", text: "a" }, { type: "del", text: "b" }, { type: "add", text: "B" }, { type: "same", text: "c" }, { type: "add", text: "d" },
    ]);
  });
  it("returns only unchanged lines for identical text", () => {
    expect(lineDiff("x\ny", "x\ny").every((l) => l.type === "same")).toBe(true);
  });
});
