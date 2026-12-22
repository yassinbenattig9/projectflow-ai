import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { MODELS } from "../lib/ai.js";
import { runLoop, type ChatMessage } from "../lib/copilot/loop.js";
import { fromWords, parseCommand } from "../lib/copilot/command.js";
import { createTools, finalize, INJECTION, systemPrompt, TicketLookup, type Proposal } from "../lib/copilot/tools.js";
import { body, role, type App } from "../lib/ctx.js";

/**
 * AI copilot chat. One request = one user turn: the tool loop runs server-side with the caller's RLS-bound client,
 * and the answer comes back whole (the web shows a typing indicator). We don't stream because the answer is only
 * safe to show after it has been checked: links to unknown ids are stripped and proposals validated at the end.
 * Writes are never executed here: proposals go back to the client, which performs them after the user confirms.
 */
const Chat = z.object({
  orgId: z.string().uuid(),
  threadId: z.string().uuid().nullish(),
  message: z.string().trim().min(1).max(4000),
  lang: z.enum(["en", "fr"]).default("en"),
  context: z.object({ ticketId: z.string().uuid().nullish(), taskId: z.string().uuid().nullish(), projectId: z.string().uuid().nullish() }).default({}),
});

const HISTORY = 12;
// shortcut: per-process limit on top of the global /ai/* one (a turn can cost 6 model calls); move to shared storage with several instances.
const turns = new Map<string, number[]>();
function limit(userId: string) {
  const now = Date.now();
  const recent = (turns.get(userId) ?? []).filter((x) => now - x < 60_000);
  if (recent.length >= 10) throw new HTTPException(429, { message: "The copilot needs a short break. Try again in a minute." });
  turns.set(userId, [...recent, now]);
}

/** What the copilot says when the model can't be reached: honest, and pointing to the places to search. */
export function fallbackAnswer(message: string, lang: "en" | "fr") {
  const q = encodeURIComponent(message.slice(0, 80));
  return lang === "fr"
    ? `Le copilote n'est pas disponible pour le moment. Vous pouvez chercher vous-même :\n\n- [Rechercher dans la base de connaissances](/app/kb?q=${q})\n- [Voir les tickets](/app/tickets)\n- [Mon travail](/app/my-work)\n\nAstuce : ⌘K ouvre la recherche partout.`
    : `The copilot isn't available right now. You can still find it yourself:\n\n- [Search the knowledge base](/app/kb?q=${q})\n- [Browse tickets](/app/tickets)\n- [My work](/app/my-work)\n\nTip: ⌘K opens search anywhere.`;
}

/**
 * Without the model, "add … to my tasks / my ticket", "remind me to …" and "add a note to my ticket …" still become
 * confirmation cards: parsed deterministically, then through the same propose_* tools (same lookups and permissions).
 * Null when the message isn't such a command.
 */
export async function localCommand(message: string, lang: "en" | "fr", tools: ReturnType<typeof createTools>): Promise<string | null> {
  const cmd = parseCommand(message);
  if (!cmd) return null;
  const fr = lang === "fr";
  try {
    if (cmd.kind === "task") await tools.execute("propose_create_task", { title: cmd.title, ticket: cmd.ticket, ...fromWords(cmd.text, lang) });
    else await tools.execute("propose_comment", { ticket: cmd.ticket, body: cmd.body, internal: cmd.internal });
  } catch (e) {
    if (e instanceof TicketLookup && e.reason === "many") {
      const list = e.candidates.map((r) => `- ${r.label.split(" · ")[0]} · ${r.label.split(" · ").slice(1).join(" · ")}`).join("\n");
      return fr ? `De quel ticket parlez-vous ?\n\n${list}\n\nRedites-le avec son numéro, par exemple « ajoute … au ticket 12 ».`
        : `Which ticket do you mean?\n\n${list}\n\nSay it again with its number, e.g. "add … to ticket 12".`;
    }
    if (e instanceof TicketLookup) return fr ? "Je ne trouve aucun ticket ouvert correspondant. Redites-le avec le numéro du ticket." : "I couldn't find an open ticket matching that. Say it again with the ticket number.";
    const why = (e as Error).message.replace(/^Not allowed[,:]?\s*(so nothing was proposed\.)?\s*/i, "").replace(/\s*Tell the user.*$/i, "");
    return fr ? `Je n'ai pas pu préparer cette action : ${why}` : `I couldn't prepare that: ${why}`;
  }
  return describeProposal(tools.proposals.at(-1)!, lang);
}

