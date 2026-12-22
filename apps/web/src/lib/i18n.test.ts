import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ago, duration } from "./data";
import { FR } from "./fr";
import { setLang, t } from "./prefs";

const src = join(__dirname, "..");
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) && !f.includes(".test.") ? [p] : [];
});

/** English keys passed literally to t()/tr(), including both arms of `t(cond ? "a" : "b")`. */
function keysInSource() {
  const keys = new Set<string>();
  const lit = String.raw`"((?:[^"\\]|\\.)*)"`;
  for (const f of files(src)) {
    const s = readFileSync(f, "utf8");
    for (const m of s.matchAll(new RegExp(String.raw`\b(?:t|tr)\(` + lit, "g"))) keys.add(JSON.parse(`"${m[1]}"`));
    for (const m of s.matchAll(new RegExp(String.raw`\b(?:t|tr)\([^()"]*?\?\s*` + lit + String.raw`\s*:\s*` + lit, "g"))) {
      keys.add(JSON.parse(`"${m[1]}"`)); keys.add(JSON.parse(`"${m[2]}"`));
    }
  }
  return keys;
}
const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

afterEach(() => setLang("en"));

describe("French translations", () => {
  const keys = keysInSource();
  it("finds the UI strings", () => expect(keys.size).toBeGreaterThan(300));
  it("cover every UI string", () => expect([...keys].filter((k) => !(k in FR))).toEqual([]));
  it("keep the same placeholders", () => {
    expect(Object.entries(FR).filter(([en, fr]) => vars(en).join() !== vars(fr).join()).map(([en]) => en)).toEqual([]);
  });
});

describe("t", () => {
  it("falls back to English and fills placeholders", () => {
    expect(t("Moved to {x}", { x: "Done" })).toBe("Moved to Done");
    setLang("fr");
    expect(t("Moved to {x}", { x: "Terminé" })).toBe("Passé en « Terminé »");
    expect(t("not a key")).toBe("not a key");
  });
  it("formats times in French", () => {
    setLang("fr");
    const now = Date.parse("2026-01-01T12:00:00Z");
    expect(ago("2026-01-01T11:55:00Z", now)).toBe("il y a 5 min");
    expect(ago("2026-01-01T15:00:00Z", now)).toBe("dans 3 h");
    expect(duration(90)).toBe("1 h 30 min");
    expect(duration(60 * 36)).toBe("1,5 j");
  });
});
