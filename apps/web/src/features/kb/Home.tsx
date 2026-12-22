import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Arrow, Plus, Search } from "../../components/icons";
import { Empty, ErrorNote, Page, PageHeader, Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { articlePath, isOne, preferLang, useArticles, useCategories, useSearch } from "./data";
import { Snippet } from "./Markdown";
import { ArticleRow, AudienceTag, KbStatusPill, LangTag } from "./parts";

export default function Home() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [debounced, setDebounced] = useState(query);
  useEffect(() => {
    const id = setTimeout(() => { setDebounced(query); setParams(query.trim() ? { q: query } : {}, { replace: true }); }, 250);
    return () => clearTimeout(id);
  }, [query, setParams]);

  const { data: categories = [], isPending: catsPending } = useCategories(me.orgId);
  const { data: articles = [], isPending } = useArticles(me.orgId, { archived: me.isLead });
  const search = useSearch(me.orgId, debounced);
  const searching = debounced.trim().length >= 2;

  // one entry per article, in the reader's language when a translation exists
  const shown = preferLang(articles);
  const published = shown.filter((a) => a.status === "published");
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of published) if (a.category_id) m.set(a.category_id, (m.get(a.category_id) ?? 0) + 1);
    return m;
  }, [published]);
  const popular = [...published].sort((a, b) => b.view_count - a.view_count).slice(0, 6);
  const recent = published.slice(0, 6);
  const drafts = articles.filter((a) => a.status === "draft");
  const archived = articles.filter((a) => a.status === "archived");
  const found = search.data?.length ?? 0;
  const oneFound = isOne(found);

  return (
    <Page>
      <PageHeader eyebrow={t("Knowledge base")} title={t("Answers,")} accent={t("before you ask.")}
        actions={me.isStaff && <Link to="/app/kb/new" className="btn btn-solid"><Plus size={15} /> {t("New article")}</Link>}>
        {t("Step-by-step fixes for the tools you use every day, written by the support team.")}
      </PageHeader>

      <form role="search" onSubmit={(e) => e.preventDefault()} className="relative mb-10 max-w-2xl">
        <label htmlFor="kb-q" className="sr-only">{t("Search the knowledge base")}</label>
        <Search size={18} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-dim" />
        <input id="kb-q" type="search" autoComplete="off" className="field h-13 rounded-full !pl-12 text-[16px]" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder={t("Search, e.g. “VPN keeps disconnecting”")} />
        {search.isFetching && <span className="absolute right-4 top-1/2 -translate-y-1/2 text-mute"><Spinner size={13} /></span>}
      </form>

      {searching ? (
        <section aria-labelledby="kb-results" aria-live="polite">
          <h2 id="kb-results" className="eyebrow mb-3">
            {search.data ? t(oneFound ? "{n} result" : "{n} results", { n: found }) : t("Searching…")}
          </h2>
          <ErrorNote error={search.error} />
          {search.data && search.data.length === 0 ? (
            <Empty title={t("Nothing matches “{q}”", { q: debounced.trim() })}
              action={<Link to="/app/tickets/new" className="btn btn-ghost">{t("Ask the support team")} <Arrow size={14} /></Link>}>
              {t("Try fewer or different words, or describe the problem in a request.")}
            </Empty>
          ) : (
            <ul className="card divide-y divide-line p-1.5">
              {search.data?.map((h) => (
                <li key={h.id}>
                  <Link to={articlePath(h.slug)} className="block rounded-xl px-4 py-3.5 transition-colors hover:bg-fg/[.04]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{h.title}</span>
                      {me.isStaff && h.status !== "published" && <KbStatusPill status={h.status} />}
                      {me.isStaff && <AudienceTag audience={h.audience} />}
                      <LangTag lang={h.lang} />
                    </div>
                    <Snippet text={h.snippet} className="mt-1 line-clamp-3" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <>
          <section aria-labelledby="kb-cats" className="mb-12">
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h2 id="kb-cats" className="text-[17px] font-medium tracking-[-0.02em]">{t("Browse by topic")}</h2>
            </div>
            {catsPending ? (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-28" />)}</div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {categories.map((c, i) => (
                  <Link key={c.id} to={`/app/kb/c/${c.id}`} className="card group flex animate-rise flex-col p-5 transition-colors hover:border-line-strong" style={{ animationDelay: `${i * 0.03}s` }}>
                    <div className="flex items-baseline justify-between gap-3">
                      <h3 className="font-medium tracking-[-0.015em]">{c.name}</h3>
                      <span className="tabular shrink-0 text-[12px] text-dim"><Count n={counts.get(c.id) ?? 0} /></span>
                    </div>
                    {c.description && <p className="mt-1.5 line-clamp-2 text-[13.5px] text-mute">{c.description}</p>}
                  </Link>
                ))}
                {me.isLead && <NewCategory orgId={me.orgId} next={(categories.at(-1)?.position ?? 0) + 10} />}
              </div>
            )}
          </section>

          {isPending ? <div className="grid gap-6 lg:grid-cols-2"><div className="skeleton h-72" /><div className="skeleton h-72" /></div>
            : published.length === 0 ? (
              <Empty title={t("No articles yet")} action={me.isStaff && <Link to="/app/kb/new" className="btn btn-ghost">{t("Write the first one")}</Link>}>
                {me.isStaff ? t("Turn your best ticket answers into articles, so people can help themselves.") : t("The support team hasn't published articles yet.")}
              </Empty>
            ) : (
              <div className="grid gap-6 lg:grid-cols-2">
                <ListCard title={t("Most read")} items={popular} staff={me.isStaff} />
                <ListCard title={t("Recently updated")} items={recent} staff={me.isStaff} />
              </div>
            )}

          {me.isStaff && drafts.length > 0 && <div className="mt-6"><ListCard title={t("Drafts")} items={drafts} staff /></div>}
          {me.isLead && archived.length > 0 && (
            <details className="mt-6">
              <summary className="cursor-pointer rounded-lg px-1 py-2 text-[13.5px] text-mute hover:text-fg">{t("Archived ({n})", { n: archived.length })}</summary>
              <div className="mt-2"><ListCard title={t("Archived")} items={archived} staff /></div>
            </details>
          )}
        </>
      )}
    </Page>
  );
}

function Count({ n }: { n: number }) {
  const one = isOne(n);
  return <>{t(one ? "{n} article" : "{n} articles", { n })}</>;
}

function ListCard({ title, items, staff }: { title: string; items: Parameters<typeof ArticleRow>[0]["a"][]; staff: boolean }) {
  return (
    <section className="card p-1.5" aria-label={title}>
      <h2 className="px-4 pb-1 pt-3.5 text-[15px] font-medium tracking-[-0.015em]">{title}</h2>
      <ul>{items.map((a) => <ArticleRow key={a.slug} a={a} staff={staff} />)}</ul>
    </section>
  );
}

function NewCategory({ orgId, next }: { orgId: string; next: number }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const add = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from("kb_categories").insert({ org_id: orgId, name: name.trim(), description: description.trim(), position: next });
      if (error) throw new Error(errorText(error));
    },
    onSuccess: () => { setOpen(false); setName(""); setDescription(""); qc.invalidateQueries({ queryKey: ["kb", "categories"] }); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (name.trim().length >= 2) add.mutate(); };

  if (!open) return (
    <button type="button" onClick={() => setOpen(true)} className="grid min-h-28 place-items-center rounded-2xl border border-dashed border-line-strong p-5 text-[13.5px] text-mute transition-colors hover:border-fg hover:text-fg">
      <span className="inline-flex items-center gap-1.5"><Plus size={14} /> {t("Add a topic")}</span>
    </button>
  );
  return (
    <form onSubmit={submit} className="card space-y-2.5 p-4">
      <label htmlFor="cat-name" className="sr-only">{t("Topic name")}</label>
      <input id="cat-name" autoFocus className="field !py-2 text-[14px]" required minLength={2} maxLength={80} placeholder={t("Topic name")} value={name} onChange={(e) => setName(e.target.value)} />
      <label htmlFor="cat-desc" className="sr-only">{t("Short description")}</label>
      <input id="cat-desc" className="field !py-2 text-[14px]" maxLength={300} placeholder={t("Short description")} value={description} onChange={(e) => setDescription(e.target.value)} />
      <ErrorNote error={add.error} />
      <div className="flex justify-end gap-2">
        <button type="button" className="btn btn-quiet btn-sm" onClick={() => setOpen(false)}>{t("Cancel")}</button>
        <button className="btn btn-solid btn-sm" disabled={add.isPending || name.trim().length < 2}>{add.isPending ? <Spinner size={12} /> : t("Add topic")}</button>
      </div>
    </form>
  );
}
