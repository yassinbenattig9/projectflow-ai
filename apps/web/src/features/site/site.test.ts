import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { checkLegal } from "../../../scripts/site";
import { FEATURE_LABELS } from "../billing/labels";
import { LABELS } from "./company";
import { ARTICLES } from "./help/list";
import { API_REGION } from "./legal/subprocessors";
import { metaOf } from "./meta";
import { FEATURES } from "./Pricing";
import { PAGES, findPage } from "./routes";
import { render } from "./render";

it("gives each page one URL per language, and leaves the app's URLs alone", () => {
  const urls = PAGES.flatMap((p) => [p.en, p.fr]);
  expect(new Set(urls).size).toBe(urls.length);
  expect(findPage("/fr/tarifs/")).toMatchObject({ lang: "fr", page: { id: "pricing" } });
  for (const app of ["/app", "/login", "/signup", "/p/atlas", "/developers"]) expect(findPage(app)).toBeNull();
});

it.each(PAGES.flatMap((p) => [[p.en, p, "en"], [p.fr, p, "fr"]] as const))("renders %s with working links and nothing left to fill in", async (_, page, lang) => {
  const html = await render(page, lang);
  expect(html).toContain("<h1");
  expect(html).not.toMatch(/\{\w+\}|page:|undefined|—/);
  const app = ["/login", "/signup", "/developers"];
  for (const [, href] of html.matchAll(/href="(\/[^"#]*)"/g)) expect(app.includes(href!) || findPage(href!), href).toBeTruthy();
  const m = metaOf(page.id, lang);
  expect(m.title.length).toBeLessThanOrEqual(75);
  expect(m.description.length).toBeLessThanOrEqual(165);
});

it("names every company detail used in the legal texts", () => {
  const known = new Set([...Object.keys(LABELS), "subprocessors", "checked"]);
  const files = import.meta.glob<string>(["./legal/*.md", "./help/*.md"], { eager: true, query: "?raw", import: "default" });
  expect(Object.keys(files)).toHaveLength(10 + ARTICLES.length * 2);
  for (const [f, text] of Object.entries(files)) for (const [, k] of text.matchAll(/\{(\w+)\}/g)) expect(known.has(k!), `${f}: ${k}`).toBe(true);
});

it("sells the same features as the billing screen", () => {
  expect(FEATURES.map(([k]) => k)).toEqual(FEATURE_LABELS.map(([k]) => k));
});

it("states the region the API really runs in", () => {
  const { regions } = JSON.parse(readFileSync(new URL("../../../../api/vercel.json", import.meta.url), "utf8")) as { regions?: string[] };
  expect(regions ?? ["iad1"]).toEqual([API_REGION]); // changed the region? update legal/subprocessors.ts and LEGAL_DATE
});

it("refuses to publish unfinished legal pages, unless told to", () => {
  expect(() => checkLegal({}, ["siren (SIREN)"])).toThrow(/siren[\s\S]*VITE_ALLOW_DRAFT_LEGAL=1/);
  expect(() => checkLegal({ VITE_ALLOW_DRAFT_LEGAL: "1" }, ["siren"])).not.toThrow();
  expect(() => checkLegal({}, [])).not.toThrow();
});
