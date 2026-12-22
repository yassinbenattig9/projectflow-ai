import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Avatar, Empty, ErrorNote, Page, PageHeader, Spinner, useToast } from "../../components/ui";
import { usePeople } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { articlePath, type KbArticle, type KbVersion } from "./data";
import { lineDiff, type DiffLine } from "./diff";
import { ArticleBody } from "./Markdown";

const when = (iso: string) => new Date(iso).toLocaleString(locale(), { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export default function History() {
  const { slug = "" } = useParams();
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: people } = usePeople(me.orgId);
  const [selected, setSelected] = useState<number | "current">("current");
  const [view, setView] = useState<"changes" | "article">("changes");

  const { data, isPending } = useQuery({
    queryKey: ["kb", "history", me.orgId, slug],
    enabled: me.isStaff,
    queryFn: async () => {
      const { data: a, error } = await supabase.from("kb_articles").select("*").eq("org_id", me.orgId).eq("slug", slug).maybeSingle();
      if (error) throw error;
      if (!a) return null;
      const { data: versions, error: e2 } = await supabase.from("kb_article_versions").select("*").eq("article_id", a.id).order("version", { ascending: false });
      if (e2) throw e2;
      return { article: a as KbArticle, versions: versions as KbVersion[] };
    },
  });

  const restore = useMutation({
    mutationFn: async (v: KbVersion) => {
      const { error } = await supabase.from("kb_articles")
        .update({ title: v.title, summary: v.summary, body: v.body, tags: v.tags, category_id: v.category_id }).eq("id", data!.article.id);
      if (error) throw new Error(errorText(error));
      return v.version;
    },
    onSuccess: (n) => { qc.invalidateQueries({ queryKey: ["kb"] }); setSelected("current"); toast(t("Version {n} restored. The replaced text is kept in the history.", { n })); },
  });

  if (!me.isStaff) return <Page><Empty title={t("Only the support team can see article history")} /></Page>;
  if (isPending) return <Page><div className="skeleton h-[60vh]" /></Page>;
  if (!data) return <Page><Empty title={t("Article not found")} action={<Link to="/app/kb" className="btn btn-ghost">{t("Back to the knowledge base")}</Link>} /></Page>;

  const { article, versions } = data;
  const shown = selected === "current" ? article : versions.find((v) => v.version === selected) ?? article;
  const entries = [
    { key: "current" as const, label: t("Current version"), at: article.updated_at, by: article.updated_by ?? article.author_id },
    ...versions.map((v) => ({ key: v.version, label: t("Version {n}", { n: v.version }), at: v.saved_at, by: v.edited_by })),
  ];

  return (
    <Page wide>
      <nav aria-label={t("Breadcrumb")} className="mb-4 text-[13px] text-mute">
        <Link to="/app/kb" className="hover:text-fg">{t("Knowledge")}</Link> <span aria-hidden>/</span> <Link to={articlePath(article.slug)} className="hover:text-fg">{article.title}</Link>
      </nav>
      <PageHeader title={t("Past")} accent={t("versions.")}>{t("Every save of a published article keeps the text it replaced.")}</PageHeader>

      <div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
        <ol className="card h-fit p-1.5" aria-label={t("Versions")}>
          {entries.map((e) => {
            const person = e.by ? people?.get(e.by) : undefined;
            return (
              <li key={e.key}>
                <button type="button" aria-current={selected === e.key} onClick={() => setSelected(e.key)}
                  className={clsx("flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors", selected === e.key ? "bg-ink text-on-ink" : "hover:bg-fg/[.05]")}>
                  <Avatar name={person?.full_name} color={person?.avatar_color} size={26} />
                  <span className="min-w-0">
                    <span className="block text-[13.5px] font-medium">{e.label}</span>
                    <span className={clsx("block truncate text-[12px]", selected === e.key ? "opacity-75" : "text-dim")}>{when(e.at)}{person && ` · ${person.full_name}`}</span>
                  </span>
                </button>
              </li>
            );
          })}
          {versions.length === 0 && <li className="px-3 py-3 text-[12.5px] text-dim">{t("No earlier versions yet. They appear after the first edit of a published article.")}</li>}
        </ol>

        <section className="card min-w-0 p-6 md:p-8" aria-live="polite">
          {selected !== "current" && (
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-fg/[.03] px-4 py-3">
              <p className="text-[13px] text-mute">{t("You're viewing an earlier version.")}</p>
              <button type="button" className="btn btn-solid btn-sm" disabled={restore.isPending} onClick={() => restore.mutate(shown as KbVersion)}>
                {restore.isPending ? <Spinner size={12} /> : t("Restore this version")}
              </button>
            </div>
          )}
          <ErrorNote error={restore.error} />
          {selected !== "current" && (
            <div className="mb-5 flex rounded-full border border-line p-0.5 sm:w-fit" role="tablist" aria-label={t("View")}>
              {(["changes", "article"] as const).map((v) => (
                <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)}
                  className={clsx("flex-1 whitespace-nowrap rounded-full px-3 py-1 text-[12.5px] font-medium", view === v ? "bg-ink text-on-ink" : "text-mute hover:text-fg")}>
                  {v === "changes" ? t("Changes since this version") : t("This version")}
                </button>
              ))}
            </div>
          )}
          {selected !== "current" && view === "changes" ? (
            <Diff lines={lineDiff([shown.title, "", shown.summary, "", shown.body].join("\n"), [article.title, "", article.summary, "", article.body].join("\n"))} />
          ) : <>
            <h2 className="text-[26px] font-medium leading-tight tracking-[-0.03em]">{shown.title}</h2>
            {shown.summary && <p className="mt-2 text-[15.5px] text-mute">{shown.summary}</p>}
            <hr className="my-6 max-w-[68ch] border-line" />
            <ArticleBody markdown={shown.body} />
          </>}
        </section>
      </div>
    </Page>
  );
}

