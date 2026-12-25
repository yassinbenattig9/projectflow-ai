import { ArticleBody } from "../kb/Markdown";
import { COMPANY, LABELS, company, type CompanyKey } from "./company";
import { nbsp, useSite } from "./ctx";
import { CHECKED, subprocessorTable } from "./legal/subprocessors";
import type { Lang } from "./routes";

export const date = (iso: string, lang: Lang) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(lang === "fr" ? "fr-FR" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Site texts are Markdown files. `{name}` = a company detail, `page:privacy` = the URL of a public page in this language. */
export function Md({ text }: { text: string }) {
  const { lang, to } = useSite();
  const vars: Record<string, string> = { subprocessors: subprocessorTable(lang), checked: date(CHECKED, lang) };
  const markdown = text
    .replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? (!(k in LABELS) ? m : COMPANY[k as CompanyKey]?.trim() || `\`${company(k as CompanyKey, lang)}\``))
    .replace(/\(page:([\w/]+)\)/g, (_, id: string) => `(${to(id)})`);
  return <ArticleBody markdown={lang === "fr" ? nbsp(markdown) : markdown} className="!max-w-none" />;
}
