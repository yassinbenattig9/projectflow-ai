import { createContext, useContext } from "react";
import { pathOf, type Lang, type PageDef } from "./routes";

/** Text in both languages. The type makes a missing translation a compile error; the copy loads only with its page, unlike lib/fr.ts. */
export interface Bi { en: string; fr: string }

/** French puts a space before : ; ? ! » % €. It must not break the line there. */
export const nbsp = (s: string) => s.replace(/ (?=[:;?!»%€](?:\s|$|[.,)*]))/g, "\u00a0").replace(/« /g, "«\u00a0");

export const SiteCtx = createContext<{ page: PageDef; lang: Lang } | null>(null);

/** `l` picks the page's language, `to` gives the URL of another public page in that language. */
export function useSite() {
  const site = useContext(SiteCtx);
  if (!site) throw new Error("useSite outside the public site");
  const { lang } = site;
  return { ...site, l: (x: Bi) => (lang === "fr" ? nbsp(x.fr) : x.en), to: (id: string) => pathOf(id, lang) };
}
