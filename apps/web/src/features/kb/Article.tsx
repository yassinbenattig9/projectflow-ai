import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { Arrow } from "../../components/icons";
import { Empty, ErrorNote, Page, Spinner, useToast } from "../../components/ui";
import { ago, usePeople } from "../../lib/data";
import { getLang, locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { LANG_NAME, articlePath, otherLang, useCategories, type KbArticle, type KbHit } from "./data";
import { ArticleBody } from "./Markdown";
import { AudienceTag, History, KbStatusPill, Pencil, ThumbDown, ThumbUp, Views } from "./parts";

export default function Article() {
  const { slug = "" } = useParams();
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: people } = usePeople(me.orgId);
  const { data: categories } = useCategories(me.orgId);

  const { data: a, isPending, error } = useQuery({
    queryKey: ["kb", "article", me.orgId, slug],
    queryFn: async () => {
      const { data, error } = await supabase.from("kb_articles").select("*").eq("org_id", me.orgId).eq("slug", slug).maybeSingle();
      if (error) throw error;
      return data as KbArticle | null;
    },
  });

  // one view per visit of this article
  const viewed = useRef("");
  useEffect(() => {
    if (a?.status === "published" && viewed.current !== a.id) { viewed.current = a.id; void supabase.rpc("kb_record_view", { p_article: a.id }); }
  }, [a?.id, a?.status]);

  const { data: translations = [] } = useQuery({
    queryKey: ["kb", "translations", a?.group_id],
    enabled: !!a,
    queryFn: async () => {
      const { data } = await supabase.from("kb_articles").select("id, slug, lang, status").eq("org_id", me.orgId).eq("group_id", a!.group_id).neq("id", a!.id);
      return (data ?? []) as Pick<KbArticle, "id" | "slug" | "lang" | "status">[];
    },
  });

  const { data: related = [] } = useQuery({
    queryKey: ["kb", "related", a?.id],
    enabled: !!a,
    queryFn: async () => {
      const { data } = await supabase.rpc("kb_search", { p_org: me.orgId, p_query: `${a!.title} ${a!.tags.join(" ")}`, p_limit: 5, p_published_only: true, p_lang: getLang() });
      return ((data ?? []) as KbHit[]).filter((h) => h.id !== a!.id).slice(0, 4);
    },
  });

  const setStatus = useMutation({
    mutationFn: async (status: "archived" | "published") => {
      const { error } = await supabase.from("kb_articles").update({ status }).eq("id", a!.id);
      if (error) throw new Error(errorText(error));
      return status;
    },
    onSuccess: (s) => { qc.invalidateQueries({ queryKey: ["kb"] }); toast(s === "archived" ? t("Article archived. Only managers can see it now.") : t("Article restored and published.")); },
  });

  if (isPending) return <Page><div className="mx-auto max-w-[68ch] space-y-4"><div className="skeleton h-10 w-3/4" /><div className="skeleton h-5 w-1/2" /><div className="skeleton h-96" /></div></Page>;
  if (error || !a) return (
    <Page><Empty title={t("Article not found")} action={<Link to="/app/kb" className="btn btn-ghost">{t("Back to the knowledge base")}</Link>}>
      {t("It may have been archived, or it's only visible to the support team.")}
    </Empty></Page>
  );

  const category = categories?.find((c) => c.id === a.category_id);
  const editor = people?.get(a.updated_by ?? a.author_id);
  const updated = new Date(a.updated_at).toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" });

  return (
    <Page>
      <div className="grid gap-10 xl:grid-cols-[minmax(0,1fr)_280px]">
        <article className="min-w-0 animate-rise">
          <nav aria-label={t("Breadcrumb")} className="mb-5 flex flex-wrap items-center gap-1.5 text-[13px] text-mute">
            <Link to="/app/kb" className="hover:text-fg">{t("Knowledge")}</Link>
            {category && <><span aria-hidden>/</span><Link to={`/app/kb/c/${category.id}`} className="hover:text-fg">{category.name}</Link></>}
          </nav>

          <header className="max-w-[68ch]">
            {(a.status !== "published" || a.audience === "staff" || (me.isStaff && a.is_public)) && (
              <div className="mb-3 flex flex-wrap gap-2"><KbStatusPill status={a.status} /><AudienceTag audience={a.audience} isPublic={me.isStaff && a.is_public} /></div>
            )}
            <h1 className="text-[clamp(26px,3.2vw,36px)] font-medium leading-[1.12] tracking-[-0.035em]">{a.title}</h1>
            {a.summary && <p className="mt-3 text-[17px] leading-relaxed text-mute">{a.summary}</p>}
            <p className="mt-4 text-[12.5px] text-dim">
              {editor ? t("Updated {date} by {name}", { date: updated, name: editor.full_name }) : t("Updated {date}", { date: updated })}
              {a.view_count > 0 && <> · <Views n={a.view_count} /></>}
            </p>
            {translations.filter((x) => x.status !== "archived").map((x) => (
              <p key={x.id} className="mt-2 text-[13px]">
                <Link to={articlePath(x.slug)} lang={x.lang} hrefLang={x.lang} className="font-medium underline decoration-line-strong underline-offset-4 hover:decoration-fg">
                  {x.lang === "fr" ? "Lire en français" : "Read in English"}
                </Link>
              </p>
            ))}
            {me.isStaff && (
              <div className="mt-5 flex flex-wrap gap-2">
                <Link to={`${articlePath(a.slug)}/edit`} className="btn btn-ghost btn-sm"><Pencil size={13} /> {t("Edit")}</Link>
                <Link to={`${articlePath(a.slug)}/history`} className="btn btn-quiet btn-sm"><History size={13} /> {t("History")}</Link>
                {!translations.some((x) => x.lang === otherLang(a.lang)) && (
                  <Link to={`/app/kb/new?translate=${a.id}`} className="btn btn-quiet btn-sm">{t("Translate into {lang}", { lang: LANG_NAME[otherLang(a.lang)] })}</Link>
                )}
                {me.isLead && (a.status === "archived"
                  ? <button className="btn btn-quiet btn-sm" disabled={setStatus.isPending} onClick={() => setStatus.mutate("published")}>{t("Restore")}</button>
                  : <button className="btn btn-quiet btn-sm" disabled={setStatus.isPending} onClick={() => setStatus.mutate("archived")}>{t("Archive")}</button>)}
              </div>
            )}
            <ErrorNote error={setStatus.error} />
          </header>

          <hr className="my-8 max-w-[68ch] border-line" />
          <ArticleBody markdown={a.body} />

          {a.tags.length > 0 && (
            <ul className="mt-10 flex max-w-[68ch] flex-wrap gap-1.5" aria-label={t("Tags")}>
              {a.tags.map((tag) => <li key={tag}><Link to={`/app/kb?q=${encodeURIComponent(tag)}`} className="inline-flex rounded-full bg-fg/[.06] px-2.5 py-0.5 text-[12px] text-mute hover:text-fg">{tag}</Link></li>)}
            </ul>
          )}

          {a.status === "published" && <Helpful article={a} />}
        </article>

        <aside className="space-y-4 xl:sticky xl:top-20 xl:self-start" aria-label={t("Related articles")}>
          {related.length > 0 && (
            <section className="card p-5">
              <h2 className="eyebrow mb-3">{t("Related articles")}</h2>
              <ul className="space-y-3">
                {related.map((r) => (
                  <li key={r.id}><Link to={articlePath(r.slug)} className="block text-[14px] font-medium leading-snug hover:underline hover:decoration-line-strong hover:underline-offset-4">{r.title}</Link></li>
                ))}
              </ul>
            </section>
          )}
          <section className="card p-5">
            <h2 className="text-[14px] font-medium">{t("Still stuck?")}</h2>
            <p className="mt-1 text-[13px] text-mute">{t("Tell us what you tried. Your request goes straight to the right person.")}</p>
            <Link to="/app/tickets/new" className="btn btn-ghost btn-sm mt-3">{t("Create a request")} <Arrow size={13} /></Link>
          </section>
        </aside>
      </div>
    </Page>
  );
}

