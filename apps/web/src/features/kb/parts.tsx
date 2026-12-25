import type { SVGProps } from "react";
import { Link } from "react-router-dom";
import { ago } from "../../lib/data";
import { getLang, t, type Lang } from "../../lib/prefs";
import { KB_STATUS, LANG_NAME, articlePath, isOne, type KbAudience, type KbStatus } from "./data";

type P = SVGProps<SVGSVGElement> & { size?: number };
const base = ({ size = 16, ...p }: P) => ({
  width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
  strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true, ...p,
});
export const Book = (p: P) => <svg {...base(p)}><path d="M4 19.5V5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2v0a2 2 0 0 0 2 2h13" /><path d="M8 7h7" /></svg>;
export const ThumbUp = (p: P) => <svg {...base(p)}><path d="M7 10v11H4V10zM7 10l4-7a2 2 0 0 1 2.5 2.3L12.8 9H19a2 2 0 0 1 2 2.3l-1.3 7.6a2 2 0 0 1-2 1.6H7" /></svg>;
export const ThumbDown = (p: P) => <svg {...base(p)}><g transform="rotate(180 12 12)"><path d="M7 10v11H4V10zM7 10l4-7a2 2 0 0 1 2.5 2.3L12.8 9H19a2 2 0 0 1 2 2.3l-1.3 7.6a2 2 0 0 1-2 1.6H7" /></g></svg>;
export const History = (p: P) => <svg {...base(p)}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></svg>;
export const Pencil = (p: P) => <svg {...base(p)}><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>;

export function KbStatusPill({ status }: { status: KbStatus }) {
  const s = KB_STATUS[status];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-fg/[.06] px-2.5 py-0.5 text-[12px] font-medium">
      <span className="size-1.5 rounded-full" style={{ background: s.tone }} />{s.label}
    </span>
  );
}

export function AudienceTag({ audience, isPublic }: { audience: KbAudience; isPublic?: boolean }) {
  if (isPublic) return <span className="whitespace-nowrap rounded-full border border-line px-2.5 py-0.5 text-[12px] text-mute">{t("On the public portal")}</span>;
  if (audience === "everyone") return null;
  return <span className="inline-flex whitespace-nowrap rounded-full border border-line-strong px-2 py-0.5 text-[11.5px] font-medium text-mute">{t("Staff only")}</span>;
}

/** Marks an article written in the other language than the reader's. */
export function LangTag({ lang }: { lang: Lang }) {
  if (lang === getLang()) return null;
  return <span lang={lang} title={LANG_NAME[lang]} className="inline-flex whitespace-nowrap rounded-full bg-fg/[.06] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-mute">{lang}<span className="sr-only"> {LANG_NAME[lang]}</span></span>;
}

/** One line in an article list: title, summary, and the quiet facts. */
export function ArticleRow({ a, staff }: { a: { slug: string; title: string; summary: string; updated_at: string; status: KbStatus; audience: KbAudience; is_public?: boolean; lang: Lang; view_count?: number }; staff?: boolean }) {
  return (
    <li>
      <Link to={articlePath(a.slug)} className="group block rounded-xl px-4 py-3.5 transition-colors hover:bg-fg/[.04]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium tracking-[-0.01em] group-hover:underline group-hover:decoration-line-strong group-hover:underline-offset-4">{a.title}</span>
          {staff && a.status !== "published" && <KbStatusPill status={a.status} />}
          {staff && <AudienceTag audience={a.audience} isPublic={a.is_public} />}
          <LangTag lang={a.lang} />
        </div>
        {a.summary && <p className="mt-1 line-clamp-2 text-[13.5px] text-mute">{a.summary}</p>}
        <p className="mt-1.5 text-[12px] text-dim">
          {t("Updated {when}", { when: ago(a.updated_at) })}
          {a.view_count != null && a.view_count > 0 && <> · <Views n={a.view_count} /></>}
        </p>
      </Link>
    </li>
  );
}

export function Views({ n }: { n: number }) {
  const one = isOne(n);
  return <>{t(one ? "{n} view" : "{n} views", { n })}</>;
}
