import { Arrow } from "../../components/icons";
import { useSite } from "./ctx";
import { ARTICLES, type ArticleId } from "./help/list";
import { TITLES } from "./help/titles";
import { Md } from "./md";
import { SitePage, Title } from "./Shell";

const TEXT = import.meta.glob<string>("./help/*.md", { eager: true, query: "?raw", import: "default" });

export default function Help() {
  const { page, lang, l, to } = useSite();
  const id = page.id.split("/")[1] as ArticleId | undefined;
  if (id) return (
    <SitePage narrow>
      <p className="mb-6 text-[14px]"><a className="text-mute hover:text-fg" href={to("help")}>← {l({ en: "All help articles", fr: "Tous les articles d'aide" })}</a></p>
      <Title title={l(TITLES[id].title)}>{l(TITLES[id].lead)}</Title>
      <div className="mt-10"><Md text={TEXT[`./help/${id}.${lang}.md`]!} /></div>
      <p className="mt-14 border-t border-line pt-6 text-[15px] text-mute">{l({ en: "Still stuck?", fr: "Toujours bloqué ?" })} <a className="font-medium text-fg underline underline-offset-4" href={to("contact")}>{l({ en: "Write to us", fr: "Écrivez-nous" })}</a>.</p>
    </SitePage>
  );
  return (
    <SitePage narrow>
      <Title title={l({ en: "Help", fr: "Aide" })}>{l({ en: "Short answers to the things people do most.", fr: "Des réponses courtes pour les tâches les plus courantes." })}</Title>
      <ul className="mt-10 border-t border-line">
        {ARTICLES.map((a) => (
          <li key={a.id} className="border-b border-line">
            <a href={to(`help/${a.id}`)} className="group flex items-center justify-between gap-4 py-4">
              <span><span className="block text-[17px] font-medium">{l(TITLES[a.id].title)}</span><span className="mt-0.5 block text-[15px] text-mute">{l(TITLES[a.id].lead)}</span></span>
              <Arrow size={16} className="shrink-0 text-mute transition-transform group-hover:translate-x-0.5 group-hover:text-fg" />
            </a>
          </li>
        ))}
      </ul>
      <p className="mt-8 text-[15px] text-mute">{l({ en: "Building an integration? See the", fr: "Vous développez une intégration ? Consultez la" })} <a className="font-medium text-fg underline underline-offset-4" href="/developers" data-lang={lang}>{l({ en: "API reference", fr: "documentation de l'API" })}</a>.</p>
    </SitePage>
  );
}
