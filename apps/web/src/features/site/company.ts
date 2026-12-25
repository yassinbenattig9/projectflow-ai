import type { Bi } from "./ctx";

/**
 * Everything the public site says about the company that sells ProjectFlow. Replace each null with the real value
 * (from the Kbis extract). While one is null the pages show "[to complete]" and `vite build` refuses to publish,
 * unless VITE_ALLOW_DRAFT_LEGAL=1.
 */
export const COMPANY = {
  name: null, // "Example SAS"
  legalForm: null, // "Société par actions simplifiée"
  capital: null, // "1 000 €"
  siren: null,
  siret: null,
  rcs: null, // "RCS Paris 123 456 789"
  vat: null, // "FR12 123456789"
  address: null, // registered office
  phone: null,
  publicationDirector: null, // a person: the legal representative
  contactEmail: null,
  supportEmail: null,
  privacyEmail: null,
  securityEmail: null,
  hostName: "Vercel Inc.",
  hostAddress: "440 N Barranca Avenue #4133, Covina, CA 91723, USA", // vercel.com/legal/privacy-policy, read 2026-12-24
  hostPhone: null,
} satisfies Record<string, string | null> as Record<CompanyKey, string | null>;

export const LABELS: Record<CompanyKey, Bi> = {
  name: { en: "company name", fr: "dénomination sociale" },
  legalForm: { en: "legal form", fr: "forme juridique" },
  capital: { en: "share capital", fr: "capital social" },
  siren: { en: "SIREN", fr: "SIREN" },
  siret: { en: "SIRET", fr: "SIRET" },
  rcs: { en: "trade register", fr: "RCS" },
  vat: { en: "VAT number", fr: "n° de TVA intracommunautaire" },
  address: { en: "registered office", fr: "adresse du siège" },
  phone: { en: "phone", fr: "téléphone" },
  publicationDirector: { en: "publication director", fr: "directeur de la publication" },
  contactEmail: { en: "contact email", fr: "e-mail de contact" },
  supportEmail: { en: "support email", fr: "e-mail du support" },
  privacyEmail: { en: "privacy email", fr: "e-mail données personnelles" },
  securityEmail: { en: "security email", fr: "e-mail sécurité" },
  hostName: { en: "hosting provider", fr: "hébergeur" },
  hostAddress: { en: "hosting provider address", fr: "adresse de l'hébergeur" },
  hostPhone: { en: "hosting provider phone", fr: "téléphone de l'hébergeur" },
};

export type CompanyKey = "name" | "legalForm" | "capital" | "siren" | "siret" | "rcs" | "vat" | "address" | "phone" | "publicationDirector"
  | "contactEmail" | "supportEmail" | "privacyEmail" | "securityEmail" | "hostName" | "hostAddress" | "hostPhone";

/** Date shown on the legal pages. Change it whenever their text changes. */
export const LEGAL_DATE = "2026-12-24";

export const missing = () => (Object.keys(COMPANY) as CompanyKey[]).filter((k) => !COMPANY[k]?.trim());

/** The value, or a visible "[to complete: …]". */
export const company = (k: CompanyKey, lang: keyof Bi) => COMPANY[k]?.trim() || `[${lang === "fr" ? "à compléter : " : "to complete: "}${LABELS[k][lang]}]`;
