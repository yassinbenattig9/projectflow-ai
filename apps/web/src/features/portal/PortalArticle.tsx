import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { Empty, QueryError } from "../../components/ui";
import { getLang, locale, t } from "../../lib/prefs";
import { ArticleBody } from "../kb/Markdown";
import { portalApi, type PortalError } from "./api";
import { Shell } from "./Shell";

export default function PortalArticle() {
  const { slug = "", article = "" } = useParams();
  const { data: a, error, refetch } = useQuery({ queryKey: ["portal", slug, "article", article, getLang()], retry: false,
    queryFn: () => portalApi<{ title: string; body: string; updated_at: string; lang: string }>(slug, `/articles/${encodeURIComponent(article)}?lang=${getLang()}`) });
  const back = <Link to={`/p/${slug}`} className="btn btn-ghost">{t("Back to help")}</Link>;
  return (
    <Shell slug={slug} title={a?.title}>{() => a ? (
      <article lang={a.lang}>
        <h1 className="text-[clamp(24px,5vw,32px)] font-medium leading-tight tracking-[-0.03em]">{a.title}</h1>
        <p className="mb-7 mt-2 text-[13px] text-mute" lang={getLang()}>{t("Updated {date}", { date: new Date(a.updated_at).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" }) })}</p>
        <ArticleBody markdown={a.body} />
        <div className="mt-10 flex flex-wrap items-center gap-3 border-t border-line pt-6" lang={getLang()}><p className="text-reading">{t("Didn't find your answer?")}</p><Link to={`/p/${slug}`} className="btn btn-solid">{t("Send us a request")}</Link></div>
      </article>
    ) : error ? ((error as PortalError).status === 404 ? <Empty title={t("This article is not available")} action={back} /> : <QueryError error={error} onRetry={() => refetch()} />)
      : <div className="space-y-3"><div className="skeleton h-9 w-2/3" /><div className="skeleton h-64" /></div>}</Shell>
  );
}
