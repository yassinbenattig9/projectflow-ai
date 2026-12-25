import { createRoot, hydrateRoot } from "react-dom/client";
import { SiteCtx } from "./ctx";
import type { Lang, PageDef } from "./routes";

/** Starts React on a public page: over its HTML when it was prerendered, else from nothing (dev). */
export async function mount(root: HTMLElement, page: PageDef, lang: Lang, ready: boolean) {
  const { default: Page } = await page.load();
  const tree = <SiteCtx value={{ page, lang }}><Page /></SiteCtx>;
  if (ready) hydrateRoot(root, tree);
  else createRoot(root).render(tree);
}
