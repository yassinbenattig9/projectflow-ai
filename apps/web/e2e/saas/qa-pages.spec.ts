// Every signed-in page, three widths, both themes and languages: no console error, failed request or sideways page scroll.
// QA_SHOTS=<folder> also saves a screenshot of each.
import { expect, test, type Page } from "@playwright/test";
import { world, type World } from "./qa-seed";
import { open, settled, watch, type User } from "./util";

const SHOTS = process.env.QA_SHOTS;
let w: World;
test.beforeAll(async () => { test.setTimeout(90_000); w = await world(); });

const staff = () => ["/app", "/app/tickets", `/app/tickets/${w.ticketIds[0]}`, "/app/tickets/new", "/app/board", "/app/work/list", "/app/work/calendar", "/app/work/timeline",
  "/app/projects", "/app/projects/new", `/app/projects/${w.projectId}`, `/app/projects/${w.projectId}?tab=tasks`, "/app/portfolio", "/app/workload", "/app/my-work", "/app/approvals",
  "/app/kb", `/app/kb/${w.articleSlug}`, "/app/kb/new", "/app/time", "/app/reports", "/app/settings", "/app/settings/members", "/app/settings/organization", "/app/automations",
  "/app/automations/new", "/app/fields", "/app/autopilot", "/app/plan", "/app/contacts", "/app/files", "/app/email", "/app/developers"];
const requester = () => ["/app", "/app/tickets", `/app/tickets/${w.ticketIds[0]}`, "/app/tickets/new", "/app/projects", "/app/kb", `/app/kb/${w.articleSlug}`, "/app/settings"];

async function visit(page: Page, user: User, paths: string[], tag: string, lang: "en" | "fr", theme: "light" | "dark", width: number) {
  await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
  const problems = watch(page);
  await open(page, user, "/favicon.svg");
  await page.evaluate(([l, t]) => { localStorage.setItem("pf-lang", l!); localStorage.setItem("pf-theme", t!); }, [lang, theme]);
  const bad: string[] = [];
  for (const path of paths) {
    const before = problems.length;
    await page.goto(path);
    await settled(page).catch(() => bad.push(`${path}: still loading`));
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (over > 1) bad.push(`${path}: page scrolls sideways by ${over}px`);
    for (const p of problems.slice(before)) bad.push(`${path}: ${p.slice(0, 400)}`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${tag}-${width}-${lang}-${theme}${path.replace(/[0-9a-f-]{36}/g, "id").replace(/[^a-z0-9]+/gi, "_")}.png`, fullPage: true });
  }
  expect(bad).toEqual([]);
}

for (const [width, lang, theme] of [[1440, "en", "light"], [1024, "fr", "dark"], [390, "en", "dark"], [390, "fr", "light"]] as const) {
  test(`staff pages at ${width} ${lang} ${theme}`, async ({ page }) => { test.setTimeout(150_000); await visit(page, w.admin, staff(), "admin", lang, theme, width); });
  test(`requester pages at ${width} ${lang} ${theme}`, async ({ page }) => { test.setTimeout(90_000); await visit(page, w.requester, requester(), "req", lang, theme, width); });
}
