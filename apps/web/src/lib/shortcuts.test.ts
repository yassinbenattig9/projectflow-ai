import { describe, expect, it } from "vitest";
import { ariaKeys, keyParts, match, stroke } from "./shortcuts";

const key = (k: string, m: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}, altGr = false) =>
  ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m, getModifierState: () => altGr });

describe("stroke", () => {
  it("names plain keys, whatever the layout needs to type them", () => {
    expect(stroke(key("c"), true)).toBe("c");
    expect(stroke(key("C"), true)).toBe("c"); // caps lock
    expect(stroke(key("?", { shiftKey: true }), true)).toBe("?");
    expect(stroke(key("/", { shiftKey: true }), true)).toBe("/"); // French keyboard
    expect(stroke(key("[", { ctrlKey: true, altKey: true }, true), false)).toBe("["); // AltGr on Windows
    expect(stroke(key("[", { altKey: true, shiftKey: true }), true)).toBe("["); // French Mac
  });
  it("keeps modifiers apart", () => {
    expect(stroke(key("k", { metaKey: true }), true)).toBe("mod+k");
    expect(stroke(key("k", { ctrlKey: true }), true)).toBeNull();
    expect(stroke(key("k", { ctrlKey: true }), false)).toBe("mod+k");
    expect(stroke(key("c", { altKey: true }), false)).toBeNull();
    expect(stroke(key("C", { shiftKey: true }), true)).toBe("shift+c");
    expect(stroke(key("Shift", { shiftKey: true }), true)).toBeNull();
  });
});

describe("match", () => {
  const list = [{ keys: "c", n: 1 }, { keys: "g t", n: 2 }, { keys: "c", n: 3 }];
  it("runs the last registered", () => expect(match(list, "", "c")).toEqual({ hit: list[2], pending: "" }));
  it("waits for a sequence and finishes it", () => {
    expect(match(list, "", "g")).toEqual({ pending: "g" });
    expect(match(list, "g", "t").hit).toBe(list[1]);
  });
  it("reads a key alone when it doesn't continue the sequence", () => expect(match(list, "g", "c").hit).toBe(list[2]));
});

it("draws and announces keys", () => {
  expect(keyParts("mod+k", true)).toEqual([["⌘", "K"]]);
  expect(keyParts("g t", true)).toEqual([["G"], ["T"]]);
  expect(keyParts("mod+/", false)).toEqual([["Ctrl", "/"]]);
  expect(ariaKeys("mod+Enter", true)).toBe("Meta+Enter");
  expect(ariaKeys("g t")).toBeUndefined();
});
