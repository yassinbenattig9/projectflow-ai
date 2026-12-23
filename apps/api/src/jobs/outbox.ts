import { admin } from "../lib/ctx.js";
import { mailConfigs, withMailbox, type MailConfig } from "../lib/email.js";

/** A row of email_outbox as the sender needs it. `attempts` already counts the attempt being made (claim increments it). */
export interface OutboxRow { id: string; source: string | null; to_email: string; subject: string; body: string; thread_id: string | null; in_reply_to: string | null; attempts: number }
export type OutboxPatch = { status: "queued" | "sent" | "failed" | "skipped"; last_error: string | null; sent_message_id?: string | null; next_attempt_at?: string };
export interface OutboxStore { claim(limit: number): Promise<OutboxRow[]>; update(id: string, patch: OutboxPatch): Promise<void> }

const must = <T>(r: { data: T; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data; };
export const dbOutbox: OutboxStore = {
  claim: async (limit) => (must(await admin.rpc("email_outbox_claim", { p_limit: limit })) ?? []) as OutboxRow[],
  update: async (id, patch) => { must(await admin.from("email_outbox").update(patch).eq("id", id)); },
};

export const MAX_ATTEMPTS = 5;
/** Delay before the next try after `attempts` failures: 2, 4, 8, 16 minutes. */
export const backoffMs = (attempts: number) => 2 ** Math.max(attempts, 1) * 60_000;

/** Outcome of a failed send: try again later, or give up after MAX_ATTEMPTS. */
export function afterFailure(attempts: number, error: string, now = Date.now()): OutboxPatch {
  return attempts >= MAX_ATTEMPTS ? { status: "failed", last_error: error }
    : { status: "queued", last_error: error, next_attempt_at: new Date(now + backoffMs(attempts)).toISOString() };
}

export type DrainResult = { sent: number; failed: number; retrying: number; skipped: number };

/** Sends every due row through the server its email came from (one MCP session per server). Never throws for one bad row. */
export async function drainOutbox(store: OutboxStore = dbOutbox, cfgs: MailConfig[] = mailConfigs(), limit = 50): Promise<DrainResult> {
  const out: DrainResult = { sent: 0, failed: 0, retrying: 0, skipped: 0 };
  const rows = await store.claim(limit);
  const bySource = new Map<string, OutboxRow[]>();
  for (const r of rows) bySource.set(r.source ?? "default", [...(bySource.get(r.source ?? "default") ?? []), r]);
  for (const [source, list] of bySource) {
    const cfg = cfgs.find((c) => (c.name ?? "default") === source);
    if (!cfg?.sendTool) {
      const why = cfg ? `The ${source} mail server has no send tool (EMAIL_MCP_${source === "default" ? "" : `${source.toUpperCase()}_`}SEND_TOOL)` : `No mail server named ${source} is configured`;
      for (const r of list) { await store.update(r.id, { status: "skipped", last_error: why }); out.skipped++; }
      continue;
    }
    const done = new Set<string>();
    const fail = async (r: OutboxRow, e: unknown) => {
      done.add(r.id);
      const p = afterFailure(r.attempts, (e instanceof Error ? e.message : String(e)).slice(0, 300));
      await store.update(r.id, p);
      out[p.status === "failed" ? "failed" : "retrying"]++;
    };
    try {
      await withMailbox(cfg, async (mail) => {
        for (const r of list) {
          try {
            const id = await mail.send({ to: r.to_email, subject: r.subject, body: r.body, threadId: r.thread_id, inReplyTo: r.in_reply_to });
            done.add(r.id);
            await store.update(r.id, { status: "sent", last_error: null, sent_message_id: id });
            out.sent++;
          } catch (e) { await fail(r, e); }
        }
      });
    } catch (e) {
      // the server could not be reached: every row of it not yet handled goes back in the queue
      for (const r of list) if (!done.has(r.id)) await fail(r, e);
    }
  }
  return out;
}

export async function runOutbox() {
  try {
    const r = await drainOutbox();
    if (r.sent || r.failed || r.retrying || r.skipped) console.info("email-outbox", r);
  } catch (e) {
    console.error("email-outbox failed", e instanceof Error ? e.message : e);
  }
}

// shortcut: in-process timer like email intake; with several API instances the claim's SKIP LOCKED keeps rows from being sent twice.
export function startOutbox() {
  setInterval(runOutbox, 60_000).unref();
}
