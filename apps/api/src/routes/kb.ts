import type { SupabaseClient } from "@supabase/supabase-js";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { structured, untrusted } from "../lib/ai.js";
import { body, isStaff, role, type App } from "../lib/ctx.js";

/** Knowledge base AI: grounded self-service answers, article drafts from resolved tickets, and translations. */

interface Hit { id: string; slug: string; title: string; summary: string; snippet: string; rank: number; lang: string }
const Lang = z.enum(["en", "fr"]);
const LANGUAGE = { en: "English", fr: "French" } as const;

/** Keeps only [n] markers that point at a source we actually sent, and the ordered list of those sources. */
export function cleanCitations(text: string, sources: number) {
  const normal = text
    .replace(/【\s*(\d+)[^】]*】/g, "[$1]") // full-width brackets some models emit
    .replace(/\[\^?\s*(\d+(?:\s*[,;]\s*\d+)*)\s*\]/g, (_, list: string) => list.split(/[,;]/).map((n) => `[${n.trim()}]`).join(""))
    .replace(/\[\s*\]/g, "");
  const out = normal.replace(/\s*\[(\d+)\]/g, (m, n: string) => (Number(n) >= 1 && Number(n) <= sources ? m : ""))
    .replace(/\]\s+\[/g, "][").replace(/[ \t]{2,}/g, " ").replace(/\s+([.,;:!?])/g, "$1").trim();
  const cited = [...new Set([...out.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
  return { text: out, cited };
}

// the user is already on the request form: advice to open a ticket or call support is noise there
const TICKET_ADVICE = /\b(create|open|submit|raise|log|file)\b[^.!?\n]{0,40}\b(request|ticket)s?\b|\bcontact\b[^.!?\n]{0,20}\b(support|helpdesk|it)\b|\b(cr[ée]+z|cr[ée]er|ouvr\w*|soumet\w*)\b[^.!?\n]{0,40}\b(demande|ticket)s?\b|\bcontact\w*\b[^.!?\n]{0,20}\bsupport\b/i;

/** The answer as plain text with valid citations only, without "create a ticket" advice. Null if nothing grounds it. */
export function groundedAnswer(answer: string, sources: number[], count: number) {
  const plain = answer.replace(/\*\*?|__|`|^#+\s*/gm, "").replace(/\s*\b(sources?|r[ée]f[ée]rences?)\s*:\s*[\d\s,;[\]]*$/gim, "").replace(/\s*\((?:sources?|voir|see)\s*:?\s*[\d\s,;]+\)/gi, "");
  const kept = (plain.match(/[^.!?\n]+[.!?]*(\s*\[\d+\])*[.!?]*/g) ?? []).filter((x) => !TICKET_ADVICE.test(x)).join(" ");
  const cleaned = cleanCitations(kept, count);
  const listed = sources.filter((n) => n >= 1 && n <= count);
  if (cleaned.text.length < 20 || (!cleaned.cited.length && !listed.length)) return null;
  if (cleaned.cited.length) return cleaned;
  const cited = [...new Set(listed)].sort((a, b) => a - b);
  return { text: `${cleaned.text} ${cited.map((n) => `[${n}]`).join("")}`, cited };
}

/** Deterministic article draft when the model is unavailable: title, the problem, and the final staff reply as the fix. */
export function draftFallback(t: { title: string; description: string; application?: string | null }, finalReply: string | null) {
  const tags = [t.application?.toLowerCase()].filter((x): x is string => !!x);
  const body = [
    "## Symptoms", "", t.description.trim() || "_Describe what the user sees._", "",
    "## Solution", "", finalReply?.trim() || "_Describe the steps that fixed it._", "",
    "## If it happens again", "", "Create a request and mention this article.",
  ].join("\n");
  return { title: t.title, summary: t.description.trim().split(/\n/)[0]!.slice(0, 200), body, tags };
}

async function staffArticle(db: SupabaseClient, id: string, userId: string) {
  const { data: a } = await db.from("kb_articles").select("id, org_id, title, summary, body, tags, lang, group_id, category_id, audience").eq("id", id).maybeSingle();
  if (!a) throw new HTTPException(404, { message: "Article not found" });
  if (!isStaff(await role(db, a.org_id, userId))) throw new HTTPException(403, { message: "Staff only" });
  return a as { id: string; org_id: string; title: string; summary: string; body: string; tags: string[]; lang: "en" | "fr"; group_id: string; category_id: string | null; audience: string };
}

export default function kb(app: App) {
  // ─── Self-service answer: search with the caller's own permissions, answer only from the top published articles.
  app.post("/ai/kb/answer", async (c) => {
    const { orgId, text, lang } = await body(c, z.object({ orgId: z.string().uuid(), text: z.string().trim().min(20).max(4000), lang: Lang.default("en") }));
    const db = c.get("db");
    const { data: hits, error } = await db.rpc("kb_search", { p_org: orgId, p_query: text, p_limit: 3, p_published_only: true, p_lang: lang });
    if (error) throw new HTTPException(400, { message: error.message });
    const articles = ((hits ?? []) as Hit[]).map(({ id, slug, title, summary, snippet, lang }) => ({ id, slug, title, summary, snippet, lang }));
    if (!articles.length) {
      console.info("[kb] answer: no matching article", { lang, chars: text.length });
      return c.json({ articles, answer: null, source: "none" });
    }

    const { data: full } = await db.from("kb_articles").select("id, body").in("id", articles.map((a) => a.id));
    const bodies = new Map((full ?? []).map((a) => [a.id as string, a.body as string]));
    const context = articles.map((a, i) => untrusted(`article ${i + 1}`, `# ${a.title}\n${a.summary}\n\n${(bodies.get(a.id) ?? "").slice(0, 3500)}`)).join("\n\n");

    const ai = await structured({
      org: orgId, user: c.get("userId"), automatic: true,
      model: "fast",
      tool: "kb_answer",
      maxTokens: 700,
      system:
        "You help employees fix IT problems themselves using the company knowledge base. Answer ONLY from the numbered articles provided, " +
        "whatever language they are written in. If they do not address the user's problem, set relevant to false and leave answer empty. " +
        "Otherwise give the concrete steps in at most 90 words, plain text without markdown, and cite the articles you used as [1], [2] right after " +
        "the sentence they support. List the numbers of the articles you used in sources. The user is already filling in a support request: " +
        "never tell them to create a ticket or request or to contact support. Never invent steps, links or contacts. " +
        `Write the answer in ${LANGUAGE[lang]}.`,
      prompt: `${context}\n\nThe user's problem:\n${untrusted("requester", text)}`,
      schema: {
        type: "object",
        properties: { relevant: { type: "boolean" }, answer: { type: "string" }, sources: { type: "array", items: { type: "integer" } } },
        required: ["relevant", "answer", "sources"],
      },
      // long answers are trimmed, not rejected: a strict max made longer French answers fail validation and fall back silently
      parse: z.object({ relevant: z.boolean(), answer: z.string().transform((x) => x.slice(0, 2000)), sources: z.array(z.coerce.number().int()).default([]) }),
    });
    if (!ai) {
      console.warn("[kb] answer: model unavailable or invalid output, showing articles only", { lang, articles: articles.length });
      return c.json({ articles, answer: null, source: "fallback" });
    }
    const answer = ai.relevant ? groundedAnswer(ai.answer, ai.sources, articles.length) : null;
    if (!answer) console.info("[kb] answer: refused", { lang, relevant: ai.relevant, chars: ai.answer.length });
    return c.json({ articles, answer, source: "ai" });
  });

  // ─── Translate an article into the other language (staff); the editor saves it as a linked translation.
  app.post("/ai/kb/translate", async (c) => {
    const { articleId, target } = await body(c, z.object({ articleId: z.string().uuid(), target: Lang }));
    const db = c.get("db");
    const a = await staffArticle(db, articleId, c.get("userId"));
    if (a.lang === target) throw new HTTPException(409, { message: "The article is already in that language" });
    const base = { lang: target, group_id: a.group_id, category_id: a.category_id, audience: a.audience };

    const ai = await structured({
      org: a.org_id, user: c.get("userId"),
      model: "balanced",
      tool: "kb_translation",
      maxTokens: 4000,
      system:
        `Translate an internal IT knowledge base article into ${LANGUAGE[target]}. Keep the Markdown structure exactly (headings, lists, tables, code, ` +
        "links). Do not translate product names, menu paths shown in code spans, error codes or URLs. Use the natural, concise tone of an IT help page. " +
        "Tags: translate each, lowercase.",
      prompt: `Translate this ${LANGUAGE[a.lang]} article into ${LANGUAGE[target]}. Every returned field must be in ${LANGUAGE[target]}.\n\n` +
        untrusted("article", `Title: ${a.title}\nSummary: ${a.summary}\nTags: ${a.tags.join(", ")}\n\n${a.body}`),
      schema: {
        type: "object",
        properties: { title: { type: "string" }, summary: { type: "string" }, body: { type: "string" }, tags: { type: "array", items: { type: "string" } } },
        required: ["title", "summary", "body", "tags"],
      },
      parse: z.object({ title: z.string().min(3).max(200), summary: z.string().transform((x) => x.slice(0, 400)), body: z.string().min(1).max(100000), tags: z.array(z.string().max(40)).max(12) }),
    });
    // a "translation" identical to the source is an echo, not a translation
    const ok = ai && ai.title.trim() !== a.title.trim() && ai.body.trim() !== a.body.trim() ? ai : null;
    if (!ok) console.warn("[kb] translate: model unavailable, invalid or untranslated output; copying the original");
    return c.json(ok
      ? { ...base, ...ok, tags: ok.tags.map((x) => x.toLowerCase().trim()).filter(Boolean), source: "ai" }
      : { ...base, title: a.title, summary: a.summary, body: a.body, tags: a.tags, source: "fallback" });
  });

  // ─── Draft an article from a resolved ticket (staff).
  app.post("/ai/kb/draft-from-ticket", async (c) => {
    const { ticketId, lang } = await body(c, z.object({ ticketId: z.string().uuid(), lang: Lang.default("en") }));
    const db = c.get("db");
    const { data: t } = await db.from("tickets").select("id, org_id, title, description, status, requester_id, applications(name)").eq("id", ticketId).maybeSingle();
    if (!t) throw new HTTPException(404, { message: "Ticket not found" });
    if (!isStaff(await role(db, t.org_id, c.get("userId")))) throw new HTTPException(403, { message: "Staff only" });
    if (!["resolved", "closed"].includes(t.status)) throw new HTTPException(409, { message: "Only resolved tickets can become articles" });

    // public thread only: internal notes may hold details that must not end up in an article
    const { data: comments } = await db.from("ticket_comments").select("body, author_id").eq("ticket_id", t.id).eq("is_internal", false).order("created_at");
    const thread = comments ?? [];
    const finalReply = [...thread].reverse().find((m) => m.author_id !== t.requester_id)?.body ?? null;
    const application = (t.applications as { name?: string } | null)?.name ?? null;
    const categories = await loadCategories(db, t.org_id);

    const ai = await structured({
      org: t.org_id, user: c.get("userId"),
      model: "balanced",
      tool: "kb_draft",
      maxTokens: 1800,
      system:
        "Turn a resolved IT support ticket into a reusable knowledge base article for employees. Generalise: remove names, ticket numbers, " +
        `dates and anything personal. Write in clear ${LANGUAGE[lang]} Markdown with '## ' sections (Symptoms, Cause if known, Solution as numbered steps, ` +
        "If it still fails). Keep it under 300 words. Title: what the reader is trying to fix, max 80 characters. Summary: one sentence. " +
        "Tags: 2 to 5 lowercase keywords. Pick the best category id from the list or null.",
      prompt: `Categories:\n${categories.map((x) => `- ${x.id} | ${x.name}`).join("\n") || "(none)"}\n\nApplication: ${application ?? "unknown"}\n\n${untrusted("ticket",
        `Title: ${t.title}\n\nDescription:\n${t.description}\n\nPublic thread:\n${thread.map((m) => `${m.author_id === t.requester_id ? "User" : "Support"}: ${m.body}`).join("\n---\n") || "(none)"}`)}`,
      schema: {
        type: "object",
        properties: {
          title: { type: "string" }, summary: { type: "string" }, body: { type: "string" },
          tags: { type: "array", items: { type: "string" }, maxItems: 6 }, category_id: { type: ["string", "null"] },
        },
        required: ["title", "summary", "body", "tags", "category_id"],
      },
      parse: z.object({
        title: z.string().min(3).max(200), summary: z.string().max(400), body: z.string().min(20).max(20000),
        tags: z.array(z.string().max(40)).max(6), category_id: z.string().nullable(),
      }),
    });
    if (ai) {
      const category_id = categories.find((x) => x.id === ai.category_id)?.id ?? null; // never trust ids the model invents
      return c.json({ ...ai, tags: ai.tags.map((x) => x.toLowerCase().trim()).filter(Boolean), category_id, source: "ai" });
    }
    return c.json({ ...draftFallback({ ...t, application }, finalReply), category_id: null, source: "fallback" });
  });
}

async function loadCategories(db: SupabaseClient, orgId: string) {
  const { data } = await db.from("kb_categories").select("id, name").eq("org_id", orgId).order("position");
  return (data ?? []) as { id: string; name: string }[];
}
