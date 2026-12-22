import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, Sparkle } from "../../components/icons";
import { AiBadge, Spinner } from "../../components/ui";
import { getLang, t } from "../../lib/prefs";
import { api, supabase } from "../../lib/supabase";
import { articlePath } from "./data";
import { Snippet } from "./Markdown";

interface Answer {
  articles: { id: string; slug: string; title: string; summary: string; snippet: string }[];
  answer: { text: string; cited: number[] } | null;
  source: "ai" | "fallback" | "none";
}

/**
 * Self-service beside the new-request form: matching articles and an answer grounded only in them.
 * It never blocks submission; "This solved my problem" records a deflection and hands back to the page.
 */
export function SelfService({ orgId, text, onSolved }: { orgId: string; text: string; onSolved: () => void }) {
  const [result, setResult] = useState<Answer | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const asked = useRef("");

  useEffect(() => {
    const q = text.trim();
    if (q.length < 20 || q === asked.current) return;
    let live = true;
    const id = setTimeout(async () => {
      asked.current = q;
      setLoading(true);
      try { const r = await api<Answer>("/ai/kb/answer", { orgId, text: q, lang: getLang() }); if (live) setResult(r); }
      catch { /* self-service is optional: the form works without it */ }
      finally { if (live) setLoading(false); }
    }, 1100);
    return () => { live = false; clearTimeout(id); };
  }, [text, orgId]);

  const solved = async () => {
    setSaving(true);
    // best effort: a failed insert must not stand between the user and the confirmation
    await supabase.from("kb_deflections").insert({ org_id: orgId, query: text.trim().slice(0, 4000), article_ids: result?.articles.map((a) => a.id) ?? [] });
    setSaving(false);
    onSolved();
  };

  const articles = result?.articles ?? [];
  if (!articles.length) return loading && !result ? <p className="mt-3 flex items-center gap-2 px-1 text-[12.5px] text-mute" aria-live="polite"><Spinner size={11} /> {t("Looking for an existing answer…")}</p> : null;

  return (
    <section aria-labelledby="ss-title" aria-live="polite" className="card mt-4 animate-rise overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <h2 id="ss-title" className="flex items-center gap-2 text-[14px] font-medium"><Sparkle size={13} className="text-mute" /> {t("This might already be answered")}</h2>
        {loading ? <Spinner size={12} /> : result?.answer && <AiBadge source="ai" />}
      </div>

      {result?.answer && (
        <div className="border-b border-line px-5 py-4">
          <p className="text-[14.5px] leading-relaxed">
            {result.answer.text.split(/(\[\d+\])/).map((part, i) => {
              const n = /^\[(\d+)\]$/.exec(part)?.[1];
              const a = n ? articles[Number(n) - 1] : undefined;
              return a
                ? <a key={i} href={articlePath(a.slug)} target="_blank" rel="noopener" className="mx-0.5 inline-grid h-[18px] min-w-[18px] -translate-y-px place-items-center rounded-full bg-fg/[.08] px-1 align-middle text-[11px] font-semibold text-fg no-underline hover:bg-ink hover:text-on-ink"
                    aria-label={t("Source {n}: {title} (opens in a new tab)", { n: n!, title: a.title })}>{n}</a>
                : <span key={i}>{part}</span>;
            })}
          </p>
          <p className="mt-2 text-[11.5px] text-dim">{t("Written by AI from the articles below only. Check the steps in the source.")}</p>
        </div>
      )}

      <ol className="divide-y divide-line">
        {articles.map((a, i) => (
          <li key={a.id}>
            <a href={articlePath(a.slug)} target="_blank" rel="noopener" className="group flex gap-3 px-5 py-3.5 transition-colors hover:bg-fg/[.03]">
              <span className="tabular mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border border-line-strong text-[11px] font-semibold text-mute">{i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="flex items-start justify-between gap-2 text-[14px] font-medium leading-snug">
                  {a.title}<ArrowUpRight size={13} className="mt-0.5 shrink-0 text-dim group-hover:text-fg" />
                  <span className="sr-only">{t("(opens in a new tab)")}</span>
                </span>
                <Snippet text={a.snippet || a.summary} className="mt-1 line-clamp-2 text-[12.5px]" />
              </span>
            </a>
          </li>
        ))}
      </ol>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-fg/[.02] px-5 py-3.5">
        <p className="text-[12.5px] text-mute">{t("Fixed it yourself? Let us know and skip the queue.")}</p>
        <button type="button" className="btn btn-solid btn-sm" disabled={saving} onClick={solved}>
          {saving ? <Spinner size={12} /> : <><Check size={14} /> {t("This solved my problem")}</>}
        </button>
      </div>
    </section>
  );
}
