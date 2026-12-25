import type { Bi } from "../ctx";

/** Help articles, in reading order. Slugs per language; the text is in <id>.en.md and <id>.fr.md. */
export const ARTICLES = [
  { id: "start", en: "create-your-workspace", fr: "creer-votre-espace" },
  { id: "invite", en: "invite-your-team", fr: "inviter-votre-equipe" },
  { id: "routing", en: "how-tickets-are-assigned", fr: "attribution-des-tickets" },
  { id: "sla", en: "set-response-times", fr: "delais-de-reponse" },
  { id: "portal", en: "customer-portal-and-widget", fr: "portail-client-et-widget" },
  { id: "import", en: "import-your-data", fr: "importer-vos-donnees" },
  { id: "notifications", en: "quieter-notifications", fr: "moins-de-notifications" },
  { id: "ai", en: "ai-limits", fr: "limites-de-l-ia" },
  { id: "billing", en: "change-seats-or-cancel", fr: "places-et-resiliation" },
  { id: "export", en: "export-or-delete-your-data", fr: "exporter-ou-supprimer-vos-donnees" },
] as const;
export type ArticleId = (typeof ARTICLES)[number]["id"];
export type Titles = Record<ArticleId, { title: Bi; lead: Bi }>;
