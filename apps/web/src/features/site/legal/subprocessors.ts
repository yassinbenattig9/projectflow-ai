import type { Bi } from "../ctx";

/** Region the API functions run in. Vercel's default is Washington (iad1); site.test.ts checks this against apps/api/vercel.json. */
export const API_REGION = "fra1" as "iad1" | "fra1";
const region: Bi = API_REGION === "fra1" ? { en: "Frankfurt, Germany", fr: "Francfort (Allemagne)" } : { en: "United States (Washington)", fr: "États-Unis (Washington)" };

/** Read on each provider's own site on this date. Check again and update it when a provider changes. */
export const CHECKED = "2026-12-24";
export const SUBPROCESSORS: { name: string; role: Bi; where: Bi; transfer: Bi; url: string }[] = [
  { name: "Supabase Pte. Ltd.", url: "https://supabase.com/legal/dpa",
    role: { en: "Database, files, sign-in", fr: "Base de données, fichiers, connexion" },
    where: { en: "Stored in Frankfurt, Germany (AWS). Technical support may access it from other countries", fr: "Stockage à Francfort, Allemagne (AWS). Le support technique peut y accéder depuis d'autres pays" },
    transfer: { en: "Standard contractual clauses", fr: "Clauses contractuelles types" } },
  { name: "Vercel Inc.", url: "https://vercel.com/legal/dpa",
    role: { en: "Hosting of the website and of the server functions", fr: "Hébergement du site et des fonctions serveur" },
    where: { en: `Server functions: ${region.en}. Pages: worldwide network`, fr: `Fonctions serveur : ${region.fr}. Pages : réseau mondial` },
    transfer: { en: "Standard contractual clauses, EU-US Data Privacy Framework", fr: "Clauses contractuelles types, cadre de protection des données UE–États-Unis" } },
  { name: "Groq", url: "https://console.groq.com/docs/legal/customer-data-processing-addendum",
    role: { en: "Artificial intelligence features", fr: "Fonctions d'intelligence artificielle" },
    where: { en: "United States and other countries where Groq operates. Texts are not kept, except up to 30 days to investigate a fault or abuse", fr: "États-Unis et autres pays où Groq opère. Les textes ne sont pas conservés, sauf 30 jours au plus pour analyser une panne ou un abus" },
    transfer: { en: "Standard contractual clauses", fr: "Clauses contractuelles types" } },
  { name: "Plus Five Five, Inc. (Resend)", url: "https://resend.com/legal/dpa",
    role: { en: "Sending and receiving email", fr: "Envoi et réception des e-mails" },
    where: { en: "United States", fr: "États-Unis" },
    transfer: { en: "Standard contractual clauses, EU-US Data Privacy Framework", fr: "Clauses contractuelles types, cadre de protection des données UE–États-Unis" } },
  { name: "Stripe Payments Europe, Limited", url: "https://stripe.com/legal/dpa",
    role: { en: "Payments and invoices. Billing data only, never the content of a workspace", fr: "Paiements et factures. Données de facturation seulement, jamais le contenu d'un espace" },
    where: { en: "Ireland and United States", fr: "Irlande et États-Unis" },
    transfer: { en: "EU-US Data Privacy Framework, standard contractual clauses", fr: "Cadre de protection des données UE–États-Unis, clauses contractuelles types" } },
];

export const subprocessorTable = (lang: keyof Bi) => {
  const head = lang === "fr" ? ["Prestataire", "Rôle", "Lieu", "Garantie pour les transferts hors UE"] : ["Provider", "Role", "Location", "Safeguard for transfers outside the EU"];
  const row = (c: string[]) => `| ${c.join(" | ")} |`;
  return [row(head), row(head.map(() => "---")), ...SUBPROCESSORS.map((s) => row([`[${s.name}](${s.url})`, s.role[lang], s.where[lang], s.transfer[lang]]))].join("\n");
};
