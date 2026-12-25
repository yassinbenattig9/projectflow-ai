import react from "@vitejs/plugin-react";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build, type Plugin, type ResolvedConfig } from "vite";
import { LABELS, missing } from "../src/features/site/company";
import type * as Render from "../src/features/site/render";

/** On the English pages only: a French visitor's first page is the French one. Constant text, so one CSP hash covers it. */
export const FR_REDIRECT = `try { var f = document.documentElement.dataset.fr; if (f && (localStorage.getItem("pf-lang") || navigator.language.slice(0, 2).toLowerCase()) === "fr") location.replace(f + location.search + location.hash); } catch (e) {}`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** Stops a production build whose legal pages still have holes. */
export function checkLegal(env: Record<string, unknown>, holes: string[]) {
  if (env.VITE_ALLOW_DRAFT_LEGAL === "1" || !holes.length) return;
  throw new Error(`The legal pages are not finished, so this build is stopped. To complete:\n${holes.map((h) => `  - ${h}`).join("\n")}\n\nCompany details go in apps/web/src/features/site/company.ts. To publish anyway with a "draft" notice on the legal pages, set VITE_ALLOW_DRAFT_LEGAL=1.`);
}

/**
 * The public site as plain files: after the normal build, renders each page in both languages to dist/<path>/index.html.
 * dist/shell.html is the page for every other URL (the app). Also writes sitemap.xml and robots.txt.
 */
export function site(): Plugin {
  let cfg: ResolvedConfig, origin = "";
  let app: string[] = [];
  return {
    name: "pf-site",
    apply: "build",
    configResolved(c) {
      cfg = c;
      const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
      origin = String(c.env.VITE_SITE_URL ?? (host ? `https://${host}` : "")).replace(/\/+$/, "");
      checkLegal(c.env, [...missing().map((k) => `${k} (${LABELS[k].en})`), ...(origin ? [] : ["the public address of the site: environment variable VITE_SITE_URL, for example https://www.example.com"])]);
    },
    writeBundle(_, bundle) {
      // What the app needs at startup: main.tsx and its static imports, preloaded so that the small entry costs no extra round trip.
      const main = Object.values(bundle).find((f) => f.type === "chunk" && f.facadeModuleId?.endsWith("/src/main.tsx"));
      if (main?.type !== "chunk") throw new Error("pf-site: the chunk of src/main.tsx is missing from the build");
      const seen = new Set<string>();
      const add = (f: string) => { if (seen.has(f)) return; seen.add(f); const c = bundle[f]; if (c?.type === "chunk") c.imports.forEach(add); };
      add(main.fileName);
      app = [...seen];
    },
    async closeBundle() {
      const out = resolve(cfg.root, cfg.build.outDir), tmp = join(cfg.root, "node_modules/.pf-site");
      await build({
        root: cfg.root, mode: cfg.mode, configFile: false, logLevel: "warn", plugins: [react()],
        build: { ssr: "src/features/site/render.tsx", outDir: tmp, emptyOutDir: true, copyPublicDir: false },
        ssr: { noExternal: true },
      });
      const { PAGES, metaOf, render } = await import(pathToFileURL(join(tmp, "render.js")).href) as typeof Render;
      const template = readFileSync(join(out, "index.html"), "utf8");
      const write = (file: string, text: string) => { mkdirSync(dirname(join(out, file)), { recursive: true }); writeFileSync(join(out, file), text); };
      const fill = (html: string, head: string, redirect: string) => html.replace(/<!--site-meta-->[\s\S]*?<!--\/site-meta-->/, () => head).replace("<!--fr-redirect-->", () => redirect);

      const preload = app.filter((f) => !template.includes(`/${f}"`)).map((f) => `<link rel="modulepreload" crossorigin href="/${f}">`).join("\n    ");
      write("shell.html", fill(template, `<title>ProjectFlow</title>\n    ${preload}`, ""));

      for (const page of PAGES) for (const lang of ["en", "fr"] as const) {
        const m = metaOf(page.id, lang), body = await render(page, lang);
        const head = [
          `<title>${esc(m.title)}</title>`,
          `<meta name="description" content="${esc(m.description)}" />`,
          `<meta property="og:type" content="website" />`, `<meta property="og:site_name" content="ProjectFlow" />`,
          `<meta property="og:locale" content="${lang === "fr" ? "fr_FR" : "en_GB"}" />`,
          `<meta property="og:title" content="${esc(m.title)}" />`, `<meta property="og:description" content="${esc(m.description)}" />`,
          `<meta name="twitter:card" content="summary_large_image" />`,
          // search engines and link previews ignore relative addresses, so without a known origin these stay out
          ...(origin ? [
            `<link rel="canonical" href="${origin}${page[lang]}" />`, `<meta property="og:url" content="${origin}${page[lang]}" />`,
            `<meta property="og:image" content="${origin}/og-${lang}.png" />`, `<meta property="og:image:width" content="1200" />`, `<meta property="og:image:height" content="630" />`,
            `<link rel="alternate" hreflang="en" href="${origin}${page.en}" />`, `<link rel="alternate" hreflang="fr" href="${origin}${page.fr}" />`, `<link rel="alternate" hreflang="x-default" href="${origin}${page.en}" />`,
          ] : []),
          ...(page.id === "home" ? [`<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "WebSite", name: "ProjectFlow", inLanguage: lang, ...(origin && { url: origin + page[lang] }) })}</script>`] : []),
        ].join("\n    ");
        const html = fill(template, head, lang === "en" ? `<script>${FR_REDIRECT}</script>` : "")
          .replace(/<html lang="en"/, `<html lang="${lang}"${lang === "en" ? ` data-fr="${page.fr}"` : ""}`)
          .replace('<div id="root"></div>', () => `<div id="root" data-page="${lang}:${page.id}">${body}</div>`);
        for (const [, f] of html.matchAll(/"(\/assets\/[^"]+)"/g)) if (!existsSync(join(out, f!))) throw new Error(`pf-site: ${page[lang]} points to ${f}, which the build did not produce`);
        write(`${page[lang].slice(1)}/index.html`.replace(/^\//, ""), html);
      }

      if (origin) write("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${PAGES.flatMap((p) => (["en", "fr"] as const).map((x) =>
        `<url><loc>${origin}${p[x]}</loc><xhtml:link rel="alternate" hreflang="en" href="${origin}${p.en}"/><xhtml:link rel="alternate" hreflang="fr" href="${origin}${p.fr}"/></url>`)).join("\n")}\n</urlset>\n`);
      write("robots.txt", `User-agent: *\nDisallow: /app$\nDisallow: /app/\n${origin ? `Sitemap: ${origin}/sitemap.xml\n` : ""}`);
      rmSync(tmp, { recursive: true, force: true });
      cfg.logger.info(`pf-site: ${PAGES.length * 2} public pages${origin ? ` for ${origin}` : ", no site address: canonical links and sitemap left out"}`);
    },
  };
}

/** `vite preview` answers like the host does: a file when there is one, else the app shell. */
export function previewSite(): Plugin {
  return {
    name: "pf-site-preview",
    configurePreviewServer(server) {
      const out = resolve(server.config.root, server.config.build.outDir);
      server.middlewares.use((req, _res, next) => {
        const path = new URL(req.url ?? "/", "http://x").pathname;
        if (!/\.\w+$/.test(path)) req.url = existsSync(join(out, path, "index.html")) ? `${path.replace(/\/$/, "")}/index.html` : "/shell.html";
        next();
      });
    },
  };
}
