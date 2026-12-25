import { useQuery } from "@tanstack/react-query";
import { getLang, t, type Lang } from "../../lib/prefs";
import { supabase } from "../../lib/supabase";

export type KbStatus = "draft" | "published" | "archived";
export type KbAudience = "staff" | "everyone";

export interface KbCategory { id: string; org_id: string; name: string; description: string; position: number }
export interface KbArticle {
  id: string; org_id: string; category_id: string | null; title: string; slug: string; summary: string; body: string; tags: string[];
  status: KbStatus; audience: KbAudience; author_id: string; updated_by: string | null; view_count: number;
  helpful_yes: number; helpful_no: number; published_at: string | null; created_at: string; updated_at: string;
  lang: Lang; group_id: string; is_public: boolean;
}
export type KbListItem = Omit<KbArticle, "body">;
export interface KbHit { id: string; slug: string; title: string; summary: string; category_id: string | null; status: KbStatus; audience: KbAudience; lang: Lang; updated_at: string; rank: number; snippet: string }
export interface KbVersion { id: number; version: number; title: string; summary: string; body: string; tags: string[]; category_id: string | null; edited_by: string | null; saved_at: string }

/** Everything but the body: what lists and cards need. */
export const LIST_COLS = "id, org_id, category_id, title, slug, summary, tags, status, audience, author_id, updated_by, view_count, helpful_yes, helpful_no, published_at, created_at, updated_at, lang, group_id, is_public";

export const LANG_NAME: Record<Lang, string> = { en: "English", fr: "Français" };
export const otherLang = (l: Lang): Lang => (l === "en" ? "fr" : "en");

/** Singular in French also covers 0 ("0 résultat"); English only 1. */
export const isOne = (n: number) => n === 1 || (n === 0 && getLang() === "fr");

/** One article per translation group: the reader's language when it exists, else the other one. Keeps the input order. */
export function preferLang<T extends { group_id: string; lang: Lang }>(items: T[], lang: Lang = getLang()): T[] {
  const best = new Map<string, T>();
  for (const a of items) { const cur = best.get(a.group_id); if (!cur || (cur.lang !== lang && a.lang === lang)) best.set(a.group_id, a); }
  return items.filter((a) => best.get(a.group_id) === a);
}

export const KB_STATUS: Record<KbStatus, { label: string; tone: string }> = {
  draft: { get label() { return t("Draft"); }, tone: "#a0a8b5" },
  published: { get label() { return t("Published"); }, tone: "#1fa86b" },
  archived: { get label() { return t("Archived"); }, tone: "#7f8794" },
};

export function useCategories(orgId: string) {
  return useQuery({
    queryKey: ["kb", "categories", orgId],
    queryFn: async () => {
      const { data, error } = await supabase.from("kb_categories").select("*").eq("org_id", orgId).order("position").order("name");
      if (error) throw error;
      return data as KbCategory[];
    },
  });
}

/** Articles the viewer can read (RLS), archived ones left out unless asked for. */
export function useArticles(orgId: string, opts: { archived?: boolean } = {}) {
  return useQuery({
    queryKey: ["kb", "articles", orgId, !!opts.archived],
    queryFn: async () => {
      let q = supabase.from("kb_articles").select(LIST_COLS).eq("org_id", orgId);
      if (!opts.archived) q = q.neq("status", "archived");
      const { data, error } = await q.order("updated_at", { ascending: false }).limit(500);
      if (error) throw error;
      return data as KbListItem[];
    },
  });
}

export function useSearch(orgId: string, query: string, publishedOnly = false) {
  const q = query.trim();
  const lang = getLang();
  return useQuery({
    queryKey: ["kb", "search", orgId, q, publishedOnly, lang],
    enabled: q.length >= 2,
    placeholderData: (prev) => prev,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("kb_search", { p_org: orgId, p_query: q, p_limit: 12, p_published_only: publishedOnly, p_lang: lang });
      if (error) throw error;
      return data as KbHit[];
    },
  });
}

export const articlePath = (slug: string) => `/app/kb/${slug}`;

/** ⌘K palette results (registry `search` hook). */
export async function searchKb(orgId: string, q: string, lang: string) {
  if (q.trim().length < 2) return [];
  const { data } = await supabase.rpc("kb_search", { p_org: orgId, p_query: q.trim(), p_limit: 5, p_published_only: false, p_lang: lang });
  return ((data ?? []) as KbHit[]).slice(0, 5).map((h) => ({ label: h.title, hint: t("Article"), to: articlePath(h.slug) }));
}
