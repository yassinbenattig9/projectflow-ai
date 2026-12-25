import { type MailEnv, bareAddress, canReceive, link, replyAddress, signToken } from "./mail.js";
import { localizeNote, ticketRef } from "./mail-notes.js";

/** A row of mail_outbox as the templates need it. Keys of `data` per template: head of supabase/migrations/20261224000350_mail.sql. */
export interface MailRow {
  id: string; org_id: string; to_email: string; user_id: string | null; template: string; lang: "en" | "fr"; data: Record<string, unknown>; ticket_id: string | null; attempts: number;
}
export interface Rendered { from: string; subject: string; html: string; text: string; replyTo?: string; headers: Record<string, string> }

/** What a message says, in plain text. html() escapes every field and text() prints it as is, so no template handles markup. */
interface Doc {
  subject: string; heading: string; intro?: string[];
  quote?: { author?: string; text: string };
  items?: { title: string; body?: string; href: string }[];
  rating?: { label: string; links: { score: number; href: string }[] };
  button?: { label: string; href: string };
  after?: string[]; footer: { text: string; link?: { label: string; href: string } };
  /** Answers are read: show where to write, and cut the quoted copy there when it comes back. */
  replyMarker?: string;
}

/** "Type your reply above this line": cleanEmail() cuts an answer here, whatever the mail app does to the quote. */
export const REPLY_MARKER = "\u2014\u2014 \u2191 "; // "—— ↑ "

