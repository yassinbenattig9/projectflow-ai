import { signWebhook, unseal } from "../lib/apikeys.js";
import { describe, slackBody, teamsBody, type Payload } from "../lib/chat.js";
import { admin, env } from "../lib/ctx.js";
import { postPublic, type Reply } from "../lib/ssrf.js";

/** A row of webhook_claim(). `attempts` already counts the attempt being made. */
interface Due { id: string; event_id: string; payload: Payload; attempts: number; kind: "webhook" | "slack" | "teams"; url_enc: string; secret_enc: string | null; lang: string; names: Record<string, string> | null }
export type Outcome = { id: string; state: "delivered" | "failed" | "pending"; status: number | null; error: string | null };
type Post = (url: string, headers: Record<string, string>, body: string) => Promise<Reply>;

const must = <T>(r: { data: T; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data; };
export const ATTEMPT_MS = 10_000;
let post: Post = (url, headers, body) => postPublic(url, headers, body, { timeoutMs: ATTEMPT_MS });
/** Tests only: receive the requests instead of sending them. */
export const setPost = (p: Post) => { post = p; };

async function send(d: Due): Promise<Outcome> {
  const started = Date.now();
  let status: number | null = null, reply = "", error: string | null = null;
  try {
    const url = unseal(d.url_enc);
    let body: string, headers = {};
    if (d.kind === "webhook") {
      body = JSON.stringify(d.payload);
      headers = signWebhook(unseal(d.secret_enc!), d.event_id, Math.floor(started / 1000), body);
    } else {
      const m = describe(d.payload, d.lang === "fr" ? "fr" : "en", d.names ?? {}, env.WEB_ORIGIN.split(",")[0]!);
      body = JSON.stringify(d.kind === "slack" ? slackBody(m) : teamsBody(m));
    }
    ({ status, body: reply } = await post(url, headers, body));
    if (status < 200 || status > 299) error = `The receiver answered ${status}`;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const state = must(await admin.rpc("webhook_finish", { p_id: d.id, p_ok: !error, p_status: status, p_body: reply, p_error: error, p_ms: Date.now() - started })) as Outcome["state"];
  return { id: d.id, state, status, error };
}

/** Sends one delivery now ("Send test", "Redeliver"). Null when another run is already sending it. */
export async function deliverNow(id: string): Promise<Outcome | null> {
  const [d] = must(await admin.rpc("webhook_claim", { p_limit: 1, p_delivery: id })) as Due[];
  return d ? send(d) : null;
}

/**
 * Sends what is due until nothing is left or the time is up. Safe to run anywhere, any number of times at once: a claim skips
 * rows another run holds (`for update skip locked`) and is a 2-minute lease.
 * Throws only when the queue itself cannot be read.
 */
export async function runWebhooks(budgetMs = 25_000) {
  const stop = Date.now() + budgetMs - ATTEMPT_MS; // a batch started now must still fit
  const out = { delivered: 0, failed: 0, pending: 0 };
  do {
    const due = must(await admin.rpc("webhook_claim", { p_limit: 25 })) as Due[];
    if (!due.length) break;
    for (const r of await Promise.allSettled(due.map(send))) {
      if (r.status === "fulfilled") out[r.value.state]++;
      else console.error("webhooks: could not record a delivery", r.reason instanceof Error ? r.reason.message : r.reason);
    }
  } while (Date.now() < stop);
  if (out.delivered || out.failed || out.pending) console.info("webhooks", out);
  return out;
}
