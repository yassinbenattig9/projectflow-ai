// Takes the product pictures of the public site again, from the local app with its demo data. Needs cwebp.
//   pnpm --filter @pf/web exec node scripts/shots.mjs [ticket|board|portal|og]
// Starts the app by itself against the local Supabase; set BASE to use one that already runs.
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "vite";

const server = process.env.BASE ? null : await (await createServer({ mode: "localstack", server: { port: 5477, host: "127.0.0.1" } })).listen();
const BASE = process.env.BASE ?? server.resolvedUrls.local[0].replace(/\/$/, "");
const out = new URL("../src/features/site/shots/", import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), "pf-shots-"));
const only = process.argv[2];

// The seed leaves the portal closed, so its public answers are given here: same articles as the seed's knowledge base.
const portal = (lang) => ({ name: "Atlas Group", accent: "#0f766e", logo: null, branding: false, articles: true, form: "", fields: [],
  welcome: "Search our articles, or write to us. We answer by email.", welcome_fr: "Consultez nos articles ou écrivez-nous. Nous répondons par e-mail." });
const articles = {
  en: [["Sage: VAT calculated wrongly on credit notes", "How to check the tax code before you post the credit note."]],
  fr: [["Se connecter au VPN depuis chez soi", "Installer le client et ouvrir une session."], ["Outlook demande sans arrêt votre mot de passe", "Effacer l'ancien mot de passe enregistré."]],
};

const SHOTS = [
  { name: "ticket", seat: "sarah", path: async (page) => page.goto(`${BASE}/app/tickets?q=Sage`), then: async (page) => { await page.getByText(/Sage payroll run blocked/).filter({ visible: true }).first().click(); await page.waitForURL(/tickets\/.+/); await page.getByText(/^0\.\d\d$/).first().waitFor(); } },
  { name: "board", seat: "karim", path: async (page) => page.goto(`${BASE}/app/board`) },
  { name: "portal", path: async (page) => page.goto(`${BASE}/p/atlas`) },
];

const browser = await chromium.launch();
for (const lang of ["en", "fr"]) for (const theme of ["light", "dark"]) for (const s of SHOTS) {
  if (only && s.name !== only) continue;
  const ctx = await browser.newContext({ viewport: s.seat ? { width: 1280, height: 800 } : { width: 960, height: 600 }, deviceScaleFactor: s.seat ? 1.5 : 2, locale: lang === "fr" ? "fr-FR" : "en-GB", timezoneId: "Europe/Paris", reducedMotion: "reduce" });
  await ctx.addInitScript(([l, th]) => { localStorage.setItem("pf-lang", l); localStorage.setItem("pf-theme", th); }, [lang, theme]);
  await ctx.route(/\/portal\/atlas/, (r) => r.fulfill({ headers: { "access-control-allow-origin": "*" }, json: /search|articles/.test(r.request().url()) ? { articles: articles[lang].map(([title, summary], i) => ({ slug: `a${i}`, title, summary, snippet: "" })) } : portal(lang) }));
  // the API is not running: its answer for a ticket without a draft, the usual state
  await ctx.route(/\/v1\/autopilot\//, (r) => r.fulfill({ headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, json: { mode: "suggest", run: null } }));
  const page = await ctx.newPage();
  if (s.seat) { await page.goto(`${BASE}/login?as=${s.seat}`); await page.waitForURL(/\/app/, { timeout: 20_000 }); }
  await s.path(page);
  await page.waitForTimeout(2500);
  await s.then?.(page);
  await page.waitForTimeout(2500);
  const png = join(tmp, "x.png");
  await page.screenshot({ path: png });
  execFileSync("cwebp", ["-quiet", "-q", "82", png, "-o", join(out, `${s.name}-${lang}-${theme}.webp`)]);
  console.log(s.name, lang, theme);
  await ctx.close();
}

// The picture shown when a link is shared: the landing's before and after, in the brand's colours.
const OG = { en: ["Who's on the payroll thing?", "Already", "handled.", "Service desk and projects in one place"], fr: ["Qui s'occupe du souci de paie ?", "Déjà", "pris en charge.", "Centre de services et projets au même endroit"] };
for (const [lang, [before, a, b, line]] of Object.entries(OG)) {
  if (only && only !== "og") continue;
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.goto(`${BASE}/`); // for the fonts
  await page.setContent(`<link href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600&family=Newsreader:ital,opsz,wght@1,6..72,400&display=block" rel="stylesheet">
    <style>*{box-sizing:border-box;margin:0}body{display:grid;grid-template-columns:1fr 1fr;height:630px;font:500 30px/1.3 "Instrument Sans";letter-spacing:-.03em}div{padding:64px 56px;display:flex;flex-direction:column;justify-content:space-between}h1{font-size:74px;line-height:1.03;font-weight:500;letter-spacing:-.045em}em{font-family:Newsreader;font-weight:400;color:#ff7a92}</style>
    <div style="background:#f6f7f9;color:#0e1a2b"><span style="display:flex;align-items:center;gap:14px;font-size:34px;font-weight:600"><svg width="44" height="44" viewBox="4.5 5 23 23"><g fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6.5 15.5H12c3.2 0 4.3-6.5 8.5-6.5H23"/><path d="M12 15.5c3.2 0 4.3 6.5 8.5 6.5"/></g><circle cx="23.5" cy="22" r="3.2" fill="#ff4f6d"/></svg>ProjectFlow</span><h1>${before}</h1></div>
    <div style="background:#0e1a2b;color:#f1f3f7"><span style="color:#aeb9ca;font-weight:400">${line}</span><h1>${a} <em>${b}</em></h1></div>`, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: new URL(`../public/og-${lang}.png`, import.meta.url).pathname });
  await page.close();
}
await browser.close();
rmSync(tmp, { recursive: true, force: true });
await server?.close();