// control and direction-changing characters: they break headers and let a name pretend to be something else
export const oneLine = (v: unknown, max = 200) => {
  const s = String(v ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
/** A name somebody chose, in a mail to a person who may not know them: mail apps must not turn "evil.com" in it into a link. */
const chosenName = (v: unknown) => oneLine(v, 80).replace(/([.:/@])/g, "$1\u2060");
const block = (v: unknown, max = 5000) => {
  const s = String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const ROLE_FR: Record<string, string> = { requester: "demandeur", agent: "technicien", manager: "responsable", admin: "administrateur" };
const PRIORITY: Record<string, [string, string]> = { low: ["low", "basse"], normal: ["normal", "normale"], high: ["high", "haute"], critical: ["critical", "critique"] };

function compose(row: MailRow, org: string, env: MailEnv): Doc {
  const fr = row.lang === "fr", d = row.data;
  const say = (en: string, french: string) => (fr ? french : en);
  const at = (path: unknown) => link(env.webOrigin, path);
  const date = (v: unknown) => { const x = new Date(String(v)); return Number.isNaN(+x) ? "" : new Intl.DateTimeFormat(fr ? "fr-FR" : "en-GB", { dateStyle: "long", timeZone: "UTC" }).format(x); };
  const ref = d.number == null ? "" : ticketRef(Number(d.number));
  const title = oneLine(d.title), topic = ref ? `[${ref}] ${title}` : title;
  const openTicket = d.path ? { label: say("Open the ticket", "Ouvrir le ticket"), href: at(d.path) } : undefined;
  const answers = !!row.ticket_id && canReceive(env);
  const byReply = answers ? [say("To add something, just answer this email.", "Pour ajouter quelque chose, répondez simplement à ce courriel.")] : [];
  const marker = answers ? `${REPLY_MARKER}${say("Write your reply above this line", "Écrivez votre réponse au-dessus de cette ligne")}` : undefined;
  const why = row.user_id
    ? { text: say(`You get this because you are a member of ${org}.`, `Vous recevez ce message parce que vous êtes membre de ${org}.`), link: { label: say("Choose which emails you get", "Choisir les courriels que vous recevez"), href: at("/app/settings/profile#notifications") } }
    : { text: say(`You get this because you contacted ${org}.`, `Vous recevez ce message parce que vous avez contacté ${org}.`) };

  switch (row.template) {
    case "invitation": {
      const name = chosenName(d.org || org), who = d.inviter ? chosenName(d.inviter) : "";
      const role = fr ? ROLE_FR[String(d.role)] ?? "membre" : ROLE_FR[String(d.role)] ? String(d.role) : "member";
      return {
        subject: say(`Invitation to join ${name} on ProjectFlow`, `Invitation à rejoindre ${name} sur ProjectFlow`),
        heading: say(`Join ${name}`, `Rejoignez ${name}`),
        intro: [who ? say(`${who} invited you to ${name} on ProjectFlow. Your role: ${role}.`, `${who} vous invite dans ${name} sur ProjectFlow. Votre rôle : ${role}.`)
          : say(`You are invited to ${name} on ProjectFlow. Your role: ${role}.`, `Vous êtes invité dans ${name} sur ProjectFlow. Votre rôle : ${role}.`)],
        button: { label: say("Accept the invitation", "Accepter l'invitation"), href: at(d.path) },
        after: [say(`This link is personal and works until ${date(d.expires_at)}.`, `Ce lien est personnel et valable jusqu'au ${date(d.expires_at)}.`)],
        footer: { text: say("If you did not expect this invitation, ignore this email: nothing happens without you.", "Si vous n'attendiez pas cette invitation, ignorez ce courriel : rien ne se passe sans vous.") },
      };
    }
    case "ticket_received":
      return {
        // no title: the address is not proven yet, and what a stranger typed must not reach it (contact_mail)
        subject: title ? topic : say(`[${ref}] We received your request`, `[${ref}] Nous avons bien reçu votre demande`), replyMarker: marker,
        heading: say("We received your request", "Nous avons bien reçu votre demande"),
        intro: [title ? say(`Your reference is ${ref}: ${title}`, `Votre référence est ${ref} : ${title}`) : say(`Your reference is ${ref}.`, `Votre référence est ${ref}.`), say(`${org} will reply to this address.`, `${org} vous répondra à cette adresse.`)],
        button: openTicket, after: byReply, footer: why,
      };
    case "ticket_reply":
      return {
        subject: `Re: ${topic}`, replyMarker: marker,
        heading: d.author ? say(`${oneLine(d.author, 80)} replied`, `${oneLine(d.author, 80)} a répondu`) : say("You have a reply", "Vous avez une réponse"),
        intro: [`${ref ? `${ref} · ` : ""}${title}`], quote: { text: block(d.body, 20_000) },
        button: openTicket, after: answers ? [say("Answer this email to reply.", "Répondez à ce courriel pour poursuivre.")] : [], footer: why,
      };
    case "ticket_resolved": {
      const token = row.ticket_id ? signToken("rate", `${row.ticket_id}|${row.to_email}`) : null;
      return {
        subject: `Re: ${topic}`, replyMarker: marker,
        heading: say("Your request is resolved", "Votre demande est résolue"),
        intro: [`${ref ? `${ref} · ` : ""}${title}`],
        rating: token ? { label: say("How did it go?", "Comment cela s'est-il passé ?"), links: [1, 2, 3, 4, 5].map((score) => ({ score, href: at(`/rate/${token}?score=${score}`) })) } : undefined,
        button: openTicket,
        after: answers ? [say("Not fixed? Answer this email and we will look at it again.", "Le problème persiste ? Répondez à ce courriel et nous reprendrons votre demande.")] : [], footer: why,
      };
    }
    case "ticket_assigned": {
      const p = PRIORITY[String(d.priority)];
      return {
        subject: say(`Assigned to you: ${ref} ${title}`, `Assigné à vous : ${ref} ${title}`),
        heading: say("A ticket is assigned to you", "Un ticket vous est assigné"),
        intro: [`${ref} · ${title}`, ...(p ? [say(`Priority: ${p[0]}`, `Priorité : ${p[1]}`)] : [])], button: openTicket, footer: why,
      };
    }
    case "mention": {
      const line = localizeNote(title, row.lang);
      return {
        subject: line, heading: d.author ? say(`${oneLine(d.author, 80)} mentioned you`, `${oneLine(d.author, 80)} vous a mentionné`) : say("You were mentioned", "On vous a mentionné"),
        intro: [line], quote: d.body ? { text: block(d.body) } : undefined,
        button: { label: say("Open the conversation", "Ouvrir la conversation"), href: at(d.path) }, footer: why,
      };
    }
    case "approval_requested":
      return {
        subject: say(`Your approval is needed: ${ref} ${title}`, `Votre approbation est attendue : ${ref} ${title}`).replace(/ {2,}/g, " "),
        heading: say("Your approval is needed", "Votre approbation est attendue"),
        intro: [`${ref ? `${ref} · ` : ""}${title}`, say("The work waits for your decision.", "Le travail attend votre décision.")],
        button: { label: say("Review and decide", "Examiner et décider"), href: at(d.path) }, footer: why,
      };
    case "sla_at_risk":
      return {
        subject: say(`Needs attention: ${ref} ${title}`, `À traiter en priorité : ${ref} ${title}`),
        heading: say("This ticket needs attention", "Ce ticket demande votre attention"),
        intro: [`${ref} · ${title}`, ...(d.reason ? [localizeNote(oneLine(d.reason), row.lang)] : [say("It may miss its deadline.", "Il risque de dépasser son échéance.")])], button: openTicket, footer: why,
      };
    case "digest": {
      const items = (Array.isArray(d.items) ? d.items : []).slice(0, 30) as Record<string, unknown>[];
      const n = Math.max(Number(d.count) || 0, items.length), more = n - items.length;
      const updates = say(`${n} update${n === 1 ? "" : "s"} in ${org}`, `${n} nouveauté${n > 1 ? "s" : ""} dans ${org}`);
      return {
        subject: d.daily ? say(`Your day in ProjectFlow: ${updates}`, `Votre résumé ProjectFlow : ${updates}`) : updates,
        heading: d.daily ? say("Your daily summary", "Votre résumé du jour") : updates,
        items: items.map((i) => ({ title: localizeNote(oneLine(i.title), row.lang), body: i.body ? localizeNote(oneLine(i.body, 160), row.lang) : undefined, href: at(i.path) })),
        after: more > 0 ? [say(`And ${more} more in the app.`, `Et ${more} de plus dans l'application.`)] : [],
        button: { label: say("Open ProjectFlow", "Ouvrir ProjectFlow"), href: at("/app") }, footer: why,
      };
    }
    case "trial_ending":
      return {
        subject: say(`Your ProjectFlow trial ends on ${date(d.ends_at)}`, `Votre essai ProjectFlow se termine le ${date(d.ends_at)}`),
        heading: say(`The trial of ${org} ends on ${date(d.ends_at)}`, `L'essai de ${org} se termine le ${date(d.ends_at)}`),
        intro: [say("Choose a plan before that date to keep working without interruption.", "Choisissez une offre avant cette date pour continuer sans interruption.")],
        button: { label: say("See the plans", "Voir les offres"), href: at(d.path) }, footer: why,
      };
    case "security_alert": {
      const when = new Date(String(d.at)), stamp = Number.isNaN(+when) ? "" : new Intl.DateTimeFormat(fr ? "fr-FR" : "en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" }).format(when) + " UTC";
      const from = [oneLine(d.device, 60), oneLine(d.ip, 45)].filter((x) => x && x !== "?").join(" · ");
      const secure = say("If it was not you, reset your password now, then sign out the other devices in Settings › Security.", "Si ce n'était pas vous, réinitialisez votre mot de passe maintenant, puis déconnectez les autres appareils dans Paramètres › Sécurité.");
      const kinds: Record<string, { subject: string; intro: string[]; button?: Doc["button"] }> = {
        new_device: { subject: say("New sign-in to your ProjectFlow account", "Nouvelle connexion à votre compte ProjectFlow"),
          intro: [say(`Your account was opened from a device or a network we had not seen: ${from || "unknown"}, ${stamp}.`, `Votre compte a été ouvert depuis un appareil ou un réseau inconnu : ${from || "inconnu"}, ${stamp}.`), say("If it was you, there is nothing to do.", "Si c'était vous, vous n'avez rien à faire."), secure],
          button: { label: say("Review my devices", "Vérifier mes appareils"), href: at(d.path) } },
        password_changed: { subject: say("Your ProjectFlow password was changed", "Votre mot de passe ProjectFlow a été modifié"), intro: [stamp, secure], button: { label: say("Reset my password", "Réinitialiser mon mot de passe"), href: at(d.path) } },
        email_changed: { subject: say("Your ProjectFlow email address was changed", "Votre adresse ProjectFlow a été modifiée"),
          intro: [say(`This address no longer opens your account (${stamp}).`, `Cette adresse n'ouvre plus votre compte (${stamp}).`), say("If it was not you, contact an admin of your workspace right away.", "Si ce n'était pas vous, contactez tout de suite un administrateur de votre espace de travail.")] },
        mfa_off: { subject: say("Two-step verification is off", "La vérification en deux étapes est désactivée"),
          intro: [say(`Your authenticator app was removed from your ProjectFlow account (${stamp}). Your password alone now opens it.`, `Votre application d'authentification a été retirée de votre compte ProjectFlow (${stamp}). Votre mot de passe suffit désormais pour l'ouvrir.`), secure],
          button: { label: say("Set it up again", "La réactiver"), href: at(d.path) } },
        mfa_required: { subject: say(`${org} requires two-step verification`, `${org} exige la vérification en deux étapes`),
          intro: [say(`Set it up before ${date(d.at)}: after that, you need it to open the workspace. It takes two minutes and an authenticator app on your phone.`, `Activez-la avant le ${date(d.at)} : ensuite, elle sera nécessaire pour ouvrir l'espace de travail. Il faut deux minutes et une application d'authentification sur votre téléphone.`)],
          button: { label: say("Set it up", "L'activer"), href: at(d.path) } },
      };
      const k = kinds[String(d.kind)] ?? kinds.new_device!;
      return { ...k, heading: k.subject, footer: { text: say("Security messages are always sent: they protect your account.", "Les messages de sécurité sont toujours envoyés : ils protègent votre compte.") } };
    }
    default: { // "notification": a type this person asked to get by email
      const line = localizeNote(title, row.lang);
      return { subject: line, heading: line, intro: d.body ? [localizeNote(oneLine(d.body, 500), row.lang)] : [], button: { label: say("Open ProjectFlow", "Ouvrir ProjectFlow"), href: at(d.path) }, footer: why };
    }
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const FONT = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const P = `margin:0 0 12px;font-size:15px;line-height:1.55;color:#3c4657`;

function toHtml(d: Doc, org: string, lang: string): string {
  const para = (s: string, style = P) => `<p style="${style}">${esc(s).replace(/\n/g, "<br>")}</p>`;
  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(d.subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f5f7;${FONT}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;text-align:left">
${d.replyMarker ? `<tr><td style="padding:0 4px 12px;font-size:12px;color:#667085">${esc(d.replyMarker)}</td></tr>` : ""}
<tr><td style="padding:0 4px 12px;font-size:14px;font-weight:600;color:#0e1a2b">${esc(org)}</td></tr>
<tr><td style="background:#ffffff;border:1px solid #e3e6eb;border-radius:14px;padding:28px 26px">
<h1 style="margin:0 0 14px;font-size:21px;line-height:1.3;font-weight:600;color:#0e1a2b">${esc(d.heading)}</h1>
${(d.intro ?? []).filter(Boolean).map((s) => para(s)).join("\n")}
${d.quote ? `<div style="margin:16px 0;padding:14px 16px;background:#f6f7f9;border-radius:10px;font-size:15px;line-height:1.55;color:#0e1a2b;word-break:break-word">${esc(d.quote.text).replace(/\n/g, "<br>")}</div>` : ""}
${d.items?.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 8px">${d.items.map((i) => `<tr><td style="padding:11px 0;border-top:1px solid #eceef2;font-size:15px;line-height:1.45"><a href="${esc(i.href)}" style="color:#0e1a2b;font-weight:600;text-decoration:none">${esc(i.title)}</a>${i.body ? `<br><span style="color:#5b6576;font-size:14px">${esc(i.body)}</span>` : ""}</td></tr>`).join("")}</table>` : ""}
${d.rating ? `${para(d.rating.label, `${P};margin-top:18px;font-weight:600;color:#0e1a2b`)}<table role="presentation" cellpadding="0" cellspacing="0"><tr>${d.rating.links.map((l) => `<td style="padding:0 8px 8px 0"><a href="${esc(l.href)}" style="display:inline-block;width:42px;line-height:42px;text-align:center;border:1px solid #cfd5de;border-radius:10px;color:#0e1a2b;font-size:16px;font-weight:600;text-decoration:none" aria-label="${l.score}/5">${l.score}</a></td>`).join("")}</tr></table>` : ""}
${d.button ? `<p style="margin:20px 0 6px"><a href="${esc(d.button.href)}" style="display:inline-block;background:#0e1a2b;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 20px;border-radius:10px">${esc(d.button.label)}</a></p>` : ""}
${(d.after ?? []).map((s) => para(s, "margin:14px 0 0;font-size:14px;line-height:1.5;color:#5b6576")).join("\n")}
</td></tr>
<tr><td style="padding:16px 4px;font-size:12.5px;line-height:1.5;color:#667085">${esc(d.footer.text)}${d.footer.link ? ` <a href="${esc(d.footer.link.href)}" style="color:#667085;text-decoration:underline">${esc(d.footer.link.label)}</a>` : ""}</td></tr>
</table></td></tr></table></body></html>`;
}

function toText(d: Doc, org: string): string {
  return [
    d.replyMarker, org, d.heading, ...(d.intro ?? []), d.quote?.text,
    ...(d.items ?? []).map((i) => `- ${i.title}${i.body ? `\n  ${i.body}` : ""}\n  ${i.href}`),
    d.rating && `${d.rating.label}\n${d.rating.links.map((l) => `${l.score}/5: ${l.href}`).join("\n")}`,
    d.button && `${d.button.label}: ${d.button.href}`, ...(d.after ?? []),
    `--\n${d.footer.text}${d.footer.link ? `\n${d.footer.link.label}: ${d.footer.link.href}` : ""}`,
  ].filter(Boolean).join("\n\n");
}

const NOTIFICATION = new Set(["ticket_assigned", "mention", "approval_requested", "sla_at_risk", "digest", "notification", "trial_ending"]);

/** The whole message for one outbox row. Same input, same output: a retry under the same idempotency key must not differ. */
export function render(row: MailRow, orgName: string, env: MailEnv): Rendered {
  const org = oneLine(orgName, 80) || "ProjectFlow";
  const doc = compose(row, org, env);
  const headers: Record<string, string> = {};
  // sent by a machine: out-of-office replies and other robots must not answer (RFC 3834). A person's reply is a person's message.
  if (row.template !== "ticket_reply") { headers["Auto-Submitted"] = "auto-generated"; headers["X-Auto-Response-Suppress"] = "All"; }
  if (row.user_id) {
    const token = signToken("unsubscribe", JSON.stringify([row.org_id, row.user_id, oneLine(row.data.type, 40) || null]));
    // only the API can answer the POST a mail app's own "Unsubscribe" button sends; without its address, the link opens the page
    headers["List-Unsubscribe"] = env.apiOrigin ? `<${env.apiOrigin}/mail/unsubscribe?token=${token}>` : `<${env.webOrigin}/unsubscribe/${token}>`;
    if (env.apiOrigin) headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
    doc.footer.link = { ...doc.footer.link!, href: `${env.webOrigin}/unsubscribe/${token}` };
    doc.footer.link.label = row.lang === "fr" ? "Se désabonner ou choisir ses courriels" : "Unsubscribe or choose your emails";
  }
  const refs = (Array.isArray(row.data.refs) ? row.data.refs : []).map(String).filter((r) => /^<[^<>\s]{1,300}>$/.test(r)).slice(-10);
  if (refs.length) { headers["In-Reply-To"] = refs[refs.length - 1]!; headers.References = refs.join(" "); }
  const answered = !NOTIFICATION.has(row.template) && row.ticket_id && canReceive(env);
  return {
    // the workspace's name, always followed by ours: nobody can sign as somebody else through us
    from: `"${org.replace(/["\\<>]/g, "")} (ProjectFlow)" <${bareAddress(env.from ?? "")}>`,
    subject: oneLine(doc.subject, 200), html: toHtml(doc, org, row.lang), text: toText(doc, org),
    replyTo: answered ? replyAddress(row.ticket_id!, row.to_email, env.inboundDomain!) : undefined, headers,
  };
}
