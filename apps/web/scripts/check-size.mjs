// Fails the build when startup JavaScript grows past its budget. Run after `vite build`: pnpm --filter @pf/web check:size
import { readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";

const ENTRY_MAX = 350 * 1024; // the entry chunk alone
const INITIAL_MAX = 800 * 1024; // everything index.html loads up front (entry + modulepreloads): vendors + translations today
const dist = new URL("../dist/", import.meta.url);
const html = readFileSync(new URL("index.html", dist), "utf8");
const entry = html.match(/<script type="module"[^>]*src="\/([^"]+\.js)"/)?.[1];
if (!entry) throw new Error("check-size: no entry script in dist/index.html — run the build first");
const preloads = [...html.matchAll(/<link rel="modulepreload"[^>]*href="\/([^"]+\.js)"/g)].map((m) => m[1]);

const size = (f) => statSync(new URL(f, dist)).size;
const gz = (f) => gzipSync(readFileSync(new URL(f, dist))).length;
const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
const files = [entry, ...preloads];
for (const f of files) console.log(`${kb(size(f)).padStart(10)}  ${kb(gz(f)).padStart(9)} gz  ${f}`);
const total = files.reduce((n, f) => n + size(f), 0);
console.log(`entry ${kb(size(entry))} (max ${kb(ENTRY_MAX)}), initial ${kb(total)} / ${kb(files.reduce((n, f) => n + gz(f), 0))} gz (max ${kb(INITIAL_MAX)})`);

const over = [size(entry) > ENTRY_MAX && "entry chunk", total > INITIAL_MAX && "initial JS"].filter(Boolean);
if (over.length) { console.error(`check-size: ${over.join(" and ")} over budget`); process.exit(1); }
