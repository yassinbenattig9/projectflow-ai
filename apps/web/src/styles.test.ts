import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
type Tokens = Record<string, string>;
const block = (from: string, to: string): Tokens => {
  const at = css.indexOf(from);
  if (at < 0) throw new Error(`${from} not found in styles.css`);
  return Object.fromEntries([...css.slice(at, css.indexOf(to, at)).matchAll(/--color-([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
};
const light = block("@theme static", "--font-sans"), dark = { ...light, ...block("html.dark {", "\n  }") }, navy = block(".navy {", "\n  }");
const THEMES: Record<string, Tokens> = { light, dark, "navy in light": { ...light, ...navy }, "navy in dark": { ...dark, ...navy } };

type Rgb = [number, number, number];
type Rgba = [...Rgb, number];
function color(tokens: Tokens, name: string): Rgba {
  const v = tokens[name] ?? "";
  const ref = v.match(/^var\(--color-([\w-]+)\)$/);
  if (ref) return color(tokens, ref[1]!);
  if (/^#[0-9a-f]{6}$/i.test(v)) return [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16)).concat(1) as Rgba;
  const rgb = v.match(/^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/);
  if (!rgb) throw new Error(`--color-${name}: can't read "${v}"`);
  return rgb.slice(1).map(Number) as Rgba;
}
const over = ([r, g, b, a]: Rgba, under: Rgb): Rgb => [r, g, b].map((x, i) => x * a + under[i]! * (1 - a)) as Rgb;
const lum = (c: Rgb) => { const [r, g, b] = c.map((x) => { const v = x / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }) as Rgb; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: Rgb, b: Rgb) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number]; return (hi + 0.05) / (lo + 0.05); };

const WHITE: Rgba = [255, 255, 255, 1];
/** Every pair the screens use, as [what, foreground, background, minimum]. */
function pairs(tokens: Tokens, theme: string) {
  const c = (n: string) => color(tokens, n);
  const solid = (n: string) => c(n).slice(0, 3) as Rgb;
  const surfaces: [string, Rgb][] = ["paper", "surface", "raised"].map((n) => [n, solid(n)]);
  if (theme.startsWith("navy")) surfaces.push(["card", over([255, 255, 255, 0.05], solid("paper"))], ["field", over([255, 255, 255, 0.06], solid("paper"))]);
  const out: [string, Rgb, Rgb, number][] = [];
  for (const [name, bg] of surfaces) {
    const [r, g, b] = c("fg");
    for (const tint of [0, 0.04, 0.06]) { // rows under the pointer, chips
      const on = over([r, g, b, tint], bg), where = `${name}${tint ? ` + ${tint * 100}% fg` : ""}`;
      for (const text of ["fg", "mute", "dim", "bad", "warn", "ok", "rose-ink"]) out.push([`${text} on ${where}`, solid(text), on, 4.5]);
      for (const mark of Object.keys(tokens).filter((n) => n.startsWith("dot-")).concat("focus")) out.push([`${mark} on ${where}`, solid(mark), on, 3]);
    }
    out.push([`field-line on ${name}`, solid("field-line"), bg, 3]);
    for (const tone of ["bad", "warn", "ok"]) {
      out.push([`${tone} on ${tone}-soft over ${name}`, solid(tone), over(c(`${tone}-soft`), bg), 4.5]);
      const [x, y, z] = c(tone);
      out.push([`${tone} on 10% ${tone} over ${name}`, solid(tone), over([x, y, z, 0.1], bg), 4.5]);
    }
  }
  out.push(["on-ink on ink", solid("on-ink"), solid("ink"), 4.5]);
  for (const n of ["rose-solid", "rose-solid-hover"]) out.push([`white on ${n}`, over(WHITE, [0, 0, 0]), solid(n), 4.5]);
  return out;
}

describe("colour contrast", () => {
  it("measures correctly", () => { expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21); expect(contrast([255, 255, 255], [255, 79, 109])).toBeCloseTo(3.19, 1); });
  for (const [theme, tokens] of Object.entries(THEMES)) {
    it(`${theme}: text 4.5:1, borders, focus and dots 3:1`, () => {
      const all = pairs(tokens, theme);
      expect(all.length).toBeGreaterThanOrEqual(150);
      expect(all.map(([what, fg, bg, min]) => ({ what, ratio: contrast(fg, bg), min })).filter((x) => x.ratio < x.min).map((x) => `${x.what}: ${x.ratio.toFixed(2)} < ${x.min}`)).toEqual([]);
    });
  }
});
