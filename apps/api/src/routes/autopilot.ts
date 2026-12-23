import type { SupabaseClient } from "@supabase/supabase-js";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { structured, untrusted } from "../lib/ai.js";
import { admin, body, env, isStaff, role, type App } from "../lib/ctx.js";

/**
 * AI Autopilot: a drafted resolution reply for a ticket, grounded in published KB articles and (for staff) the most
 * similar resolved tickets, with the sources it used. Staff send or discard it; in "auto_reply" mode the cron pass
 * posts it on new tickets when the model is confident. It only replies: never a status change, never a close.
 */

type Kind = "article" | "ticket";
export interface Source { kind: Kind; id: string; title: string; ref: string }
interface Candidate extends Source { key: string; text: string }
interface Ticket { id: string; org_id: string; title: string; description: string; status: string; requester_id: string; assignee_id: string | null }
export interface Draft { draft: string; sources: Source[]; confidence: number; engine: "ai" | "fallback" }

const TICKET_COLS = "id, org_id, title, description, status, requester_id, assignee_id";
const CLOSED = ["resolved", "closed", "cancelled"];
const FALLBACK_CONFIDENCE = 0.2; // a keyword match is a hint, never good enough to send on its own
const UNGROUNDED_CAP = 0.3; // a reply that cites nothing we retrieved is not grounded

