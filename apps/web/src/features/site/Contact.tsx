import { COMPANY, company, type CompanyKey } from "./company";
import { useSite, type Bi } from "./ctx";
import { SitePage, Title } from "./Shell";

const ROWS: { key: CompanyKey; title: Bi; text: Bi }[] = [
  { key: "contactEmail", title: { en: "Sales and general questions", fr: "Questions commerciales et générales" }, text: { en: "Plans, quotes, the Enterprise plan, or anything else.", fr: "Offres, devis, offre Enterprise, ou toute autre question." } },
  { key: "supportEmail", title: { en: "Help with your workspace", fr: "Aide sur votre espace" }, text: { en: "Tell us the workspace name, the page and what you expected. A screenshot helps.", fr: "Indiquez le nom de l'espace, la page et ce que vous attendiez. Une capture d'écran aide beaucoup." } },
  { key: "privacyEmail", title: { en: "Personal data", fr: "Données personnelles" }, text: { en: "Access, correction, deletion, or a question about the data processing agreement.", fr: "Accès, correction, suppression, ou question sur l'accord de sous-traitance." } },
  { key: "securityEmail", title: { en: "Report a security flaw", fr: "Signaler une faille de sécurité" }, text: { en: "Please write here first, and not in public.", fr: "Écrivez d'abord ici, plutôt qu'en public." } },
];

export default function Contact() {
  const { l, lang, to } = useSite();
  return (
    <SitePage narrow>
      <Title title={l({ en: "Contact us", fr: "Nous contacter" })}>{l({ en: "By email, in English or French.", fr: "Par e-mail, en français ou en anglais." })}</Title>
      <dl className="mt-10 border-t border-line">
        {ROWS.map((r) => (
          <div key={r.key} className="grid gap-2 border-b border-line py-5 sm:grid-cols-[1fr_auto] sm:items-center sm:gap-8">
            <dt><span className="block text-[17px] font-medium">{l(r.title)}</span><span className="mt-0.5 block text-[15px] text-mute">{l(r.text)}</span></dt>
            <dd className="text-[15px]">{COMPANY[r.key]
              ? <a className="font-medium underline underline-offset-4" href={`mailto:${COMPANY[r.key]}`}>{COMPANY[r.key]}</a>
              : <code className="rounded-md bg-fg/[.07] px-1.5 py-0.5">{company(r.key, lang)}</code>}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-8 text-[15px] text-mute">{l({ en: "Many answers are already in the", fr: "Beaucoup de réponses se trouvent déjà dans l'" })}{lang === "en" && " "}<a className="font-medium text-fg underline underline-offset-4" href={to("help")}>{l({ en: "help articles", fr: "aide en ligne" })}</a>.</p>
    </SitePage>
  );
}
