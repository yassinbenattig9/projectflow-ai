import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { onAccent } from "./api";

it("keeps text on any accent colour readable (4.5:1)", () => {
  const lum = (h: string) => { const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(h.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
  for (const c of ["#0e1a2b", "#ffffff", "#ff4f6d", "#777777", "#ffe600", "#d92546", "#3e6fd8"]) {
    const [a, b] = [lum(c), lum(onAccent(c))].sort((x, y) => y - x);
    expect((a! + 0.05) / (b! + 0.05), c).toBeGreaterThanOrEqual(4.5);
  }
});

const web = join(__dirname, "../../..");
it("lets only /embed be framed", () => {
  const j = JSON.parse(readFileSync(join(web, "vercel.json"), "utf8")) as { rewrites: { source: string }[]; headers: { source: string; headers: { key: string }[] }[] };
  const on = (path: string) => j.headers.filter((h) => new RegExp(`^${h.source}$`).test(path)).flatMap((h) => h.headers.map((x) => x.key));
  for (const p of ["/", "/app", "/p/acme", "/login", "/widget.js"]) expect(on(p), p).toEqual(expect.arrayContaining(["X-Frame-Options", "Content-Security-Policy"]));
  expect(on("/embed/acme")).not.toContain("X-Frame-Options");
  expect(on("/embed/acme")).not.toContain("Content-Security-Policy");
  expect(j.rewrites[0]!.source).toBe("/embed/:slug");
});

it("ships a small widget that never writes HTML", () => {
  const s = readFileSync(join(web, "public/widget.js"), "utf8");
  expect(s.length).toBeLessThan(10_000);
  expect(s).not.toMatch(/innerHTML|document\.write|eval/);
});
