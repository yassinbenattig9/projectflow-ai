// Build only (scripts/site.ts): one public page as HTML.
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { SiteCtx } from "./ctx";
import type { Lang, PageDef } from "./routes";

export { metaOf } from "./meta";
export { PAGES } from "./routes";

export async function render(page: PageDef, lang: Lang) {
  const { default: Page } = await page.load();
  const tree = <SiteCtx value={{ page, lang }}><Page /></SiteCtx>;
  return page.live ? renderToString(tree) : renderToStaticMarkup(tree);
}