function Helpful({ article }: { article: KbArticle }) {
  const me = useMe();
  const qc = useQueryClient();
  const key = ["kb", "vote", article.id, me.id];
  const [asking, setAsking] = useState(false);
  const [comment, setComment] = useState("");
  const { data: mine, isPending } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data } = await supabase.from("kb_votes").select("helpful, comment").eq("article_id", article.id).eq("user_id", me.id).maybeSingle();
      return (data as { helpful: boolean; comment: string | null } | null) ?? null;
    },
  });
  const vote = useMutation({
    // clicking your current choice again takes the vote back
    mutationFn: async (v: { helpful: boolean; comment?: string }) => {
      const mineNow = mine?.helpful ?? null;
      const res = v.comment !== undefined
        ? await supabase.from("kb_votes").update({ comment: v.comment || null }).eq("article_id", article.id).eq("user_id", me.id)
        : mineNow === v.helpful
          ? await supabase.from("kb_votes").delete().eq("article_id", article.id).eq("user_id", me.id)
          : mineNow == null
            ? await supabase.from("kb_votes").insert({ article_id: article.id, org_id: article.org_id, helpful: v.helpful })
            : await supabase.from("kb_votes").update({ helpful: v.helpful, comment: null }).eq("article_id", article.id).eq("user_id", me.id);
      if (res.error) throw new Error(errorText(res.error));
      return { ...v, removed: v.comment === undefined && mineNow === v.helpful };
    },
    onSuccess: (r) => {
      setAsking(!r.helpful && r.comment === undefined && !r.removed);
      if (r.comment !== undefined) setComment("");
      qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ["kb", "article"] }); qc.invalidateQueries({ queryKey: ["kb", "feedback"] });
    },
  });
  const sendComment = (e: FormEvent) => { e.preventDefault(); vote.mutate({ helpful: false, comment: comment.trim() }); };

  const choice = (helpful: boolean, label: string, Icon: typeof ThumbUp) => (
    <button type="button" aria-pressed={mine?.helpful === helpful} disabled={vote.isPending || isPending} onClick={() => vote.mutate({ helpful })}
      className={clsx("btn btn-sm", mine?.helpful === helpful ? "btn-solid" : "btn-ghost")}>
      <Icon size={14} /> {label}
    </button>
  );
  return (
    <section className="mt-12 max-w-[68ch] rounded-2xl border border-line bg-fg/[.025] px-5 py-4" aria-labelledby="kb-helpful">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="kb-helpful" className="text-[14.5px] font-medium">{t("Was this article helpful?")}</h2>
        <div className="flex gap-2">{choice(true, t("Yes"), ThumbUp)}{choice(false, t("No"), ThumbDown)}</div>
      </div>
      {asking ? (
        <form onSubmit={sendComment} className="mt-3 animate-rise">
          <label htmlFor="kb-missing" className="label">{t("What was missing?")} <span className="font-normal text-dim">{t("(optional)")}</span></label>
          <textarea id="kb-missing" autoFocus className="field min-h-20 resize-y text-[14px]" maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)}
            placeholder={t("e.g. the steps don't match what I see on my screen")} />
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setAsking(false)}>{t("Skip")}</button>
            <button className="btn btn-solid btn-sm" disabled={vote.isPending || !comment.trim()}>{vote.isPending ? <Spinner size={12} /> : t("Send feedback")}</button>
          </div>
        </form>
      ) : (
        <p className="mt-1 min-h-5 text-[12.5px] text-mute" aria-live="polite">
          {vote.isPending ? <Spinner size={11} /> : mine?.helpful === true ? t("Thanks! Glad it helped.") : mine?.helpful === false ? t("Thanks. We'll use this to improve the article.") : null}
          {me.isStaff && <span className="ml-1 text-dim">{t("{yes} found it helpful, {no} didn't.", { yes: article.helpful_yes, no: article.helpful_no })}</span>}
        </p>
      )}
      <ErrorNote error={vote.error} />
      {(me.isLead || me.id === article.author_id) && <Feedback article={article} />}
    </section>
  );
}

/** "What was missing?" answers, for the article's author and leads (RLS decides). */
function Feedback({ article }: { article: KbArticle }) {
  const me = useMe();
  const { data: people } = usePeople(me.orgId);
  const { data = [] } = useQuery({
    queryKey: ["kb", "feedback", article.id],
    queryFn: async () => {
      const { data } = await supabase.from("kb_votes").select("user_id, comment, created_at").eq("article_id", article.id).not("comment", "is", null).order("created_at", { ascending: false });
      return (data ?? []) as { user_id: string; comment: string; created_at: string }[];
    },
  });
  if (!data.length) return null;
  return (
    <div className="mt-4 border-t border-line pt-3">
      <h3 className="eyebrow mb-2">{t("What readers said was missing")}</h3>
      <ul className="space-y-2">
        {data.map((f) => (
          <li key={f.user_id} className="text-[13.5px]">
            <p>{f.comment}</p>
            <p className="text-[12px] text-dim">{people?.get(f.user_id)?.full_name ?? t("A reader")} · {ago(f.created_at)}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
