// The public site and a keyboard and names pass on the main screens. Needs a BUILT copy (public pages are prerendered).
// No axe in the project: the checks below cover names, labels, alt text, ids, language and the page title only.
import { expect, test, type Page } from "@playwright/test";
import { PAGES } from "../../src/features/site/routes";
import { world, type World } from "./qa-seed";
import { open, settled, WEB, watch } from "./util";

const SHOTS = process.env.QA_SHOTS;
const LANGS = ["en", "fr"] as const;

/** Things a screen reader cannot use. */
const nameless = (page: Page) => page.evaluate(() => {
  const bad: string[] = [], seen = new Set<string>();
  const visible = (e: Element) => !!(e as HTMLElement).checkVisibility?.({ checkVisibilityCSS: true }) && !e.closest("[aria-hidden=true],[inert]");
  const name = (e: Element) => (e.getAttribute("aria-label") || (e.getAttribute("aria-labelledby") ?? "").split(" ").map((i) => document.getElementById(i)?.textContent ?? "").join("")
    || (e as HTMLInputElement).labels?.[0]?.textContent || e.textContent || e.getAttribute("title") || e.querySelector("img")?.alt || "").trim();
  for (const e of document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=switch]")) if (visible(e) && !name(e)) bad.push(`no name: ${e.outerHTML.slice(0, 120)}`);
  for (const e of document.querySelectorAll("img:not([alt])")) bad.push(`no alt: ${e.outerHTML.slice(0, 100)}`);
  for (const e of document.querySelectorAll("[id]")) { if (seen.has(e.id)) bad.push(`duplicate id: ${e.id}`); seen.add(e.id); }
  if (!document.documentElement.lang) bad.push("no lang");
  if (!document.title) bad.push("no title");
  if (document.querySelectorAll("h1").length !== 1) bad.push(`${document.querySelectorAll("h1").length} h1`);
  return bad;
});
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const [width, js, scheme] of [[1440, true, "light"], [390, true, "dark"], [1024, false, "light"], [390, false, "light"]] as const) {
  test(`every public page in both languages at ${width}${js ? "" : " without JavaScript"}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ baseURL: WEB, javaScriptEnabled: js, colorScheme: scheme, viewport: { width, height: width < 500 ? 844 : 900 }, locale: "en-US" });
    const page = await context.newPage();
    const problems = watch(page);
    const bad: string[] = [], links = new Set<string>();
    for (const def of PAGES) for (const lang of LANGS) {
      const before = problems.length;
      await page.goto(def[lang]);
      if (js) await page.waitForLoadState("networkidle");
      await expect(page.locator("h1"), def[lang]).toBeVisible();
      expect(await page.locator("html").getAttribute("lang"), def[lang]).toBe(lang);
      // with JavaScript off Chromium reports every script it was told not to run as a failed "csp" request
      const over = await sideways(page);
      if (over > 1) bad.push(`${def[lang]}: scrolls sideways by ${over}px`);
      bad.push(...(await nameless(page)).map((b) => `${def[lang]}: ${b}`), ...problems.slice(before).filter((p) => js || !p.endsWith(" csp")).map((p) => `${def[lang]}: ${p}`));
      for (const href of await page.locator("a[href]").evaluateAll((a) => a.map((x) => x.getAttribute("href")!))) links.add(`${def[lang]} -> ${href}`);
      if (SHOTS && js) await page.screenshot({ path: `${SHOTS}/site-${width}-${scheme}${def[lang].replace(/\W+/g, "_")}.png`, fullPage: true });
    }
    const paths = new Set(PAGES.flatMap((p) => [p.en, p.fr]));
    for (const link of links) {
      const [from, href] = link.split(" -> ") as [string, string];
      if (/^(mailto:|tel:|https?:)/.test(href)) continue;
      const [path, hash] = href.split("#") as [string, string?];
      if (path && !paths.has(path) && !/^\/(login|signup|developers)(\?|$)/.test(path)) bad.push(`${from}: dead link ${href}`);
      if (hash && !path) { await page.goto(from); if (!await page.locator(`[id="${hash}"]`).count()) bad.push(`${from}: no anchor #${hash}`); }
    }
    expect(bad).toEqual([]);
    await context.close();
  });
}

test("language and theme switches are remembered; a French browser gets French", async ({ page, browser }) => {
  await page.goto("/pricing");
  await page.locator('[data-lang="fr"]').first().click();
  await expect(page).toHaveURL(/\/fr\/tarifs$/);
  await page.locator("[data-theme-toggle]").first().click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.goto("/fr/securite");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.locator('[data-lang="en"]').first().click();
  await expect(page).toHaveURL(/\/security$/);
  const context = await browser.newContext({ baseURL: WEB, locale: "fr-FR" });
  const fr = await context.newPage();
  await fr.goto("/pricing");
  await expect(fr).toHaveURL(/\/fr\/tarifs$/);
  await fr.goto("/");
  await expect(fr).toHaveURL(/\/fr$/);
  await context.close();
});

/** Tabs through the page: every stop must be on screen and show that it has focus, and the walk must not get stuck. */
async function tabWalk(page: Page, stops = 40) {
  const bad: string[] = [];
  const seen: string[] = [];
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press("Tab");
    const s = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null;
      if (!e || e === document.body) return null;
      const ringed = (x: Element | null) => { if (!x) return false; const c = getComputedStyle(x); return (c.outlineStyle !== "none" && parseFloat(c.outlineWidth) > 0) || c.boxShadow !== "none"; };
      // a ring may sit on the wrapper (composer, card around a radio) or show as an underline
      const shown = [e, e.parentElement, e.parentElement?.parentElement ?? null, e.closest("label"), e.closest(".card")].some(ringed) || getComputedStyle(e).textDecorationLine.includes("underline");
      const r = e.getBoundingClientRect();
      return { what: e.outerHTML, shown, off: r.width < 1 || r.bottom < 0 || r.right < 0 || r.left > innerWidth };
    });
    if (!s) continue;
    if (!s.shown) bad.push(`no visible focus: ${s.what.slice(0, 110)}`);
    if (s.off) bad.push(`focus off screen: ${s.what.slice(0, 110)}`);
    seen.push(s.what);
  }
  if (new Set(seen.slice(-8)).size === 1) bad.push(`focus is stuck on ${seen.at(-1)}`);
  return [...new Set(bad)];
}

let w: World;
test("keyboard and names: landing, login, home, tickets, ticket, board, settings", async ({ page }) => {
  test.setTimeout(150_000);
  w = await world();
  const bad: string[] = [];
  for (const path of ["/", "/login"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    bad.push(...[...await nameless(page), ...await tabWalk(page, 25)].map((b) => `${path}: ${b}`));
  }
  await open(page, w.admin);
  for (const path of ["/app", "/app/tickets", `/app/tickets/${w.ticketIds[0]}`, "/app/board", "/app/settings"]) {
    await page.goto(path);
    await settled(page);
    bad.push(...[...await nameless(page), ...await tabWalk(page)].map((b) => `${path.replace(/[0-9a-f-]{36}/, "id")}: ${b}`));
  }
  expect(bad).toEqual([]);
});
