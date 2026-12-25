// First script of every page. Public pages arrive as HTML and need almost no JavaScript; every other URL starts the app.
import "../../styles.css";
import { findPage } from "./routes";

const save = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };
const root = document.getElementById("root")!;
const hit = findPage(location.pathname);

if (!hit) {
  root.textContent = ""; // a host that answers app URLs with the home page must not flash it
  void import("../../main");
} else {
  const { page, lang } = hit;
  document.documentElement.lang = lang;
  document.addEventListener("click", (e) => {
    const el = (e.target as Element).closest<HTMLElement>("[data-lang],[data-theme-toggle]");
    if (!el) return;
    if (el.dataset.lang) save("pf-lang", el.dataset.lang); // the app opens in the language of the page you came from
    else save("pf-theme", document.documentElement.classList.toggle("dark") ? "dark" : "light");
  });
  // prerendered static pages are finished; live ones hydrate; in dev nothing is prerendered, so all render here
  const ready = root.dataset.page === `${lang}:${page.id}`;
  if (page.live || !ready) void import("./mount").then((m) => m.mount(root, page, lang, ready)); // apart, so static pages never load React
}