/** One honest sentence about a card, when the model didn't get to write one (no AI, or the turn failed after proposing). */
export function describeProposal(p: Proposal, lang: "en" | "fr"): string {
  const fr = lang === "fr";
  if (p.kind === "create_task") {
    const due = new Date(`${p.due_date}T12:00:00Z`).toLocaleDateString(fr ? "fr-FR" : "en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
    const on = p.ticket ? (fr ? ` pour ${p.ticket.label.split(" · ")[0]}` : ` for ${p.ticket.label.split(" · ")[0]}`) : "";
    return fr ? `Je vous propose la tâche « ${p.title} »${on}, échéance ${due.replace(/\.$/, "")}. ${p.why} Confirmez-la ci-dessous.`
      : `I've prepared a task for you: "${p.title}"${on}, due ${due}. ${p.why} Confirm it below.`;
  }
  if (p.kind === "comment") {
    const what = p.internal ? (fr ? "une note interne" : "an internal note") : (fr ? "un commentaire" : "a comment");
    return fr ? `J'ai préparé ${what} sur ${p.target.label.split(" · ")[0]}. Confirmez ci-dessous pour le publier.` : `I've drafted ${what} on ${p.target.label.split(" · ")[0]}. Confirm it below to post it.`;
  }
  return fr ? "J'ai préparé cette action. Vérifiez-la et confirmez ci-dessous." : "I've prepared this action. Review it and confirm below.";
}

/** "TCK-0243 or TCK-0250?" means nothing read aloud: when the model asked which ticket without their titles, list them. */
export function withTitles(text: string, candidates: { label: string }[]) {
  const missing = candidates.filter((r) => !text.includes(r.label.split(" · ").slice(1).join(" · ").slice(0, 20)));
  return missing.length ? `${text}\n\n${candidates.map((r) => `- ${r.label}`).join("\n")}` : text;
}

export default function copilot(app: App) {
  app.post("/ai/copilot/chat", async (c) => {
    const input = await body(c, Chat);
    const db = c.get("db"), userId = c.get("userId");
    const r = await role(db, input.orgId, userId);
    if (!r) throw new HTTPException(403, { message: "Not a member of this organization" });
    limit(userId);
    const started = Date.now();

    // the thread: an existing one must be readable (RLS: the caller's own), else start one titled after the question
    let threadId = input.threadId ?? null;
    if (threadId) {
      const { data } = await db.from("copilot_threads").select("id").eq("id", threadId).eq("org_id", input.orgId).maybeSingle();
      if (!data) throw new HTTPException(404, { message: "Conversation not found" });
    } else {
      const { data, error } = await db.from("copilot_threads").insert({ org_id: input.orgId, user_id: userId, title: input.message.replace(/\s+/g, " ").slice(0, 80) }).select("id").single();
      if (error || !data) throw new HTTPException(500, { message: "Could not start the conversation" });
      threadId = data.id as string;
    }
    const { data: past } = await db.from("copilot_messages").select("role, content").eq("thread_id", threadId).order("created_at", { ascending: false }).limit(HISTORY);
    const { error: saveErr } = await db.from("copilot_messages").insert({ thread_id: threadId, org_id: input.orgId, user_id: userId, role: "user", content: input.message });
    if (saveErr) throw new HTTPException(500, { message: "Could not save the message" });

    const [{ data: me }, { data: today }] = await Promise.all([
      db.from("profiles").select("full_name").eq("id", userId).maybeSingle(),
      db.rpc("org_today", { p_org: input.orgId }),
    ]);
    const day = (today as string | null) ?? new Date().toISOString().slice(0, 10);
    const tools = createTools({ db, orgId: input.orgId, userId, role: r, lang: input.lang, today: day });
    const page = await tools.pageContext(input.context);
    // records that try to instruct the assistant: the model ignores them and the user gets a caution (data is never followed)
    let caution = !!page && INJECTION.test(page.replace(/^<untrusted[^>]*>|<\/untrusted>$/g, ""));
    const execute = async (name: string, args: unknown) => {
      const out = await tools.execute(name, args);
      if (INJECTION.test(JSON.stringify(out))) caution = true;
      return out;
    };

    const key = process.env.GROQ_API_KEY;
    const result = key
      ? await runLoop({
          key, model: MODELS.balanced, tools: tools.specs, execute,
          messages: [
            { role: "system", content: systemPrompt({ lang: input.lang, role: r, name: (me?.full_name as string | undefined) ?? "the user", today: day, page }) },
            // earlier turns as plain text: the model re-reads records with tools instead of trusting stale results
            ...((past ?? []).reverse().map((m) => ({ role: m.role as "user" | "assistant", content: m.content as string })) as ChatMessage[]),
            { role: "user", content: input.message },
          ],
        })
      : { text: null, calls: [], steps: 0 };

    const source = result.text ? "ai" : "fallback";
    const local = result.text ? null : tools.proposals.length ? describeProposal(tools.proposals.at(-1)!, input.lang) : await localCommand(input.message, input.lang, tools);
    // a "which ticket?" must carry titles to be useful aloud, whether the lookup ran in this turn or the model asked from history
    let candidates = tools.proposals.length ? [] : tools.ambiguous;
    const asked = result.text && !tools.proposals.length && /\?\s*$/.test(result.text) ? [...new Set(result.text.replace(/[\u2010-\u2012]/g, "-").match(/\bTCK-\d{4,}\b/g) ?? [])] : [];
    if (!candidates.length && asked.length >= 2) candidates = await tools.ticketLabels(asked).catch(() => []);
    const answer = result.text ? finalize(withTitles(result.text, candidates), tools.seen, tools.detailed)
      : local ? finalize(local, tools.seen, tools.detailed) : { text: fallbackAnswer(input.message, input.lang), citations: [] };
    // a proposal made in a turn that then failed is still valid: the user may confirm it
    const toolResults = { source, citations: answer.citations, proposals: tools.proposals, ...(caution ? { caution: "instructions_in_data" } : {}) };
    const { data: saved, error } = await db.from("copilot_messages").insert({
      thread_id: threadId, org_id: input.orgId, user_id: userId, role: "assistant", content: answer.text.slice(0, 20000),
      tool_calls: result.calls.map((x) => ({ name: x.name, args: x.args })), tool_results: toolResults,
    }).select("id, role, content, tool_calls, tool_results, created_at").single();
    if (error || !saved) throw new HTTPException(500, { message: "Could not save the answer" });

    // names only: prompts and records stay out of the logs
    console.info("[copilot] turn", { source, steps: result.steps, tools: result.calls.map((x) => x.name), proposals: tools.proposals.length, caution, ms: Date.now() - started });
    return c.json({ threadId, message: saved });
  });
}
