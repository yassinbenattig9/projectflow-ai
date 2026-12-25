import { admin } from "../lib/ctx.js";
import { classify, classifyFallback, type Verdict } from "../lib/email.js";
import { MailError, canReceive, canSend, mailEnv, receivedMail, sendMail, type OutMail, type ReceivedMail } from "../lib/mail.js";
import { fromReceived } from "../lib/mail-inbound.js";
import { render, type MailRow } from "../lib/mail-templates.js";
import { dbStore } from "./email-intake.js";
import { MAX_ATTEMPTS, backoffMs } from "./outbox.js";

const must = <T>(r: { data: T; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data; };
const later = (ms: number) => new Date(Date.now() + ms).toISOString();

/** What the sender needs from the database and the provider; tests replace both. */
export interface MailStore {
  claim(limit: number): Promise<MailRow[]>;
  orgNames(ids: string[]): Promise<Map<string, string>>;
  /** Only a row still queued changes: a webhook may have settled it first. */
  update(id: string, patch: Record<string, unknown>): Promise<void>;
  disableAll(): Promise<number>;
}
export const dbMail: MailStore = {
  claim: async (limit) => (must(await admin.rpc("mail_claim", { p_limit: limit })) ?? []) as MailRow[],
  orgNames: async (ids) => new Map((must(await admin.from("organizations").select("id, name").in("id", ids)) ?? []).map((o) => [o.id as string, o.name as string])),
  update: async (id, patch) => { must(await admin.from("mail_outbox").update(patch).eq("id", id).eq("status", "queued").select("id")); },
  disableAll: async () => must(await admin.from("mail_outbox").update({ status: "disabled", last_error: null }).eq("status", "queued").select("id"))?.length ?? 0,
};

export type MailResult = { sent: number; failed: number; retrying: number; disabled: number };

/** Sends what is due until nothing is left or `deadline` (ms timestamp). Throws when the provider refuses everything, so the job log shows it. */
export async function runMail(deadline = Date.now() + 25_000, store: MailStore = dbMail, send: (m: OutMail, key: string) => Promise<string | null> = sendMail): Promise<MailResult> {
  const out: MailResult = { sent: 0, failed: 0, retrying: 0, disabled: 0 };
  const env = mailEnv();
  if (!canSend(env)) { out.disabled = await store.disableAll(); return out; }
  let stop: MailError | null = null;
  // shortcut: one request per email, 5 at a time (the provider allows 10 a second); use its batch endpoint above ~20,000 emails an hour
  while (!stop && Date.now() < deadline - 12_000) {
    const rows = await store.claim(5);
    if (!rows.length) break;
    const names = await store.orgNames([...new Set(rows.map((r) => r.org_id))]);
    await Promise.all(rows.map(async (r) => {
      try {
        const m = render(r, names.get(r.org_id) ?? "ProjectFlow", env);
        const id = await send({ from: m.from, to: r.to_email, subject: m.subject, html: m.html, text: m.text, replyTo: m.replyTo, headers: m.headers, tags: { outbox_id: r.id } }, r.id);
        // the link can hold a personal key (invitation, portal): once sent, nobody needs it here
        await store.update(r.id, { status: "sent", last_error: null, sent_at: new Date().toISOString(), data: { ...r.data, path: undefined }, ...(id ? { provider_id: id } : {}) });
        out.sent++;
      } catch (e) {
        const kind = e instanceof MailError ? e.kind : "retry", error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
        if (kind === "pause") {
          stop = e as MailError;
          await store.update(r.id, { attempts: r.attempts - 1, next_attempt_at: later(stop.waitS * 1000), last_error: error }); // not this email's fault
          out.retrying++;
        } else if (kind === "permanent" || r.attempts >= MAX_ATTEMPTS) { await store.update(r.id, { status: "failed", last_error: error }); out.failed++; }
        else { await store.update(r.id, { next_attempt_at: later(backoffMs(r.attempts)), last_error: error }); out.retrying++; }
      }
    }));
  }
  const paused = stop as MailError | null;
  if (paused && paused.waitS > 60) throw paused; // quota or account problem: the owner has to act. A plain rate limit is routine.
  return out;
}

// ─────────────────────────────────────────── inbound
export interface InboundRow { id: string; org_id: string; provider_id: string; ticket_id: string | null; reply_verified: boolean; attempts: number }

/** Reads one announced email and files it: a reply on its ticket, a new ticket, or something for a lead to look at. */
export async function fileInbound(row: InboundRow, read: (id: string) => Promise<ReceivedMail> = receivedMail): Promise<string> {
  const m = fromReceived(await read(row.provider_id));
  if (!m) return "ignored";
  const parent = row.ticket_id ?? (must(await admin.rpc("mail_thread_ticket", { p_org: row.org_id, p_refs: m.refs })) as string | null);
  const [settings, catalog] = await Promise.all([dbStore.settings(row.org_id), dbStore.catalog(row.org_id)]);
  // the model only reads what may become a new ticket
  const v: Verdict = m.autoReply || m.bulk || parent ? { ...classifyFallback(m, m.text, catalog), ...(m.autoReply || m.bulk ? { is_request: false, confidence: 0.9 } : {}) } : await classify(m, m.text, catalog, settings?.lang, row.org_id);
  return must(await admin.rpc("email_intake_record", { p_org: row.org_id, p_msg: {
    message_id: m.id || row.provider_id, from_email: m.from, from_name: m.fromName, subject: m.subject, body: m.body, received_at: m.receivedAt,
    verdict: v.is_request ? "request" : "not_request", confidence: v.confidence, reason: v.reason, ai_instructions: v.ai_instructions, title: v.title, priority: v.priority,
    intervention_type_id: v.intervention_type_id, source: "inbound", auth: m.auth, auto_reply: m.autoReply, rfc_message_id: m.rfcMessageId,
    ticket_id: parent, reply_verified: row.ticket_id ? row.reply_verified : false,
  } })) as string;
}

/** Processes one row right after its webhook (`id`), or everything due. A failure is retried 2, 4, 8 and 16 minutes later, then shown to leads. */
export async function runInbound(deadline = Date.now() + 25_000, id: string | null = null): Promise<number> {
  if (!canReceive()) return 0;
  let done = 0;
  do {
    const rows = (must(await admin.rpc("mail_inbound_claim", { p_limit: id ? 1 : 5, p_id: id })) ?? []) as InboundRow[];
    if (!rows.length) break;
    await Promise.all(rows.map(async (r) => {
      let patch: Record<string, unknown>;
      try {
        const status = await fileInbound(r);
        patch = { status: status === "ignored" || status === "duplicate" ? "ignored" : "done", last_error: null };
        done++;
      } catch (e) {
        const error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
        const dead = (e instanceof MailError && e.kind === "permanent") || r.attempts >= MAX_ATTEMPTS;
        patch = dead ? { status: "failed", last_error: error } : { next_attempt_at: later(backoffMs(r.attempts)), last_error: error };
      }
      must(await admin.from("mail_inbound").update(patch).eq("id", r.id).select("id"));
    }));
  } while (!id && Date.now() < deadline - 20_000);
  return done;
}

