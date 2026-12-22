/**
 * "Add … to my ticket / my tasks" without a model: a small deterministic parser for the common spoken shapes
 * (English and French), and the criticality judgement every task proposal goes through, AI or not.
 */
export const PRIORITIES = ["low", "normal", "high", "critical"] as const;
export type Priority = (typeof PRIORITIES)[number];
const RANK: Record<Priority, number> = { low: 0, normal: 1, high: 2, critical: 3 };

/** Whole words only, accents included (\b treats é as a boundary). */
const words = (alt: string) => new RegExp(`(?<![\\p{L}\\d])(?:${alt})(?![\\p{L}\\d])`, "iu");
const CRITICAL = words(String.raw`critical|critique|outage|panne|(is|are|went|est|sont)\s+down|down for|production|prod|security|sécurité|breach|all users|whole team|toute l'équipe|tout le monde est bloqué|personne ne peut`);
const HIGH = words(String.raw`urgent|urgente|urgently|asap|right away|immediately|blocked|blocking|bloqu[ée]e?s?|bloquant|today|aujourd'hui|tout de suite|au plus vite|vite|important|high priority|priorité haute`);
const LOW = words(String.raw`no rush|not urgent|when you can|whenever|someday|later|nice to have|low priority|pas urgent|quand tu peux|quand vous pouvez|plus tard|un jour|priorité basse`);

const addDays = (day: string, n: number) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const DUE_IN: Record<Priority, number> = { critical: 0, high: 1, normal: 3, low: 7 };
const LABEL = { en: { low: "Low", normal: "Normal", high: "High", critical: "Critical" }, fr: { low: "Basse", normal: "Normale", high: "Haute", critical: "Critique" } };

/** Priority from the words alone: explicit urgency wins, then "no rush", else normal. */
export function keywordPriority(text: string): Priority {
  const s = text.replace(/[’]/g, "'");
  if (CRITICAL.test(s)) return "critical";
  if (LOW.test(s)) return "low"; // before HIGH: "not urgent" contains "urgent"
  if (HIGH.test(s)) return "high";
  return "normal";
}

/** Priority and its reason from the words alone (the deterministic path, and the AI path when the model gave none). */
export function fromWords(text: string, lang: "en" | "fr"): { priority: Priority; why: string } {
  const p = keywordPriority(text), fr = lang === "fr";
  const why = p === "low" ? (fr ? "vous avez dit que ce n'est pas pressé." : "you said there's no rush.")
    : p === "normal" ? (fr ? "rien n'indique d'urgence." : "nothing in the request says it's urgent.")
    : (fr ? "vous avez signalé l'urgence." : "you flagged it as urgent.");
  return { priority: p, why };
}

export interface TicketFacts { ref: string; priority: Priority; resolution_due: string | null }
/**
 * Criticality of a task: the model's judgement (or the words'), raised to what the linked ticket demands
 * (its own priority, and its resolution deadline: passed = critical, today or tomorrow = high). The due date
 * follows the criticality and never lands after the ticket's deadline. `why` is one line, e.g. "High: TCK-0042 is due by tomorrow."
 */
export function judge(o: { text: string; priority?: Priority | null; why?: string | null; ticket?: TicketFacts | null; today: string; lang: "en" | "fr"; due_date?: string | null }) {
  const fr = o.lang === "fr";
  let { priority, why } = o.priority ? { priority: o.priority, why: o.why?.trim() || (fr ? "jugé d'après votre demande." : "judged from your request.") } : fromWords(o.text, o.lang);
  const t = o.ticket;
  if (t) {
    const due = t.resolution_due?.slice(0, 10) ?? null;
    const raise: [Priority, string][] = [[t.priority, fr ? `${t.ref} est en priorité ${LABEL.fr[t.priority].toLowerCase()}.` : `${t.ref} is ${t.priority} priority.`]];
    if (due && due < o.today) raise.push(["critical", fr ? `le délai de résolution de ${t.ref} est dépassé.` : `${t.ref} is past its resolution deadline.`]);
    else if (due && due <= addDays(o.today, 1)) raise.push(["high", fr ? `${t.ref} doit être résolu d'ici demain.` : `${t.ref} is due by tomorrow.`]);
    for (const [p, reason] of raise) if (RANK[p] > RANK[priority]) { priority = p; why = reason; }
  }
  let due_date = o.due_date && o.due_date >= o.today ? o.due_date : addDays(o.today, DUE_IN[priority]);
  const ticketDue = t?.resolution_due?.slice(0, 10);
  if (ticketDue && due_date > ticketDue) due_date = ticketDue < o.today ? o.today : ticketDue;
  why = why.replace(/^(low|normal|high|critical|basse|normale|haute|critique)\s*:\s*/i, "");
  return { priority, due_date, why: `${LABEL[o.lang][priority]}: ${/^\p{Lu}\p{Ll}/u.test(why) ? why.charAt(0).toLowerCase() + why.slice(1) : why}` };
}

