import type { ComponentType } from "react";
import { ARTICLES } from "./help/list";

export type Lang = "en" | "fr";
export interface PageDef {
  id: string;
  en: string;
  fr: string;
  /** Needs React in the browser (state or data). Every other page ships as plain HTML and CSS. */
  live?: boolean;
  load: () => Promise<{ default: ComponentType }>;
}

const legal = () => import("./Legal");
const help = () => import("./Help");

/** The public site. One URL per language, so search engines index both and a shared link keeps its language. */
export const PAGES: PageDef[] = [
  { id: "home", en: "/", fr: "/fr", load: () => import("../../pages/Landing") },
  { id: "pricing", en: "/pricing", fr: "/fr/tarifs", live: true, load: () => import("./Pricing") },
  { id: "security", en: "/security", fr: "/fr/securite", load: () => import("./Security") },
  { id: "status", en: "/status", fr: "/fr/statut", live: true, load: () => import("./Status") },
  { id: "changelog", en: "/changelog", fr: "/fr/nouveautes", load: () => import("./Changelog") },
  { id: "contact", en: "/contact", fr: "/fr/contact", load: () => import("./Contact") },
  { id: "help", en: "/help", fr: "/fr/aide", load: help },
  ...ARTICLES.map((a): PageDef => ({ id: `help/${a.id}`, en: `/help/${a.en}`, fr: `/fr/aide/${a.fr}`, load: help })),
  { id: "legal", en: "/legal", fr: "/fr/mentions-legales", load: legal },
  { id: "terms", en: "/terms", fr: "/fr/cgv", load: legal },
  { id: "privacy", en: "/privacy", fr: "/fr/confidentialite", load: legal },
  { id: "dpa", en: "/dpa", fr: "/fr/dpa", load: legal },
  { id: "cookies", en: "/cookies", fr: "/fr/cookies", load: legal },
];

/** The page and language of a URL, or null when the URL belongs to the app. */
export function findPage(pathname: string): { page: PageDef; lang: Lang } | null {
  const p = pathname.replace(/\/+$/, "") || "/";
  for (const page of PAGES) for (const lang of ["en", "fr"] as const) if (page[lang] === p) return { page, lang };
  return null;
}

export const pathOf = (id: string, lang: Lang) => {
  const page = PAGES.find((x) => x.id === id);
  if (!page) throw new Error(`No public page "${id}"`);
  return page[lang];
};
