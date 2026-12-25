import { Hono, type Context } from "hono";
import { z } from "zod";
import { KEY, sha256 } from "../lib/apikeys.js";
import { admin, type App } from "../lib/ctx.js";
import { ENDPOINTS, ErrorBody, openapi, type Endpoint } from "../lib/openapi.js";

/**
 * The public REST API (/api/v1, Bearer API key). The endpoints are the table in lib/openapi.ts; one handler serves them all.
 * It checks the key, its scope and the input, then calls api_request(), which does the workspace scoping and acts as the
 * key's creator under RLS. The service role is used for those two calls and nothing else.
 */

type Code = z.infer<typeof ErrorBody>["error"]["code"];
class ApiError extends Error {
  constructor(readonly status: 401 | 403 | 404 | 409 | 422 | 429, readonly code: Code, message: string) { super(message); }
}

const REFUSED: Record<string, [401 | 403, Code, string]> = {
  unknown: [401, "invalid_key", "Unknown API key. Send it as: Authorization: Bearer pfk_..."],
  revoked: [401, "invalid_key", "This API key was revoked. Create a new one in Settings > API keys."],
  expired: [401, "invalid_key", "This API key has expired. Create a new one in Settings > API keys."],
  owner: [401, "invalid_key", "This API key stopped working because its creator is no longer a manager or admin. Create a new one."],
  plan: [403, "plan_required", "This workspace's plan does not include the API. An admin can upgrade in Settings > Plan and usage."],
};

interface Key { error?: string; key_id: string; scopes: string[]; allowed: boolean; limit: number; remaining: number; reset: number }
async function authenticate(c: Context): Promise<Key> {
  const token = c.req.header("Authorization")?.match(/^Bearer (\S+)$/i)?.[1] ?? "";
  let k = { error: "unknown" } as Key;
  if (KEY.test(token)) {
    const { data, error } = await admin.rpc("api_auth", { p_hash: sha256(token) });
    if (error) throw error;
    k = data as Key;
  }
  if (k.error) {
    if (k.error !== "plan") c.header("WWW-Authenticate", "Bearer");
    throw new ApiError(...REFUSED[k.error]!);
  }
  c.header("RateLimit-Limit", String(k.limit));
  c.header("RateLimit-Remaining", String(k.remaining));
  c.header("RateLimit-Reset", String(k.reset));
  if (!k.allowed) {
    c.header("Retry-After", String(k.reset));
    throw new ApiError(429, "rate_limited", `More than ${k.limit} requests in a minute. Try again in ${k.reset} s.`);
  }
  return k;
}

function check(schema: z.ZodType | undefined, value: unknown): Record<string, unknown> {
  if (!schema) return {};
  const r = schema.safeParse(value);
  if (r.success) return r.data as Record<string, unknown>;
  const i = r.error.issues[0]!;
  throw new ApiError(422, "invalid_request", `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}`);
}

// A cursor is the sort key of the last row, not a secret: whatever is in it, the query stays inside the key's workspace.
const Cursor = z.tuple([z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d(:\d\d)?$/), z.guid()]);
const encode = (n: { at: string; id: string } | null) => n && Buffer.from(JSON.stringify([n.at, n.id])).toString("base64url");
function decode(cursor: string) {
  try { const [after_at, after_id] = Cursor.parse(JSON.parse(Buffer.from(cursor, "base64url").toString())); return { after_at, after_id }; }
  catch { throw new ApiError(422, "invalid_request", "cursor: use the next_cursor of an earlier answer as it is"); }
}

const CONSTRAINT: Record<string, string> = {
  tasks_dates: "due_date: must not be before start_date", projects_dates: "target_date: must not be before start_date",
};
/** What Postgres said, as an answer. Rules raise P0001 with a text written for people; anything unexpected stays in our log. */
function fromPostgres(e: { code?: string; message: string }): Error {
  const constraint = e.message.match(/constraint "(\w+)"/)?.[1] ?? "";
  switch (e.code) {
    case "PF404": return new ApiError(404, "not_found", e.message);
    case "PF403": return new ApiError(403, "forbidden", e.message);
    case "PF409": return new ApiError(409, "idempotency_conflict", e.message);
    case "PF422": return new ApiError(422, "invalid_request", e.message);
    case "P0001": return new ApiError(409, "conflict", e.message);
    case "42501": return new ApiError(403, "forbidden", "The key's creator may not do this");
    case "23505": return new ApiError(409, "conflict", constraint === "contacts_org_id_email_key" ? "A contact with this email address already exists" : "This already exists");
    case "23502": case "23503": case "23514": case "22P05": return new ApiError(422, "invalid_request", CONSTRAINT[constraint] ?? "A value is not acceptable");
    default: return new Error(`${e.code}: ${e.message}`);
  }
}

const handler = (e: Endpoint) => async (c: Context) => {
  c.header("Cache-Control", "no-store");
  const key = await authenticate(c);
  if (!key.scopes.includes(e.scope)) throw new ApiError(403, "missing_scope", `This API key lacks the scope ${e.scope}`);

  const path = c.req.param() as Record<string, string>;
  if (Object.values(path).some((v) => !z.guid().safeParse(v).success)) throw new ApiError(404, "not_found", "Ids are UUIDs: nothing has this one");
  const { cursor, ...query } = check(e.query, c.req.query());
  const payload = e.body && check(e.body, await c.req.json().catch(() => { throw new ApiError(422, "invalid_request", "The body is not valid JSON"); }));
  const args = { ...query, ...payload, ...path, ...(cursor ? decode(String(cursor)) : {}) };

  const idem = e.method === "post" ? c.req.header("Idempotency-Key") : undefined;
  if (idem !== undefined && !/^[\x21-\x7e]{1,200}$/.test(idem)) throw new ApiError(422, "invalid_request", "Idempotency-Key: use 1 to 200 visible characters, a UUID for example");

  const { data, error } = await admin.rpc("api_request", {
    p_key: key.key_id, p_resource: e.resource, p_action: e.action, p_args: args, p_idem: idem ?? null, p_hash: idem ? sha256(JSON.stringify([e.path, args])) : null,
  });
  if (error) throw fromPostgres(error);
  const r = data as { data: unknown[]; next: { at: string; id: string } | null; replayed?: boolean };
  if (r.replayed) c.header("Idempotent-Replayed", "true");
  if (e.action === "list") return c.json({ data: r.data, next_cursor: encode(r.next) });
  return c.json({ data: r.data[0] }, e.action === "create" ? 201 : 200);
};

export default (app: App) => {
  const v1 = new Hono();
  v1.onError((err, c) => {
    if (err instanceof ApiError) return c.json({ error: { code: err.code, message: err.message } }, err.status);
    console.error("api/v1", err);
    return c.json({ error: { code: "internal", message: "Something went wrong on our side. Try again; nothing was changed." } }, 500);
  });
  v1.get("/openapi.json", (c) => {
    const u = new URL(c.req.url);
    const proto = c.req.header("x-forwarded-proto")?.split(",")[0] === "https" ? "https:" : u.protocol; // behind a TLS proxy the request itself is plain http
    return c.json(openapi(`${proto}//${u.host}`), 200, { "Cache-Control": "public, max-age=300" });
  });
  for (const e of ENDPOINTS) v1.on(e.method.toUpperCase(), e.path.replace(/\{(\w+)\}/g, ":$1"), handler(e));
  v1.all("*", () => { throw new ApiError(404, "not_found", "No such endpoint. The reference is at /api/v1/openapi.json"); });
  app.route("/api/v1", v1);
};
