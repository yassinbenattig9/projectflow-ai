import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Search, Sparkle, X } from "../../components/icons";
import { AiBadge, Empty, ErrorNote, Page, PageHeader, Spinner, useToast } from "../../components/ui";
import { ago, ticketRef } from "../../lib/data";
import { getLang, t, type Lang } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { api, errorText, supabase } from "../../lib/supabase";
import { LANG_NAME, articlePath, otherLang, useCategories, type KbArticle, type KbAudience } from "./data";
import { ArticleBody } from "./Markdown";

interface Draft { title: string; summary: string; body: string; tags: string[]; category_id: string | null; source: string }
interface Translation extends Draft { lang: Lang; group_id: string; audience: KbAudience }

export default function Editor() {
  const { slug } = useParams();
  const [params] = useSearchParams();
  const me = useMe();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: categories = [] } = useCategories(me.orgId);

  const { data: existing, isPending: loading } = useQuery({
    queryKey: ["kb", "article", me.orgId, slug],
    enabled: !!slug,
    queryFn: async () => {
      const { data, error } = await supabase.from("kb_articles").select("*").eq("org_id", me.orgId).eq("slug", slug!).maybeSingle();
      if (error) throw error;
      return data as KbArticle | null;
    },
  });

  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("");
  const [categoryId, setCategoryId] = useState(params.get("category") ?? "");
  const [audience, setAudience] = useState<KbAudience>("everyone");
  const [isPublic, setIsPublic] = useState(false);
  const [lang, setLang] = useState<Lang>(getLang()); // defaults to the author's UI language
  const [groupId, setGroupId] = useState<string | null>(null);
  const translateFrom = slug ? null : params.get("translate");
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [aiSource, setAiSource] = useState<string | null>(null);
  const loaded = useRef(false);
  useEffect(() => {
    if (!existing || loaded.current) return;
    loaded.current = true;
    setTitle(existing.title); setSummary(existing.summary); setBody(existing.body); setTags(existing.tags.join(", "));
    setCategoryId(existing.category_id ?? ""); setAudience(existing.audience); setIsPublic(existing.is_public); setLang(existing.lang);
  }, [existing]);

  // "Translate with AI": draft the other language of an existing article, saved as a linked translation
  const translation = useQuery({
    queryKey: ["kb", "translate", translateFrom],
    enabled: !!translateFrom && me.isStaff,
    staleTime: Infinity, retry: false,
    queryFn: async () => {
      const src = await supabase.from("kb_articles").select("lang").eq("id", translateFrom!).maybeSingle();
      if (!src.data) throw new Error(t("Article not found"));
      return api<Translation>("/ai/kb/translate", { articleId: translateFrom, target: otherLang(src.data.lang as Lang) });
    },
  });
  useEffect(() => {
    const d = translation.data;
    if (!d || loaded.current) return;
    loaded.current = true;
    setTitle(d.title); setSummary(d.summary); setBody(d.body); setTags(d.tags.join(", "));
    setCategoryId(d.category_id ?? ""); setAudience(d.audience); setLang(d.lang); setGroupId(d.group_id); setAiSource(d.source);
  }, [translation.data]);

  const save = useMutation({
    mutationFn: async (publish: boolean) => {
      const row = {
        title: title.trim(), summary: summary.trim(), body, category_id: categoryId || null, audience, lang, ...(me.isLead ? { is_public: isPublic && audience === "everyone" } : {}),
        tags: [...new Set(tags.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean))].slice(0, 12),
        ...(existing?.status === "archived" ? {} : { status: publish ? "published" : "draft" }),
      };
      const res = existing
        ? await supabase.from("kb_articles").update(row).eq("id", existing.id).select("slug").single()
        : await supabase.from("kb_articles").insert({ ...row, org_id: me.orgId, ...(groupId ? { group_id: groupId } : {}) }).select("slug").single();
      if (res.error) throw new Error(errorText(res.error));
      return { slug: res.data.slug as string, publish, update: existing?.status === "published" && publish };
    },
    onSuccess: ({ slug, publish, update }) => {
      qc.invalidateQueries({ queryKey: ["kb"] });
      toast(update ? t("Article updated.") : publish ? t("Article published.") : t("Draft saved."));
      nav(articlePath(slug));
    },
  });

  const fromTicket = (d: Draft) => {
    setTitle(d.title); setSummary(d.summary); setBody(d.body); setTags(d.tags.join(", "));
    if (d.category_id) setCategoryId(d.category_id);
    setAiSource(d.source);
  };

  if (!me.isStaff) return <Page><Empty title={t("Only the support team can write articles")} action={<Link to="/app/kb" className="btn btn-ghost">{t("Back to the knowledge base")}</Link>} /></Page>;
  if (slug && loading) return <Page><div className="skeleton h-[70vh]" /></Page>;
  if (translateFrom && translation.isPending) return (
    <Page><div className="mx-auto mt-16 max-w-sm text-center text-mute" aria-live="polite"><Spinner size={18} /><p className="mt-3 text-[14px]">{t("Translating the article…")}</p></div></Page>
  );
  if (translateFrom && translation.error) return <Page><Empty title={t("The translation couldn't be prepared")} action={<Link to="/app/kb" className="btn btn-ghost">{t("Back to the knowledge base")}</Link>}>{errorText(translation.error)}</Empty></Page>;
  if (slug && !existing) return <Page><Empty title={t("Article not found")} action={<Link to="/app/kb" className="btn btn-ghost">{t("Back to the knowledge base")}</Link>} /></Page>;

  const valid = title.trim().length >= 3;
  const translating = !!groupId;
  const isPublished = existing?.status === "published";
  const submit = (e: FormEvent) => { e.preventDefault(); if (valid) save.mutate(true); };

  return (
    <Page wide>
      <PageHeader eyebrow={existing ? t("Edit article") : translating ? t("New translation") : t("New article")} title={existing ? existing.title : translating ? t("Same answer,") : t("Write it once,")} accent={existing ? undefined : translating ? t("another language.") : t("answer it forever.")}
        actions={!existing && !translating && <TicketPicker orgId={me.orgId} lang={lang} onDraft={fromTicket} />}>
        {existing ? (isPublished ? t("Saving keeps the previous version in the history.") : null) : t("Markdown on the left, the reader's view on the right.")}
      </PageHeader>

      <form onSubmit={submit} className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-5">
          {aiSource && (
            <p className="flex items-center gap-2 text-[12.5px] text-mute" aria-live="polite">
              <AiBadge source={aiSource} /> {translating
                ? (aiSource === "fallback" ? t("Translation unavailable: the original text was copied. Translate it before publishing.") : t("Translated by AI. Read it through before publishing."))
                : t("Draft created from the ticket. Check every step before publishing.")}
            </p>
          )}
          <div>
            <label htmlFor="kb-title" className="label">{t("Title")}</label>
            <input id="kb-title" className="field text-[17px] font-medium" required minLength={3} maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)}
              placeholder={t("What the reader is trying to fix")} />
          </div>
          <div>
            <label htmlFor="kb-summary" className="label">{t("Summary")}</label>
            <input id="kb-summary" className="field" maxLength={400} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder={t("One sentence shown in search results")} />
          </div>

          <div>
            <div className="mb-1.5 flex items-end justify-between gap-3">
              <label htmlFor="kb-body" className="label !mb-0">{t("Article")}</label>
              <div className="flex rounded-full border border-line p-0.5 lg:hidden" role="tablist" aria-label={t("Editor view")}>
                {(["write", "preview"] as const).map((v) => (
                  <button key={v} type="button" role="tab" aria-selected={tab === v} onClick={() => setTab(v)}
                    className={clsx("rounded-full px-3 py-1 text-[12.5px] font-medium", tab === v ? "bg-ink text-on-ink" : "text-mute hover:text-fg")}>
                    {v === "write" ? t("Write") : t("Preview")}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <div className={clsx(tab === "preview" && "max-lg:hidden")}>
                <textarea id="kb-body" className="field min-h-[60vh] resize-y font-mono text-[13.5px] leading-relaxed" maxLength={100000} value={body}
                  onChange={(e) => setBody(e.target.value)} spellCheck
                  placeholder={t("## Symptoms\n\nWhat the user sees.\n\n## Solution\n\n1. First step\n2. Second step")} />
                <p className="mt-1.5 text-[11.5px] text-dim">{t("Markdown: ## heading, **bold**, 1. numbered steps, | tables |, `code`.")}</p>
              </div>
              <div className={clsx("card min-h-[60vh] overflow-hidden p-6", tab === "write" && "max-lg:hidden")} aria-label={t("Preview")}>
                {body.trim() ? <>
                  <h2 className="mb-2 text-[24px] font-medium leading-tight tracking-[-0.03em]">{title || t("Untitled")}</h2>
                  {summary && <p className="mb-6 text-[15px] text-mute">{summary}</p>}
                  <ArticleBody markdown={body} className="text-[15px]" />
                </> : <p className="text-[13.5px] text-dim">{t("The preview appears as you write.")}</p>}
              </div>
            </div>
          </div>
        </div>

        <aside className="space-y-5 xl:sticky xl:top-20 xl:self-start">
          <div className="card space-y-5 p-5">
            <fieldset>
              <legend className="label">{t("Language")}</legend>
              <div className="flex rounded-full border border-line p-0.5" role="radiogroup">
                {(["en", "fr"] as const).map((l) => (
                  <label key={l} lang={l} className={clsx("flex-1 cursor-pointer rounded-full px-3 py-1.5 text-center text-[13px] font-medium transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-rose",
                    lang === l ? "bg-ink text-on-ink" : "text-mute hover:text-fg")}>
                    <input type="radio" name="lang" className="sr-only" checked={lang === l} onChange={() => setLang(l)} disabled={translating} />{LANG_NAME[l]}
                  </label>
                ))}
              </div>
              {existing && <Link to={`/app/kb/new?translate=${existing.id}`} className="mt-2 inline-block text-[12.5px] text-mute underline decoration-line-strong underline-offset-4 hover:text-fg">
                {t("Translate with AI into {lang}", { lang: LANG_NAME[otherLang(existing.lang)] })}
              </Link>}
            </fieldset>
            <div>
              <label htmlFor="kb-cat" className="label">{t("Topic")}</label>
              <select id="kb-cat" className="field" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">{t("No topic")}</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="kb-tags" className="label">{t("Tags")}</label>
              <input id="kb-tags" className="field" value={tags} onChange={(e) => setTags(e.target.value)} placeholder={t("vpn, remote, wifi")} aria-describedby="kb-tags-hint" />
              <p id="kb-tags-hint" className="mt-1.5 text-[11.5px] text-dim">{t("Comma-separated. Words people would search for.")}</p>
            </div>
            <fieldset>
              <legend className="label">{t("Who can read it")}</legend>
              <div className="space-y-2">
                {([["everyone", t("Everyone in the organisation")], ["staff", t("Support team only")]] as const).map(([v, label]) => (
                  <label key={v} className={clsx("flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 text-[13.5px] transition-colors",
                    audience === v ? "border-ink bg-ink text-on-ink" : "border-line bg-surface hover:border-line-strong")}>
                    <input type="radio" name="audience" className="sr-only" checked={audience === v} onChange={() => setAudience(v)} />{label}
                  </label>
                ))}
              </div>
              {audience === "everyone" && (me.isLead || isPublic) && (
                <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-[13.5px]">
                  <input type="checkbox" className="mt-0.5 size-4" checked={isPublic} disabled={!me.isLead} onChange={(e) => setIsPublic(e.target.checked)} />
                  <span>{t("Also show it on the public portal")}<span className="block text-[12.5px] text-mute">{t("Anyone on the internet can read it once it's published. Check that it holds nothing internal.")}</span></span>
                </label>
              )}
            </fieldset>
          </div>

          <div className="space-y-2.5">
            <ErrorNote error={save.error} />
            {existing?.status === "archived" ? (
              <button className="btn btn-solid h-11 w-full" disabled={!valid || save.isPending}>{save.isPending ? <Spinner /> : t("Save changes")}</button>
            ) : <>
              <button className="btn btn-solid h-11 w-full" disabled={!valid || save.isPending}>{save.isPending ? <Spinner /> : isPublished ? t("Update article") : t("Publish")}</button>
              {!isPublished && <button type="button" className="btn btn-ghost h-11 w-full" disabled={!valid || save.isPending} onClick={() => save.mutate(false)}>{t("Save as draft")}</button>}
              {isPublished && <button type="button" className="btn btn-quiet h-10 w-full" disabled={!valid || save.isPending} onClick={() => save.mutate(false)}>{t("Unpublish to draft")}</button>}
            </>}
            <Link to={existing ? articlePath(existing.slug) : "/app/kb"} className="btn btn-quiet h-10 w-full">{t("Cancel")}</Link>
          </div>
        </aside>
      </form>
    </Page>
  );
}

/** "Start from a resolved ticket": pick one, get an AI draft (or a deterministic one) to edit. */
function TicketPicker({ orgId, lang, onDraft }: { orgId: string; lang: Lang; onDraft: (d: Draft) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const { data: tickets, isPending } = useQuery({
    queryKey: ["kb", "resolved-tickets", orgId, q.trim()],
    enabled: open,
    placeholderData: (prev) => prev,
    queryFn: async () => {
      let query = supabase.from("tickets").select("id, number, title, resolved_at, applications(name)").eq("org_id", orgId).in("status", ["resolved", "closed"]);
      if (q.trim()) query = query.ilike("title", `%${q.trim().replace(/[%_]/g, "")}%`);
      const { data, error } = await query.order("resolved_at", { ascending: false, nullsFirst: false }).limit(20);
      if (error) throw error;
      return data as unknown as { id: string; number: number; title: string; resolved_at: string | null; applications: { name: string } | null }[];
    },
  });
  const draft = useMutation({
    mutationFn: (ticketId: string) => api<Draft>("/ai/kb/draft-from-ticket", { ticketId, lang }),
    onSuccess: (d) => { onDraft(d); ref.current?.close(); },
  });
  const show = () => { setOpen(true); ref.current?.showModal(); };

  return (
    <>
      <button type="button" className="btn btn-ghost" onClick={show}><Sparkle size={14} /> {t("Start from a resolved ticket")}</button>
      {/* native modal dialog: traps focus, closes on Escape, returns focus to the button */}
      <dialog ref={ref} onClose={() => setOpen(false)} aria-labelledby="kb-pick-title"
        className="m-auto w-[min(560px,calc(100vw-2rem))] rounded-2xl border border-line bg-surface p-0 text-fg shadow-[0_30px_80px_-20px_rgb(14_26_43/.45)] backdrop:bg-navy/40 backdrop:backdrop-blur-[2px]">
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
          <h2 id="kb-pick-title" className="text-[16px] font-medium tracking-[-0.02em]">{t("Start from a resolved ticket")}</h2>
          <button type="button" className="btn btn-quiet btn-sm !px-2" onClick={() => ref.current?.close()} aria-label={t("Close")}><X size={15} /></button>
        </div>
        <div className="p-5">
          <p className="mb-3 text-[13px] text-mute">{t("The draft uses the ticket's description and the final public reply. Internal notes are never included.")}</p>
          <div className="relative">
            <label htmlFor="kb-pick-q" className="sr-only">{t("Search resolved tickets")}</label>
            <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-dim" />
            <input id="kb-pick-q" type="search" className="field !pl-10" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Search resolved tickets")} />
          </div>
          <ErrorNote error={draft.error} />
          <ul className="-mx-2 mt-3 max-h-[50vh] overflow-y-auto" aria-busy={isPending}>
            {isPending && open ? <li className="px-3 py-6 text-center text-mute"><Spinner /></li>
              : tickets?.length === 0 ? <li className="px-3 py-6 text-center text-[13.5px] text-mute">{t("No resolved tickets match.")}</li>
              : tickets?.map((x) => (
                <li key={x.id}>
                  <button type="button" disabled={draft.isPending} onClick={() => draft.mutate(x.id)}
                    className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-fg/[.05] disabled:opacity-60">
                    <span className="tabular shrink-0 text-[12px] text-dim">{ticketRef(x.number)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{x.title}</span>
                      <span className="block text-[12px] text-dim">{[x.applications?.name, x.resolved_at && t("resolved {when}", { when: ago(x.resolved_at) })].filter(Boolean).join(" · ")}</span>
                    </span>
                    {draft.isPending && draft.variables === x.id && <Spinner size={13} />}
                  </button>
                </li>
              ))}
          </ul>
        </div>
      </dialog>
    </>
  );
}
