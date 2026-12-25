import type { Bi } from "./ctx";
import { TITLES } from "./help/titles";

/** Title and description of each public page, for browsers and search engines. Build only: the browser never loads this file. */
const PAGES: Record<string, { title: Bi; text: Bi }> = {
  home: { title: { en: "ProjectFlow: service desk and projects in one place", fr: "ProjectFlow : centre de services et projets au même endroit" }, text: { en: "Each request goes to the right person, with a deadline. Projects, time sheets and a customer portal in the same tool. From €15 per agent, free requesters.", fr: "Chaque demande va à la bonne personne, avec une échéance. Projets, temps passé et portail client dans le même outil. Dès 15 € HT par technicien, demandeurs gratuits." } },
  pricing: { title: { en: "Pricing", fr: "Tarifs" }, text: { en: "Four plans, priced per agent and excluding VAT. Requesters are free, AI never adds a charge, and the trial needs no card.", fr: "Quatre offres, prix HT par technicien. Demandeurs gratuits, aucun supplément pour l'IA, essai sans carte bancaire." } },
  security: { title: { en: "Security", fr: "Sécurité" }, text: { en: "How ProjectFlow protects your data, where it is stored, and what we do not have yet.", fr: "Comment ProjectFlow protège vos données, où elles sont stockées, et ce que nous n'avons pas encore." } },
  status: { title: { en: "Service status", fr: "État du service" }, text: { en: "A live check of ProjectFlow, made from your browser.", fr: "Une vérification en direct de ProjectFlow, faite depuis votre navigateur." } },
  changelog: { title: { en: "Changelog", fr: "Nouveautés" }, text: { en: "What changed in ProjectFlow, and when.", fr: "Ce qui a changé dans ProjectFlow, et quand." } },
  contact: { title: { en: "Contact us", fr: "Nous contacter" }, text: { en: "Sales, help with a workspace, personal data and security: who to write to.", fr: "Commercial, aide, données personnelles et sécurité : à qui écrire." } },
  help: { title: { en: "Help", fr: "Aide" }, text: { en: "Short articles: set up a workspace, invite people, import data, change seats or cancel.", fr: "Des articles courts : créer un espace, inviter, importer, changer les sièges ou résilier." } },
  legal: { title: { en: "Legal notice", fr: "Mentions légales" }, text: { en: "Publisher and host of the ProjectFlow website.", fr: "Éditeur et hébergeur du site ProjectFlow." } },
  terms: { title: { en: "Terms of sale and use", fr: "Conditions générales de vente et d'utilisation" }, text: { en: "The contract between ProjectFlow and its business customers.", fr: "Le contrat entre ProjectFlow et ses clients professionnels." } },
  privacy: { title: { en: "Privacy policy", fr: "Politique de confidentialité" }, text: { en: "Which personal data ProjectFlow uses, why, for how long, and your rights.", fr: "Les données personnelles utilisées par ProjectFlow, pourquoi, combien de temps, et vos droits." } },
  dpa: { title: { en: "Data processing agreement", fr: "Accord de sous-traitance des données" }, text: { en: "The article 28 GDPR agreement, with security measures and the list of providers.", fr: "L'accord prévu par l'article 28 du RGPD, avec les mesures de sécurité et la liste des prestataires." } },
  cookies: { title: { en: "Cookies and local storage", fr: "Cookies et stockage local" }, text: { en: "What ProjectFlow stores in your browser, and why there is no banner.", fr: "Ce que ProjectFlow enregistre dans votre navigateur, et pourquoi il n'y a pas de bandeau." } },
};

export function metaOf(id: string, lang: keyof Bi) {
  const help = id.startsWith("help/") ? TITLES[id.slice(5) as keyof typeof TITLES] : undefined;
  const m = help ? { title: help.title, text: help.lead } : PAGES[id];
  if (!m) throw new Error(`No title for the public page "${id}" in features/site/meta.ts`);
  return { title: id === "home" ? m.title[lang] : `${m.title[lang]} · ProjectFlow`, description: m.text[lang] };
}
