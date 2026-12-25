import { LEGAL_DATE, missing } from "./company";
import { useSite, type Bi } from "./ctx";
import { Md, date } from "./md";
import { SitePage, Title } from "./Shell";

const TEXT = import.meta.glob<string>("./legal/*.md", { eager: true, query: "?raw", import: "default" });
export const LEGAL_TITLES: Record<string, Bi> = {
  legal: { en: "Legal notice", fr: "Mentions légales" },
  terms: { en: "Terms of sale and use", fr: "Conditions générales de vente et d'utilisation" },
  privacy: { en: "Privacy policy", fr: "Politique de confidentialité" },
  dpa: { en: "Data processing agreement", fr: "Accord de sous-traitance des données" },
  cookies: { en: "Cookies and local storage", fr: "Cookies et stockage local" },
};

export default function Legal() {
  const { page, lang, l, to } = useSite();
  return (
    <SitePage narrow>
      <Title title={l(LEGAL_TITLES[page.id]!)}>
        <p className="text-[15px]">{missing().length === 0 && <>{l({ en: "In force from", fr: "En vigueur le" })} {date(LEGAL_DATE, lang)}.</>}{lang === "en" && <> This is a translation: the <a className="underline" href={page.fr} hrefLang="fr" data-lang="fr">French version</a> prevails.</>}</p>
      </Title>
      {missing().length > 0 && (
        <aside role="note" className="mt-8 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-[15px] leading-relaxed text-warn">
          <strong>{l({ en: "Draft.", fr: "Projet." })}</strong> {l({
            en: "This document is not final and does not bind anyone yet. The details shown between square brackets are still to be completed.",
            fr: "Ce document n'est pas définitif et n'engage encore personne. Les informations entre crochets restent à compléter.",
          })}
        </aside>
      )}
      <div className="mt-10"><Md text={TEXT[`./legal/${page.id}.${lang}.md`]!} /></div>
      <nav className="mt-14 flex flex-wrap gap-x-5 gap-y-2 border-t border-line pt-6 text-[14px] text-mute" aria-label={l({ en: "Legal documents", fr: "Documents juridiques" })}>
        {Object.entries(LEGAL_TITLES).filter(([id]) => id !== page.id).map(([id, x]) => <a key={id} className="hover:text-fg" href={to(id)}>{l(x)}</a>)}
      </nav>
    </SitePage>
  );
}
