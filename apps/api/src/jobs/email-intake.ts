import { admin } from "../lib/ctx.js";
import { classify, classifyFallback, cleanEmail, mailConfigs, withMailbox, type Catalog, type MailConfig } from "../lib/email.js";

/** What the pipeline needs from the database; the default goes through the service role, tests use PGlite. */
export interface IntakeStore {
  /** `lang`: the workspace language (organizations.default_lang) the AI writes titles and reasons in. */
  settings(orgId: string): Promise<{ enabled: boolean; mailbox: string; cursor: string | null; lang?: "en" | "fr" } | null>;
  /** Ids already recorded, or sent by our own outbox (never read back as new mail). */
  seen(orgId: string, ids: string[]): Promise<Set<string>>;
  catalog(orgId: string): Promise<Catalog>;
  record(orgId: string, msg: Record<string, unknown>): Promise<string>;
  finish(orgId: string, r: { cursor: string | null; error: string | null }): Promise<void>;
}

const must = <T>(r: { data: T; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data; };
export const dbStore: IntakeStore = {
  settings: async (orgId) => {
    const [s, o] = await Promise.all([
      admin.from("email_intake_settings").select("enabled, mailbox, cursor").eq("org_id", orgId).maybeSingle(),
      admin.from("organizations").select("default_lang").eq("id", orgId).maybeSingle(),
    ]);
    const row = must(s);
    return row && { ...row, lang: must(o)?.default_lang === "fr" ? "fr" : "en" };
  },
  seen: async (orgId, ids) => {
    if (!ids.length) return new Set();
    const [got, sent] = await Promise.all([
      admin.from("email_messages").select("message_id").eq("org_id", orgId).in("message_id", ids),
      admin.from("email_outbox").select("sent_message_id").eq("org_id", orgId).in("sent_message_id", ids),
    ]);
    return new Set([...(must(got) ?? []).map((r) => r.message_id as string), ...(must(sent) ?? []).map((r) => r.sent_message_id as string)]);
  },
  catalog: async (orgId) => {
    const [apps, types] = await Promise.all([
      admin.from("applications").select("id, name").eq("org_id", orgId).eq("is_active", true),
      admin.from("intervention_types").select("id, name, application_id, default_minutes").eq("org_id", orgId).eq("is_active", true),
    ]);
    return { apps: must(apps) ?? [], types: must(types) ?? [] };
  },
  record: async (orgId, msg) => must(await admin.rpc("email_intake_record", { p_org: orgId, p_msg: msg })) as string,
  finish: async (orgId, r) => { must(await admin.from("email_intake_settings").update({ cursor: r.cursor, last_error: r.error, last_checked_at: new Date().toISOString() }).eq("org_id", orgId)); },
};

export const MAX_PER_RUN = Math.min(Number(process.env.EMAIL_INTAKE_MAX_PER_RUN) || 20, 100);
export type RunResult = Record<"created" | "needs_review" | "ignored" | "commented" | "duplicate" | "failed", number> & { error: string | null };
const running = new Set<string>();

/** One pass over an org's mailbox label on every configured server. Never throws for a bad message: errors are counted and kept in last_error. */
export async function checkOrg(orgId: string, store: IntakeStore = dbStore, cfgs: MailConfig | MailConfig[] = mailConfigs()): Promise<RunResult | null> {
  const sources = [cfgs].flat();
  if (!sources.length || running.has(orgId)) return null;
  running.add(orgId);
  const out: RunResult = { created: 0, needs_review: 0, ignored: 0, commented: 0, duplicate: 0, failed: 0, error: null };
  try {
    const s = await store.settings(orgId);
    if (!s?.enabled) return null;
    // Each named server keeps its own position, stored as {"gmail": iso, ...}; a lone unnamed server keeps the plain timestamp.
    const legacy = sources.length === 1 && !sources[0]!.name;
    const cursors: Record<string, string | null> = s.cursor?.startsWith("{") ? JSON.parse(s.cursor) : {};
    const errors: string[] = [];
    for (const cfg of sources) {
      const key = cfg.name ?? "default";
      const prior = legacy ? s.cursor : cursors[key] ?? (s.cursor?.startsWith("{") ? null : s.cursor);
      const r = await checkSource(orgId, store, cfg, s.mailbox, prior, out, s.lang);
      cursors[key] = r.cursor;
      if (r.error) errors.push(legacy ? r.error : `${key}: ${r.error}`);
    }
    out.error = errors.join(" · ").slice(0, 300) || null;
    await store.finish(orgId, { cursor: legacy ? cursors.default ?? null : JSON.stringify(cursors), error: out.error });
    return out;
  } finally {
    running.delete(orgId);
  }
}

async function checkSource(orgId: string, store: IntakeStore, cfg: MailConfig, mailbox: string, prior: string | null, out: RunResult, lang?: "en" | "fr") {
  if (cfg.mailboxes?.length && !cfg.mailboxes.includes(mailbox.trim().toLowerCase()))
    return { cursor: prior, error: "This mailbox label is not allowed on this server (EMAIL_INTAKE_MAILBOXES)" };
  // shortcut: the first run looks back 7 days; a message that fails is retried only while it is still listed after the cursor
  let cursor = prior, error: string | null = null;
  const since = prior ?? new Date(Date.now() - 7 * 86_400_000).toISOString();
  try {
    await withMailbox(cfg, async (mail) => {
      const listed = await mail.list(mailbox, since, MAX_PER_RUN);
      const seen = await store.seen(orgId, listed.map((m) => m.id));
      // our own sending address: what the outbox sent must not come back as a request
      const fresh = listed.filter((m) => !seen.has(m.id) && !(cfg.from && m.from === cfg.from)).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)).slice(0, MAX_PER_RUN);
      out.duplicate += listed.length - fresh.length;
      const catalog = fresh.length ? await store.catalog(orgId) : { apps: [], types: [] };
      for (const listedMsg of fresh) {
        try {
          const m = listedMsg.text ? listedMsg : { ...listedMsg, ...(await mail.read(listedMsg.id)) };
          const body = cleanEmail(m.text);
          // auto-replies are recorded as ignored without spending a model call
          const v = m.autoReply ? { ...classifyFallback(m, body, catalog), is_request: false } : await classify(m, body, catalog, lang);
          const status = await store.record(orgId, {
            message_id: m.id, thread_id: m.threadId, from_email: m.from, from_name: m.fromName, subject: m.subject,
            body, // the sender's own words: the model's description never goes on the ticket as theirs
            received_at: m.receivedAt, verdict: v.is_request ? "request" : "not_request", confidence: v.confidence,
            reason: v.reason, ai_instructions: v.ai_instructions, title: v.title, priority: v.priority, intervention_type_id: v.intervention_type_id,
            source: cfg.name ?? null, auth: m.auth, auto_reply: m.autoReply, rfc_message_id: m.rfcMessageId,
          });
          out[status as keyof RunResult]++;
        } catch (e) {
          out.failed++;
          error = `${listedMsg.id}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300);
        }
        if (!cursor || listedMsg.receivedAt > cursor) cursor = listedMsg.receivedAt;
      }
    });
  } catch (e) {
    error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
  }
  return { cursor, error };
}

/** One pass over every org with intake enabled; a no-op when no mailbox is configured. */
export async function runEmailIntake() {
  if (!mailConfigs().length) return;
  try {
    const { data, error } = await admin.from("email_intake_settings").select("org_id").eq("enabled", true);
    if (error) throw error;
    for (const { org_id } of data ?? []) {
      const r = await checkOrg(org_id as string);
      if (r && (r.created || r.needs_review || r.commented || r.error)) console.info("email-intake", org_id, r);
    }
  } catch (e) {
    console.error("email-intake failed", e instanceof Error ? e.message : e);
  }
}

// shortcut: in-process timer like storage-gc; with several API instances, move it to one scheduled job.
export function startEmailIntake() {
  if (!mailConfigs().length) return;
  const minutes = Math.max(Number(process.env.EMAIL_INTAKE_INTERVAL_MIN) || 5, 1);
  setTimeout(runEmailIntake, 15_000).unref();
  setInterval(runEmailIntake, minutes * 60_000).unref();
}
