// Fails the build when startup JavaScript grows past its budget. Run after `vite build`: pnpm --filter @pf/web check:size
import { readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";

// The public pages are HTML: index.html loads only the small entry. shell.html starts the app.
const PAGES = [
  { file: "index.html", name: "public home", chunk: 20 * 1024, initial: 40 * 1024 },
  { file: "shell.html", name: "app", chunk: 100 * 1024, initial: 700 * 1024 }, // mostly vendors; French loads apart
];
const dist = new URL("../dist/", import.meta.url);
const size = (f) => statSync(new URL(f, dist)).size;
const gz = (f) => gzipSync(readFileSync(new URL(f, dist))).length;
const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
let bad = false;

for (const p of PAGES) {
  const html = readFileSync(new URL(p.file, dist), "utf8");
  const files = [...html.matchAll(/<(?:script type="module"[^>]*src|link rel="modulepreload"[^>]*href)="\/([^"]+\.js)"/g)].map((m) => m[1]);
  if (!files.length) throw new Error(`check-size: no script in dist/${p.file}, run the build first`);
  console.log(`\n${p.name} (${p.file})`);
  for (const f of files) console.log(`${kb(size(f)).padStart(10)}  ${kb(gz(f)).padStart(9)} gz  ${f}`);
  // vendors have their own chunks and are counted in the total only
  const own = Math.max(...files.filter((f) => !/\/(react|supabase|query|charts)-/.test(f)).map(size));
  const total = files.reduce((n, f) => n + size(f), 0);
  console.log(`largest own chunk ${kb(own)} (max ${kb(p.chunk)}), initial ${kb(total)} / ${kb(files.reduce((n, f) => n + gz(f), 0))} gz (max ${kb(p.initial)})`);
  if (own > p.chunk || total > p.initial) { console.error(`check-size: ${p.name} over budget`); bad = true; }
}
if (bad) process.exit(1);
