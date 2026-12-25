import { type ReceivedMail, bareAddress, mailEnv } from "./mail.js";
import { type Email, cleanEmail, headerMap, isAutoReply, parseAddress } from "./email.js";
import { htmlToText } from "./mail-html.js";
import { oneLine } from "./mail-templates.js";

/** A received email in the shape the intake pipeline uses. `body` is ready to store: cleaned, capped, without control characters. */
export function fromReceived(r: ReceivedMail): (Email & { body: string; refs: string[]; bulk: boolean }) | null {
  const from = r.from.slice(0, 1000), address = (/<([^<>\s]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase(); // the last <…>: a name may contain others
  if (!/^[^@\s<>",;]+@[^@\s<>",;]+$/.test(address) || address.length > 254) return null;
  const sender = { email: address, name: parseAddress(from)?.name ?? null };
  const env = mailEnv();
  const h = headerMap({ headers: r.headers ?? {} }, false);
  const subject = oneLine(r.subject, 300);
  const raw = (r.text?.trim() ? r.text.slice(0, 200_000) : htmlToText(r.html ?? "")).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  const files = (r.attachments ?? []).map((a) => oneLine(a.filename, 80)).filter(Boolean);
  const text = cleanEmail(raw);
  // our own mail coming back: a bounce to the sender address, or two workspaces mailing each other
  const own = sender.email.endsWith(`@${env.inboundDomain}`) || (!!env.from && sender.email === bareAddress(env.from));
  const rfc = String(r.message_id ?? h["message-id"] ?? "").trim();
  const dmarc = r.authentication?.dmarc;
  return {
    id: /^<[^<>\s]{1,480}>$/.test(rfc) ? rfc : "", from: sender.email, fromName: oneLine(sender.name, 120) || null, to: "", subject, text,
    // attachments are not imported: say so, or staff would look for "the attached file" in vain
    body: [text, files.length ? `[${files.length === 1 ? "1 attachment not imported" : `${files.length} attachments not imported`}: ${files.slice(0, 10).join(", ")}]` : ""].filter(Boolean).join("\n\n"),
    receivedAt: Number.isNaN(Date.parse(r.created_at)) ? new Date().toISOString() : new Date(r.created_at).toISOString(), threadId: null,
    // DMARC only: it is the one check that says the visible From address is genuine (SPF or DKIM alone can pass for another domain)
    auth: dmarc === "pass" ? "pass" : dmarc === "fail" ? "fail" : "unknown",
    autoReply: own || isAutoReply(h, subject, sender.email) || h["return-path"]?.trim() === "<>" || !!h["list-id"],
    bulk: !!h["list-unsubscribe"], // a newsletter or a campaign, most likely: a person decides
    rfcMessageId: /^<[^<>\s]{1,480}>$/.test(rfc) ? rfc : null,
    refs: [...`${h["in-reply-to"] ?? ""} ${h.references ?? ""}`.slice(0, 8000).matchAll(/<[^<>\s]{1,300}>/g)].map((m) => m[0]).slice(0, 50),
  };
}