export type Command =
  | { kind: "task"; title: string; ticket: string | null; text: string }
  | { kind: "comment"; body: string; ticket: string; internal: boolean };

const REF = /\b(?:tck|ticket|t\.?c\.?k\.?)[\s#-]*(\d{1,6})\b/i;
/** "TCK-243" / "ticket 243" / "my ticket about the VPN" / "my ticket" → what to look the ticket up by ("" = the user's own). */
function ticketOf(phrase: string): string {
  const n = phrase.match(REF)?.[1];
  if (n) return n;
  return phrase.replace(/^.*?\b(?:ticket|demande|request)s?\b/i, "").replace(/^\s*(?:about|on|for|regarding|called|sur|concernant|à propos de|à propos du|du|de la|des|de|pour|le|la)\b\s*/i, "")
    .replace(/^(?:the|le|la|les|l')\s*/i, "").trim();
}
const clean = (s: string) => s.replace(/^[\s:,-]+|[\s.!?,]+$/g, "").replace(/\s+/g, " ").trim();
/** Urgency words are the priority, not the title: "order toner, it's urgent" → "order toner". */
const untail = (s: string) => clean(s.replace(/[,;.]?\s*(?:it'?s|it is|c'est|this is|that'?s)?\s*(?:very\s+|super\s+|très\s+)?(?:urgent|urgente|asap|critical|critique|important|not urgent|pas urgent|no rush)\s*[.!]*$/i, ""));

/**
 * Recognises "add X to my tasks", "add X to my ticket about Y", "add a task to TCK-243: X", "remind me to X",
 * "add a note to my ticket about Y: X" (internal when the user says internal/private), and the French forms.
 * Returns null for anything else: the caller answers with search links instead.
 */
export function parseCommand(input: string): Command | null {
  const s = input.replace(/[’]/g, "'").replace(/\s+/g, " ").trim();
  // a note or comment on a ticket
  let m = s.match(/^(?:please\s+)?(?:add|post|put|leave|write|ajoute[rz]?|mets|mettre|laisse[rz]?|écri[st]|écrire)\s+(?:an?|une?)\s+(internal|private|interne|privée?)?\s*(?:note|comment|commentaire|remarque)\s*(internal|private|interne|privée?)?\s+(?:to|on|in|à|au|sur|dans)\s+(.+?)\s*(?::|saying|that says|qui dit|disant)\s*(.+)$/i);
  if (m) return { kind: "comment", internal: !!(m[1] || m[2]), ticket: ticketOf(m[3]!), body: clean(m[4]!) };
  // "add a task to TCK-243: call the supplier" / "ajoute une tâche au ticket 243 : appeler le fournisseur"
  m = s.match(/^(?:please\s+)?(?:add|create|make|ajoute[rz]?|crée[rz]?|créer)\s+(?:an?|une?)\s+(?:task|todo|to-do|tâche)\s+(?:to|on|for|in|à|au|sur|pour|dans)\s+(.+?)\s*(?::|saying|to|pour|qui dit)\s+(.+)$/i);
  if (m && /ticket|tck|demande|request/i.test(m[1]!)) return { kind: "task", ticket: ticketOf(m[1]!), title: untail(m[2]!), text: s };
  // "add X to my ticket about Y" / "ajoute X à mon ticket sur Y"
  m = s.match(/^(?:please\s+)?(?:add|put|ajoute[rz]?|mets|mettre)\s+(.+?)\s+(?:to|on|in|à|au|sur|dans)\s+((?:my|the|mon|ma|le)\s+(?:ticket|demande|request)\b.*|(?:tck|ticket)[\s#-]*\d+.*)$/i);
  if (m) return { kind: "task", ticket: ticketOf(m[2]!), title: untail(m[1]!), text: s };
  // "add X to my tasks / list / to-dos" / "ajoute X à mes tâches"
  m = s.match(/^(?:please\s+)?(?:add|put|ajoute[rz]?|mets|mettre)\s+(.+?)\s+(?:to|on|in|à|dans|sur)\s+(?:my|mes|ma)\s+(?:tasks?|to-?dos?|list|task list|tâches|liste)\b(.*)$/i);
  if (m) return { kind: "task", ticket: null, title: untail(`${m[1]}${m[2] ? ` ${m[2]}` : ""}`), text: s };
  // "remind me to X" / "rappelle-moi de X" / "add a task: X"
  m = s.match(/^(?:please\s+)?(?:remind me to|don't let me forget to|rappelle[- ]moi d[e']|n'oublie pas de me rappeler d[e']|(?:add|create|ajoute[rz]?|crée[rz]?)\s+(?:an?|une?)\s+(?:task|todo|to-do|tâche)\s*(?::|to|pour|de)?)\s*(.+)$/i);
  if (m) return { kind: "task", ticket: null, title: untail(m[1]!), text: s };
  return null;
}