/** French or English, from the requester's own words (the fallback text has to be in their language). */
export function guessLang(text: string): "en" | "fr" {
  const fr = text.match(/\b(je|j'|le|la|les|une?|des|du|est|pas|mon|ma|mes|pour|avec|dans|sur|ne|plus|depuis|bonjour|merci)\b/gi)?.length ?? 0;
  const en = text.match(/\b(i|the|an?|is|not|my|for|with|in|on|it|since|hello|hi|thanks|can't|doesn't)\b/gi)?.length ?? 0;
  return fr > en ? "fr" : "en";
}

/** Without a model: point to the best matching article, in the requester's language, with low confidence. */
export function fallbackDraft(article: { title: string; summary: string; slug: string }, lang: "en" | "fr") {
  const url = `${env.WEB_ORIGIN.split(",")[0]!.replace(/\/$/, "")}/app/kb/${article.slug}`;
  const summary = article.summary.trim();
  return tidy(lang === "fr"
    ? `Bonjour,\n\nCet article de la base de connaissances devrait vous aider : « ${article.title} ».${summary ? `\n\n${summary}` : ""}\n\n${url}\n\nDites-nous si le problème persiste.`
    : `Hi,\n\nThis knowledge base article should help: "${article.title}".${summary ? `\n\n${summary}` : ""}\n\n${url}\n\nLet us know if the problem persists.`);
}

/** Keeps only source keys we sent, once each, and drops inline [A1]/[T2] markers from text going to a requester. */
export function checkSources(reply: string, ids: string[], keys: string[]) {
  const valid = [...new Set(ids.map((x) => x.trim().toUpperCase()))].filter((x) => keys.includes(x));
  const rejected = ids.filter((x) => !keys.includes(x.trim().toUpperCase()));
  const text = tidy(reply.replace(/[ \t]*[[(【]\s*(?:[AT]\d+\s*[,;]?\s*)+[\])】]/gi, ""));
  return { text, valid, rejected };
}

/**
 * Plain spaces and line breaks only: models emit U+202F and other exotic spaces that some fonts draw with no width
 * ("containsMicrosoftOffice"), and sometimes run numbered steps into one paragraph. Steps go one per line.
 */
export function tidy(text: string) {
  let out = text.replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, " ")
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "").replace(/[ \t]{2,}/g, " ");
  // "… 1. Do this. 2. Then that." on one line: break before each step, in order
  if (/(^|\s)1[.)] \S[\s\S]*\s2[.)] \S/.test(out) && !/\n\s*2[.)] /.test(out)) {
    for (let n = 1, at = 0; ; n++) {
      const m = new RegExp(`(^|[ \\t])${n}([.)]) (?=\\S)`).exec(out.slice(at));
      if (!m) break;
      const i = at + m.index;
      const head = out.slice(0, i).replace(/[ \t]+$/, "");
      const sep = !head || head.endsWith("\n") ? "" : n === 1 ? "\n\n" : "\n";
      out = `${head}${sep}${n}${m[2]} ${out.slice(i + m[0].length)}`;
      at = head.length + sep.length + String(n).length + 2;
    }
  }
  return out.split("\n").map((l) => l.replace(/[ \t]+$/, "")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function candidates(db: SupabaseClient, t: Ticket, withTickets: boolean): Promise<Candidate[]> {
  const query = `${t.title}\n${t.description}`.slice(0, 1500);
  const [{ data: hits, error: kbError }, similar] = await Promise.all([
    db.rpc("kb_search", { p_org: t.org_id, p_query: query, p_limit: 4, p_published_only: true }),
    withTickets ? db.rpc("autopilot_similar", { p_ticket: t.id, p_limit: 5 }) : Promise.resolve({ data: [], error: null }),
  ]);
  if (kbError || similar.error) throw new Error(`[autopilot] retrieval failed: ${(kbError ?? similar.error)!.message}`);
  // the reply goes to a requester: staff-only articles can't ground it
  const articles = ((hits ?? []) as { id: string; slug: string; title: string; summary: string; audience: string }[]).filter((a) => a.audience === "everyone");
  const { data: bodies } = articles.length ? await db.from("kb_articles").select("id, body").in("id", articles.map((a) => a.id)) : { data: [] };
  const body = new Map((bodies ?? []).map((b) => [b.id as string, b.body as string]));
  return [
    ...articles.map((a, i) => ({ key: `A${i + 1}`, kind: "article" as const, id: a.id, title: a.title, ref: a.slug,
      text: `# ${a.title}\n${a.summary}\n\n${(body.get(a.id) ?? "").slice(0, 3000)}` })),
    ...((similar.data ?? []) as { id: string; number: number; title: string; description: string; resolution: string }[]).map((s, i) => ({
      key: `T${i + 1}`, kind: "ticket" as const, id: s.id, title: s.title, ref: String(s.number),
      text: `Problem: ${s.title}\n${s.description}\n\nHow support resolved it:\n${s.resolution.slice(0, 1500)}` })),
  ];
}

/** The draft for one ticket, or null when nothing in the KB or past tickets relates to it. `db` decides what is visible. */
const LANGUAGE = { en: "English", fr: "French" } as const;

/** `lang`: the reader's language (the staff member's UI); auto mode passes none and follows the requester's words. */
export async function draftFor(db: SupabaseClient, t: Ticket, withTickets: boolean, lang?: "en" | "fr"): Promise<Draft | null> {
  const found = await candidates(db, t, withTickets);
  if (!found.length) return null;
  // public thread only: internal notes must never reach text that is sent to the requester
  const { data: thread } = await db.from("ticket_comments").select("body, author_id").eq("ticket_id", t.id).eq("is_internal", false).order("created_at");
  const keys = found.map((x) => x.key);

  const ai = await structured({
    model: "balanced",
    tool: "resolution",
    maxTokens: 900,
    system:
      "You are an IT support engineer drafting the reply that resolves a ticket. Use ONLY the numbered sources: knowledge base articles (A…) " +
      "and past tickets resolved by support (T…). Give the concrete steps in at most 150 words, plain text without markdown " +
      "(no bold, no headings), one numbered step per line (1., 2., …) with a blank line between the greeting, the steps and the closing. " +
      `${lang ? `Write the reply in ${LANGUAGE[lang]}. ` : "Write the reply in the language the requester wrote in. "}` +
      "Never mention other people, their tickets or any personal detail from past tickets; never invent steps, links " +
      "or contacts; do not put source markers in the reply. List the keys of the sources you used in source_ids. Confidence (0 to 1) is how " +
      "sure you are this reply solves the problem without further questions; if the sources do not address it, answer with a short question " +
      "asking for the missing detail and a confidence below 0.3.",
    prompt: `${found.map((x) => untrusted(`source ${x.key}`, x.text)).join("\n\n")}\n\nThe ticket to answer:\n${untrusted("ticket",
      `Title: ${t.title}\n\n${t.description}\n\n${(thread ?? []).map((m) => `${m.author_id === t.requester_id ? "Requester" : "Support"}: ${m.body}`).join("\n---\n")}`)}`,
    schema: {
      type: "object",
      properties: { reply: { type: "string" }, confidence: { type: "number", minimum: 0, maximum: 1 }, source_ids: { type: "array", items: { type: "string" } } },
      required: ["reply", "confidence", "source_ids"],
    },
    parse: z.object({ reply: z.string().transform((x) => x.slice(0, 4000)), confidence: z.number().min(0).max(1), source_ids: z.array(z.string()).default([]) }),
  });

  if (ai) {
    const { text, valid, rejected } = checkSources(ai.reply, ai.source_ids, keys);
    if (rejected.length) console.warn("[autopilot] dropped invented source ids", { ticket: t.id, rejected: rejected.slice(0, 5) });
    if (text.length >= 20) {
      const sources = valid.map((k) => found.find((x) => x.key === k)!).map(({ kind, id, title, ref }) => ({ kind, id, title, ref }));
      return { draft: text, sources, confidence: sources.length ? ai.confidence : Math.min(ai.confidence, UNGROUNDED_CAP), engine: "ai" };
    }
  }
  const best = found.find((x) => x.kind === "article");
  if (!best) return null; // a past ticket alone is not something to send as is
  const { data: a } = await db.from("kb_articles").select("summary").eq("id", best.id).maybeSingle();
  return {
    draft: fallbackDraft({ title: best.title, summary: (a?.summary as string | undefined) ?? "", slug: best.ref }, lang ?? guessLang(`${t.title} ${t.description}`)),
    sources: [{ kind: best.kind, id: best.id, title: best.title, ref: best.ref }], confidence: FALLBACK_CONFIDENCE, engine: "fallback",
  };
}

async function settings(orgId: string) {
  const { data } = await admin.from("autopilot_settings").select("mode, min_confidence, updated_by").eq("org_id", orgId).maybeSingle();
  return (data ?? { mode: "suggest", min_confidence: 0.8, updated_by: null }) as { mode: "off" | "suggest" | "auto_reply"; min_confidence: number; updated_by: string | null };
}

async function staffTicket(db: SupabaseClient, id: string, userId: string) {
  const { data: t } = await db.from("tickets").select(TICKET_COLS).eq("id", id).maybeSingle();
  if (!t) throw new HTTPException(404, { message: "Ticket not found" });
  if (!isStaff(await role(db, t.org_id, userId))) throw new HTTPException(403, { message: "Staff only" });
  return t as Ticket;
}

const RUN_COLS = "id, ticket_id, draft, sources, confidence, engine, outcome, created_by, created_at";

/** Marks a drafted run as handled exactly once (two clicks, two tabs: only the first wins). */
async function claim(db: SupabaseClient, runId: string, userId: string, outcome: "sent" | "discarded") {
  const { data: run } = await db.from("autopilot_runs").select("id, ticket_id, draft, outcome").eq("id", runId).maybeSingle(); // RLS: staff of the org
  if (!run) throw new HTTPException(404, { message: "Suggestion not found" });
  const { data, error } = await admin.from("autopilot_runs").update({ outcome, decided_by: userId, decided_at: new Date().toISOString() })
    .eq("id", runId).eq("outcome", "drafted").select("id");
  if (error) throw error;
  if (!data.length) throw new HTTPException(409, { message: "This suggestion was already handled" });
  return run as { id: string; ticket_id: string; draft: string };
}

/** Auto mode: draft a reply for each new, unanswered ticket once, and post it when confident. Runs from the cron pass. */
export async function runAutopilot() {
  const { data: orgs, error } = await admin.from("autopilot_settings").select("org_id, min_confidence, updated_by").eq("mode", "auto_reply");
  if (error) throw error;
  let sent = 0;
  for (const o of orgs ?? []) {
    const { data: fresh } = await admin.from("tickets").select(TICKET_COLS).eq("org_id", o.org_id).in("status", ["new", "queued", "assigned"])
      .is("first_response_at", null).gte("created_at", new Date(Date.now() - 2 * 86_400_000).toISOString()).order("created_at").limit(20);
    if (!fresh?.length) continue;
    const { data: done } = await admin.from("autopilot_runs").select("ticket_id").in("ticket_id", fresh.map((t) => t.id));
    const seen = new Set((done ?? []).map((r) => r.ticket_id as string));
    for (const t of fresh as Ticket[]) {
      if (seen.has(t.id)) continue;
      try {
        // KB only: past tickets belong to other requesters, and nobody reviews this reply before they would read it
        const d = await draftFor(admin, t, false);
        if (!d) continue;
        const { data: run, error: e } = await admin.from("autopilot_runs").insert({ ticket_id: t.id, org_id: t.org_id, ...d, created_by: null }).select("id").single();
        if (e) throw e;
        const author = t.assignee_id ?? o.updated_by;
        if (d.engine === "ai" && d.confidence >= o.min_confidence && author) {
          const { error: se } = await admin.rpc("autopilot_auto_send", { p_run: run.id, p_author: author });
          if (se) throw se;
          sent++;
        }
      } catch (err) {
        console.warn("[autopilot] auto reply failed", { ticket: t.id, error: (err as Error).message });
      }
    }
  }
  if (sent) console.info("[autopilot] auto replies sent", { sent });
  return sent;
}

export default function autopilot(app: App) {
  // ─── The open suggestion for a ticket (if any) and the org's mode, for the ticket panel.
  app.get("/v1/autopilot/:ticketId", async (c) => {
    const db = c.get("db");
    const t = await staffTicket(db, c.req.param("ticketId"), c.get("userId"));
    const [{ mode, min_confidence }, { data: run }] = await Promise.all([
      settings(t.org_id),
      db.from("autopilot_runs").select(RUN_COLS).eq("ticket_id", t.id).eq("outcome", "drafted").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    return c.json({ mode, min_confidence, run: run ?? null });
  });

  // ─── Generate a draft (staff). The global /ai/* rate limit applies.
  app.post("/ai/autopilot/:ticketId", async (c) => {
    const db = c.get("db");
    const t = await staffTicket(db, c.req.param("ticketId"), c.get("userId"));
    if ((await settings(t.org_id)).mode === "off") throw new HTTPException(409, { message: "Autopilot is turned off for this workspace" });
    if (["closed", "cancelled"].includes(t.status)) throw new HTTPException(409, { message: "This ticket is closed" });
    const { lang } = await body(c, z.object({ lang: z.enum(["en", "fr"]).optional() }));
    const d = await draftFor(db, t, true, lang);
    if (!d) return c.json({ run: null });
    // older open drafts are superseded by this one
    await admin.from("autopilot_runs").update({ outcome: "discarded", decided_by: c.get("userId"), decided_at: new Date().toISOString() })
      .eq("ticket_id", t.id).eq("outcome", "drafted");
    const { data: run, error } = await admin.from("autopilot_runs").insert({ ticket_id: t.id, org_id: t.org_id, ...d, created_by: c.get("userId") })
      .select(RUN_COLS).single();
    if (error) throw error;
    return c.json({ run });
  });

  // ─── Send the (possibly edited) draft as a public reply, with the caller's own permissions.
  app.post("/v1/autopilot/:runId/send", async (c) => {
    const { body: text } = await body(c, z.object({ body: z.string().trim().min(1).max(5000).optional() }));
    const db = c.get("db");
    const userId = c.get("userId");
    const { data: pre } = await db.from("autopilot_runs").select("ticket_id, tickets(status)").eq("id", c.req.param("runId")).maybeSingle();
    if (pre && ["closed", "cancelled"].includes((pre.tickets as { status?: string } | null)?.status ?? "")) throw new HTTPException(409, { message: "This ticket is closed" });
    const run = await claim(db, c.req.param("runId"), userId, "sent");
    const { data: comment, error } = await db.from("ticket_comments").insert({ ticket_id: run.ticket_id, author_id: userId, body: text ?? run.draft, is_internal: false }).select("id").single();
    if (error || !comment) {
      await admin.from("autopilot_runs").update({ outcome: "drafted", decided_by: null, decided_at: null }).eq("id", run.id); // give the draft back
      console.warn("[autopilot] send refused", { run: run.id, error: error?.message });
      throw new HTTPException(403, { message: "You can't reply on this ticket" });
    }
    await admin.from("autopilot_runs").update({ comment_id: comment.id }).eq("id", run.id);
    return c.json({ ok: true, commentId: comment.id });
  });

  app.post("/v1/autopilot/:runId/discard", async (c) => {
    await claim(c.get("db"), c.req.param("runId"), c.get("userId"), "discarded");
    return c.json({ ok: true });
  });

  // Auto mode rides on the scheduled pass: after GET /cron/jobs has authenticated and done its own work.
  app.use("/cron/jobs", async (c, next) => {
    await next();
    if (c.res.status !== 200) return;
    try { await runAutopilot(); } catch (err) { console.error("[autopilot] cron pass failed", err); }
  });
}
