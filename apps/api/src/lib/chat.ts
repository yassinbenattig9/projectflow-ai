/** Webhook events as Slack and Microsoft Teams messages, in the workspace's language. */

type Row = Record<string, unknown>;
export interface Payload { id: string; type: string; data: Row }
type Lang = "en" | "fr";
interface Message { title: string; link: string; linkLabel: string; subject: string; facts: string[]; quote?: string }

const FR: Record<string, string> = {
  "New ticket": "Nouveau ticket", "Ticket updated": "Ticket mis à jour", "Ticket resolved": "Ticket résolu", "New reply": "Nouvelle réponse", "Internal note": "Note interne",
  "New task": "Nouvelle tâche", "Task updated": "Tâche mise à jour", "Task completed": "Tâche terminée", "Project status": "Statut du projet",
  "Approval needed": "Approbation demandée", "Approval granted": "Approbation accordée", "Approval rejected": "Approbation refusée",
  "Test message": "Message de test", "This channel is connected to {x}.": "Ce canal est relié à {x}.", "Open in ProjectFlow": "Ouvrir dans ProjectFlow",
  Status: "Statut", Priority: "Priorité", Assignee: "Assigné à", Assignees: "Assignés", From: "De", Approver: "Approbateur", By: "Par", "Due date": "Échéance", nobody: "personne", none: "aucune",
  new: "nouveau", queued: "en file", assigned: "assigné", in_progress: "en cours", pending_user: "en attente du demandeur", resolved: "résolu", closed: "clôturé", cancelled: "annulé",
  todo: "à faire", blocked: "bloqué", done: "terminé", low: "basse", normal: "normale", high: "haute", critical: "critique",
  draft: "brouillon", in_review: "en revue", changes_requested: "modifications demandées", approved: "approuvé", rejected: "rejeté", on_hold: "en pause",
};
const EN: Record<string, string> = { in_progress: "in progress", pending_user: "waiting for the requester", in_review: "in review", changes_requested: "changes requested", on_hold: "on hold", todo: "to do" };

const cut = (s: unknown, n: number) => { const x = String(s ?? "").replace(/\s+/g, " ").trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };

export function describe(p: Payload, lang: Lang, names: Record<string, string>, web: string): Message {
  const t = (s: string) => (lang === "fr" ? FR[s] : EN[s]) ?? s;
  const colon = lang === "fr" ? " : " : ": ";
  const fact = (label: string, value: string) => `${t(label)}${colon}${value}`;
  const who = (id: unknown) => (id ? names[String(id)] ?? "?" : t("nobody"));
  const d = p.data as { ticket?: Row; task?: Row; project?: Row; comment?: Row; approval?: Row; previous?: Row; workspace?: string };
  const base = { linkLabel: t("Open in ProjectFlow") };
  if (p.type === "test") return { ...base, title: t("Test message"), link: `${web}/app/settings/webhooks`, subject: "ProjectFlow AI", facts: [t("This channel is connected to {x}.").replace("{x}", () => cut(d.workspace, 80))] };

  // what moved, in words: "Status: assigned → in progress"
  const row = d.ticket ?? d.task ?? d.project ?? {};
  const was = d.previous ?? {};
  const moved: string[] = [];
  if ("status" in was) moved.push(fact("Status", `${t(String(was.status))} → ${t(String(row.status))}`));
  if ("priority" in was) moved.push(fact("Priority", `${t(String(was.priority))} → ${t(String(row.priority))}`));
  if ("assignee_id" in was) moved.push(fact("Assignee", `${who(was.assignee_id)} → ${who(row.assignee_id)}`));
  if ("assignee_ids" in was) moved.push(fact("Assignees", String((row.assignee_ids as unknown[]).length)));
  if ("due_date" in was) moved.push(fact("Due date", String(row.due_date ?? t("none"))));

  if (d.project) return { ...base, title: t("Project status"), link: `${web}/app/projects/${row.id}`, subject: cut(row.title, 200), facts: moved };
  if (d.task) {
    const title = { "task.created": "New task", "task.updated": "Task updated", "task.completed": "Task completed" }[p.type] ?? p.type;
    return { ...base, title: t(title), link: `${web}/app/work/list?task=${row.id}`, subject: cut(row.title, 200),
      facts: p.type === "task.created" ? [fact("Priority", t(String(row.priority))), ...(row.due_date ? [fact("Due date", String(row.due_date))] : [])] : moved };
  }
  const ticket = { ...base, link: `${web}/app/tickets/${row.id}`, subject: `${row.reference} · ${cut(row.title, 200)}` };
  if (d.comment) return { ...ticket, title: t(d.comment.internal ? "Internal note" : "New reply"), facts: [fact("By", who(d.comment.author_id ?? d.comment.contact_id))], quote: cut(d.comment.body, 500) };
  if (d.approval) {
    const title = p.type === "approval.requested" ? "Approval needed" : d.approval.decision === "approved" ? "Approval granted" : "Approval rejected";
    return { ...ticket, title: t(title), facts: [fact("Approver", who(d.approval.approver_id))], quote: d.approval.comment ? cut(d.approval.comment, 500) : undefined };
  }
  if (p.type === "ticket.updated") return { ...ticket, title: t("Ticket updated"), facts: moved };
  const facts = [fact("Priority", t(String(row.priority))), fact("From", who(row.requester_id ?? row.contact_id)), fact("Assignee", who(row.assignee_id))];
  return { ...ticket, title: t(p.type === "ticket.resolved" ? "Ticket resolved" : "New ticket"), facts };
}

// Slack: these three characters are all it takes to stop user text from becoming a mention, a channel ping or a disguised link.
const slackText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function slackBody(m: Message) {
  const facts = m.facts.map(slackText).join("  ·  ");
  return {
    text: slackText(`${m.title} · ${m.subject}`), // notifications and screen readers
    unfurl_links: false,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `*${slackText(m.title)}*\n<${m.link}|${slackText(m.subject).replace(/\|/g, "¦")}>` } },
      ...(m.quote ? [{ type: "section", text: { type: "plain_text", text: m.quote, emoji: false } }] : []),
      ...(facts ? [{ type: "context", elements: [{ type: "mrkdwn", text: facts }] }] : []),
    ],
  };
}

// Teams: an Adaptive Card. User text goes in TextRuns, which render no Markdown, so it can't hide a link.
export function teamsBody(m: Message) {
  const run = (text: string, more: Row = {}) => ({ type: "RichTextBlock", inlines: [{ type: "TextRun", text, ...more }] });
  return {
    type: "message",
    attachments: [{
      contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null,
      content: {
        $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4",
        body: [run(m.title, { weight: "Bolder" }), run(m.subject, { size: "Medium" }), ...(m.quote ? [run(m.quote)] : []), ...(m.facts.length ? [run(m.facts.join("  ·  "), { isSubtle: true })] : [])],
        actions: [{ type: "Action.OpenUrl", title: m.linkLabel, url: m.link }],
      },
    }],
  };
}

/** Incoming webhook addresses these two products hand out; anything else is refused when the webhook is saved. */
export function chatHostOk(kind: "slack" | "teams", u: URL): boolean {
  if (u.port && u.port !== "443") return false;
  if (kind === "slack") return (u.hostname === "hooks.slack.com" || u.hostname === "hooks.slack-gov.com") && u.pathname.startsWith("/services/");
  return [".webhook.office.com", ".logic.azure.com", ".environment.api.powerplatform.com"].some((h) => u.hostname.endsWith(h));
}