/** Removed lines (−) and added lines (+) from the selected version to the current text; long unchanged runs fold away. */
function Diff({ lines }: { lines: DiffLine[] }) {
  const added = lines.filter((l) => l.type === "add").length, removed = lines.filter((l) => l.type === "del").length;
  const rows: (DiffLine | { type: "fold"; n: number })[] = [];
  for (let i = 0; i < lines.length; ) {
    let j = i;
    while (j < lines.length && lines[j]!.type === "same") j++;
    const run = j - i;
    if (run > 6) { rows.push(...lines.slice(i, i + 2), { type: "fold", n: run - 4 }, ...lines.slice(j - 2, j)); i = j; }
    else if (run > 0) { rows.push(...lines.slice(i, j)); i = j; }
    else rows.push(lines[i++]!);
  }
  if (!added && !removed) return <p className="text-[14px] text-mute">{t("No differences with the current text.")}</p>;
  return (
    <div>
      <p className="mb-3 text-[12.5px] text-mute">{t("Lines added: {added} · removed: {removed}", { added, removed })}</p>
      <div className="overflow-x-auto rounded-xl border border-line font-mono text-[12.5px] leading-relaxed" tabIndex={0} aria-label={t("Changes since this version")}>
        {rows.map((r, i) => r.type === "fold"
          ? <div key={i} className="border-y border-line bg-fg/[.03] px-3 py-1 text-dim">{t("… {n} unchanged lines", { n: r.n })}</div>
          : (
            <div key={i} className={clsx("flex min-w-fit whitespace-pre-wrap", r.type === "add" && "bg-ok/10", r.type === "del" && "bg-bad/10")}>
              <span aria-hidden className={clsx("w-7 shrink-0 select-none text-center", r.type === "add" ? "text-ok" : r.type === "del" ? "text-bad" : "text-dim")}>{r.type === "add" ? "+" : r.type === "del" ? "−" : ""}</span>
              <span className="sr-only">{r.type === "add" ? t("Added:") : r.type === "del" ? t("Removed:") : ""}</span>
              <span className={clsx("pr-3", r.type === "same" && "text-mute", r.type === "del" && "line-through decoration-bad/40")}>{r.text || " "}</span>
            </div>
          ))}
      </div>
    </div>
  );
}
