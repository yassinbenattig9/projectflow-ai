import { Link, useParams } from "react-router-dom";
import { Plus } from "../../components/icons";
import { Empty, Page, PageHeader, QueryError } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { preferLang, useArticles, useCategories } from "./data";
import { ArticleRow } from "./parts";

export default function Category() {
  const { id } = useParams();
  const me = useMe();
  const cats = useCategories(me.orgId);
  const arts = useArticles(me.orgId);
  const { data: categories, isPending: catsPending } = cats;
  const { data: articles = [], isPending } = arts;
  const category = categories?.find((c) => c.id === id);
  const items = preferLang(articles).filter((a) => a.category_id === id).sort((a, b) =>
    Number(a.status !== "published") - Number(b.status !== "published") || a.title.localeCompare(b.title));

  if (cats.isError || arts.isError) return <Page><QueryError error={cats.error ?? arts.error} onRetry={() => { cats.refetch(); arts.refetch(); }} /></Page>;
  if (!catsPending && !category) return <Page><Empty title={t("Topic not found")} action={<Link to="/app/kb" className="btn btn-ghost">{t("Back to the knowledge base")}</Link>} /></Page>;

  return (
    <Page>
      <nav aria-label={t("Breadcrumb")} className="mb-4 text-[13px] text-mute"><Link to="/app/kb" className="hover:text-fg">{t("Knowledge")}</Link> <span aria-hidden>/</span></nav>
      <PageHeader title={category?.name ?? "…"}
        actions={me.isStaff && <Link to={`/app/kb/new?category=${id}`} className="btn btn-ghost"><Plus size={15} /> {t("New article")}</Link>}>
        {category?.description}
      </PageHeader>
      {isPending ? <div className="skeleton h-80 max-w-3xl" />
        : items.length === 0 ? <Empty title={t("No articles in this topic yet")} />
        : <ul className="card max-w-3xl divide-y divide-line p-1.5">{items.map((a) => <ArticleRow key={a.id} a={a} staff={me.isStaff} />)}</ul>}
    </Page>
  );
}
