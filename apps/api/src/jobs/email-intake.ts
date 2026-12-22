import { admin } from "../lib/ctx.js";
import { classify, cleanEmail, mailConfig, withMailbox, type Catalog, type MailConfig } from "../lib/email.js";

/** What the pipeline needs from the database; the default goes through the service role, tests use PGlite. */
export interface IntakeStore {
  settings(orgId: string): Promise<{ enabled: boolean; mailbox: string; cursor: string | null } | null>;
  seen(orgId: string, ids: string[]): Promise<Set<string>>;
  catalog(orgId: string): Promise<Catalog>;
  record(orgId: string, msg: Record<string, unknown>): Promise<string>;
  finish(orgId: string, r: { cursor: string | null; error: string | null }): Promise<void>;
}

const must = <T>(r: { data: T; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data; };
export const dbStore: IntakeStore = {
  settings: async (orgId) => must(await admin.from("email_intake_settings").select("enabled, mailbox, cursor").eq("org_id", orgId).maybeSingle()),
  seen: async (orgId, ids) => new Set(ids.length
    ? (must(await admin.from("email_messages").select("message_id").eq("org_id", orgId).in("message_id", ids)) ?? []).map((r) => r.message_id as string) : []),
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

/** One pass over an org's mailbox label. Never throws for a bad message: errors are counted and kept in last_error. */
export async function checkOrg(orgId: string, store: IntakeStore = dbStore, cfg: MailConfig | null = mailConfig()): Promise<RunResult | null> {
  if (!cfg || running.has(orgId)) return null;
  running.add(orgId);
  const out: RunResult = { created: 0, needs_review: 0, ignored: 0, commented: 0, duplicate: 0, failed: 0, error: null };
  try {
    const s = await store.settings(orgId);
    if (!s?.enabled) return null;
    if (cfg.mailboxes?.length && !cfg.mailboxes.includes(s.mailbox.trim().toLowerCase())) {
      out.error = "This mailbox label is not allowed on this server (EMAIL_INTAKE_MAILBOXES)";
      await store.finish(orgId, { cursor: s.cursor, error: out.error });
      return out;
    }
    // shortcut: the first run looks back 7 days; a message that fails is retried only while it is still listed after the cursor
    let cursor = s.cursor;
    const since = s.cursor ?? new Date(Date.now() - 7 * 86_400_000).toISOString();
    try {
      await withMailbox(cfg, async (mail) => {
        const listed = await mail.list(s.mailbox, since, MAX_PER_RUN);
        const seen = await store.seen(orgId, listed.map((m) => m.id));
        const fresh = listed.filter((m) => !seen.has(m.id)).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)).slice(0, MAX_PER_RUN);
        out.duplicate = listed.length - fresh.length;
        const catalog = fresh.length ? await store.catalog(orgId) : { apps: [], types: [] };
        for (const listedMsg of fresh) {
          try {
            const m = listedMsg.text ? listedMsg : { ...listedMsg, ...(await mail.read(listedMsg.id)) };
            const body = cleanEmail(m.text);
            const v = await classify(m, body, catalog);
            const status = await store.record(orgId, {
              message_id: m.id, thread_id: m.threadId, from_email: m.from, from_name: m.fromName, subject: m.subject,
              body, // the sender's own words: the model's description never goes on the ticket as theirs
              received_at: m.receivedAt, verdict: v.is_request ? "request" : "not_request", confidence: v.confidence,
              reason: v.reason, ai_instructions: v.ai_instructions, title: v.title, priority: v.priority, intervention_type_id: v.intervention_type_id,
            });
            out[status as keyof RunResult]++;
          } catch (e) {
            out.failed++;
            out.error = `${listedMsg.id}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300);
          }
          if (!cursor || listedMsg.receivedAt > cursor) cursor = listedMsg.receivedAt;
        }
      });
    } catch (e) {
      out.error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    }
    await store.finish(orgId, { cursor, error: out.error });
    return out;
  } finally {
    running.delete(orgId);
  }
}

/** One pass over every org with intake enabled; a no-op when no mailbox is configured. */
export async function runEmailIntake() {
  if (!mailConfig()) return;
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
  if (!mailConfig()) return;
  const minutes = Math.max(Number(process.env.EMAIL_INTAKE_INTERVAL_MIN) || 5, 1);
  setTimeout(runEmailIntake, 15_000).unref();
  setInterval(runEmailIntake, minutes * 60_000).unref();
}
