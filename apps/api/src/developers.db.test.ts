/** Developer platform: keys, the REST API end to end (real handlers, real Postgres rules, real curl), webhooks. */
import { serve } from "@hono/node-server";
import { execFile } from "node:child_process";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { Hono } from "hono";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ALICE, KARIM, LEILA, NADIA, ORG, PROJECT, as, asMany, bootDb, db, fails, one } from "./test/db";

Object.assign(process.env, { SUPABASE_URL: "http://localhost:54321", SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x", WEBHOOK_SECRET_KEY: "k".repeat(40), WEB_ORIGIN: "https://app.test" });

// no test looks up a real name; literal addresses still go through the real check
vi.mock("./lib/ssrf", async (real) => {
  const m = await real<typeof import("./lib/ssrf")>();
  return { ...m, publicAddresses: (u: URL) => (u.hostname === "hooks.slack.com" ? Promise.resolve([]) : m.publicAddresses(u)) };
});

const OTHER = "00000000-0000-4000-a000-0000000000ff";
type Api = typeof import("./lib/openapi");
let api: Api, job: typeof import("./jobs/webhooks"), secrets: typeof import("./lib/apikeys");
let app: Hono, base = "";
let key: string, keyId: string;                            // Nadia's key for ORG, every scope
const foreign: Record<string, string> = {}, mine: Record<string, string> = {}; // a row id per resource, in the other workspace and in ours

const sql = async <T = Record<string, any>>(q: string, p: unknown[] = []) => (await db.query<T>(q, p)).rows;
/** supabase-js's rpc(), against PGlite as the service role, one transaction per call like PostgREST. */
async function rpc(name: string, args: Record<string, unknown> = {}) {
  try {
    const data = await db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
      await tx.exec("set local role service_role");
      const names = Object.keys(args), r = await tx.query<any>(`select * from public.${name}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")}) as r`, Object.values(args));
      return name === "webhook_claim" ? r.rows : r.rows[0]?.r;
    });
    return { data, error: null };
  } catch (e) { return { data: null, error: { code: (e as { code: string }).code, message: (e as Error).message } }; }
}
/** Like `as`, but it commits. */
const commit = <T>(uid: string, q: string, p: unknown[] = []) => db.transaction(async (tx) => {
  await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: "authenticated" })]);
  await tx.exec("set local role authenticated");
  return (await tx.query<T>(q, p)).rows[0]!;
});
const newKey = async (scopes: string[], uid = NADIA, org = ORG, expires: string | null = null) =>
  (await commit<{ r: { id: string; key: string } }>(uid, `select public.create_api_key($1, 'Test key', $2, $3) r`, [org, scopes, expires])).r;
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}, k = key) => {
  const res = await app.request(`/api/v1${path}`, { method, headers: { Authorization: `Bearer ${k}`, ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  return { status: res.status, headers: res.headers, json: (await res.json()) as any };
};
const unthrottle = () => db.exec(`delete from public.quota_usage where kind = 'api'`);

beforeAll(async () => {
  const ctx = await import("./lib/ctx");
  vi.spyOn(ctx.admin, "rpc").mockImplementation(rpc as never);
  [api, job, secrets] = await Promise.all([import("./lib/openapi"), import("./jobs/webhooks"), import("./lib/apikeys")]);
  await bootDb();
  app = new Hono();
  (await import("./routes/v1")).default(app as never);
  // Nadia also runs a second workspace: RLS alone would let her key read it, the key's scoping must not
  await db.exec(`set pf.system = 'on';
    insert into public.organizations (id, name, slug) values ('${OTHER}', 'Other', 'other');
    insert into public.memberships (org_id, user_id, role) values ('${OTHER}', '${NADIA}', 'admin');
    insert into auth.users (id, email) values ('10000000-0000-4000-a000-0000000000f1', 'stranger@other.test');
    insert into public.memberships (org_id, user_id, role) values ('${OTHER}', '10000000-0000-4000-a000-0000000000f1', 'agent');`);
  const add = async (org: string, into: Record<string, string>, person: string) => {
    into.people = person;
    into.contacts = (await sql(`insert into public.contacts (org_id, email) values ($1, 'c@x.test') returning id`, [org]))[0]!.id;
    into.tickets = (await sql(`insert into public.tickets (org_id, contact_id, title) values ($1, $2, 'A ticket') returning id`, [org, into.contacts]))[0]!.id;
    into.projects = (await sql(`insert into public.projects (org_id, owner_id, title) values ($1, $2, 'A project') returning id`, [org, NADIA]))[0]!.id;
    into.tasks = (await sql(`insert into public.tasks (org_id, title, created_by) values ($1, 'A task', $2) returning id`, [org, NADIA]))[0]!.id;
    into.comments = (await sql(`insert into public.ticket_comments (ticket_id, author_id, body) values ($1, $2, 'Hi') returning id`, [into.tickets, NADIA]))[0]!.id;
    into.time_entries = (await sql(`insert into public.time_entries (org_id, user_id, task_id, minutes, ended_at) values ($1, $2, $3, 30, now() + interval '30 minutes') returning id`, [org, NADIA, into.tasks]))[0]!.id;
  };
  await add(OTHER, foreign, "10000000-0000-4000-a000-0000000000f1");
  await add(ORG, mine, KARIM);
  await db.exec("reset pf.system");
  ({ key, id: keyId } = await newKey([...api.SCOPES]));
  base = await new Promise<string>((ok) => { const s = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (i: AddressInfo) => ok(`http://127.0.0.1:${i.port}`)); (s as { unref(): void }).unref(); });
}, 120_000);

describe("API keys", () => {
  it("are created by admins only, shown once and stored as a hash", async () => {
    for (const u of [LEILA, KARIM, ALICE]) await as(u, (tx) => fails(tx.query(`select public.create_api_key($1, 'Mine', '{tickets:read}')`, [ORG]), /Only admins/));
    const [row] = await sql(`select * from public.api_keys where id = $1`, [keyId]);
    expect(row).toMatchObject({ key_hash: secrets.sha256(key), prefix: key.slice(0, 12), created_by: NADIA });
    expect(JSON.stringify(row)).not.toContain(key);
    expect(JSON.stringify(await sql(`select before, after from public.audit_log where entity = 'api_keys'`))).not.toMatch(new RegExp(`${key}|key_hash`));
    await as(NADIA, (tx) => fails(tx.query(`select key_hash from public.api_keys`), /permission denied/));
    await as(NADIA, (tx) => fails(tx.query(`update public.api_keys set scopes = '{tickets:read}'`), /permission denied/));
    for (const u of [LEILA, KARIM]) expect(await as(u, async (tx) => (await tx.query(`select id from public.api_keys`)).rows)).toEqual([]);
  });
  it("refuse the server's functions to signed-in users", async () => {
    for (const q of [`select public.api_auth('x')`, `select public.api_request('${keyId}', 'tickets', 'list')`, `select * from public.webhook_claim(1)`,
      `select public.webhook_save('${NADIA}', '${ORG}', null, '{}')`, `select public.webhook_queue('${NADIA}', '${ORG}')`, `select pf_api.emit('${ORG}', 'x', '{}')`])
      await as(NADIA, (tx) => fails(tx.query(q), /permission denied/));
  });
  it("stop on revocation, expiry, a lost role and a smaller plan; a plan without the API can't create one", async () => {
    expect((await call("GET", "/tickets", undefined, {}, "nope")).json.error.code).toBe("invalid_key");
    expect((await call("GET", "/tickets", undefined, {}, `pfk_${"a".repeat(43)}`)).status).toBe(401);
    const k = await newKey(["people:read"]);
    const get = async () => (await call("GET", "/people", undefined, {}, k.key));
    expect((await get()).status).toBe(200);
    await db.exec(`update public.api_keys set expires_at = now() - interval '1 minute' where id = '${k.id}'`);
    expect((await get()).json.error.message).toMatch(/expired/);
    await db.exec(`update public.api_keys set expires_at = null, created_by = '${KARIM}' where id = '${k.id}'`); // Karim is an agent
    expect(await get()).toMatchObject({ status: 401 });
    expect((await rpc("api_request", { p_key: k.id, p_resource: "people", p_action: "list" })).error!.code).toBe("PF403"); // and again at the second door
    await db.exec(`update public.api_keys set created_by = '${NADIA}' where id = '${k.id}'; update public.subscriptions set plan = 'team' where org_id = '${ORG}'`);
    expect((await get()).json.error.code).toBe("plan_required");
    await as(NADIA, (tx) => fails(tx.query(`select public.create_api_key($1, 'Mine', '{tickets:read}')`, [ORG]), /plan does not include/));
    await db.exec(`update public.subscriptions set plan = 'business' where org_id = '${ORG}'`);
    expect((await get()).status).toBe(200);
    await commit(NADIA, `select public.revoke_api_key($1)`, [k.id]);
    expect((await get()).json.error.message).toMatch(/revoked/);
  });
  it("only do what their scopes say", async () => {
    const k = (await newKey(["tickets:read"])).key;
    expect((await call("GET", "/tickets", undefined, {}, k)).status).toBe(200);
    for (const e of api.ENDPOINTS.filter((x) => x.scope !== "tickets:read"))
      expect((await call(e.method.toUpperCase(), e.path.replace(/\{\w+\}/, mine[e.resource] ?? ORG), e.method === "get" ? undefined : {}, {}, k)).json.error?.code, `${e.method} ${e.path}`).toBe("missing_scope");
  });
  it("are limited per minute, with the standard headers", async () => {
    const k = (await newKey(["people:read"])).key;
    await db.exec(`update public.quota_limits set per_window = 2 where kind = 'api'`);
    const r = [];
    for (let i = 0; i < 3; i++) r.push(await call("GET", "/people", undefined, {}, k));
    await db.exec(`update public.quota_limits set per_window = 120 where kind = 'api'`);
    if (r[0]!.headers.get("ratelimit-reset")! >= r[2]!.headers.get("ratelimit-reset")! || r[2]!.status === 429) {
      expect(r.map((x) => [x.status, x.headers.get("ratelimit-remaining")])).toEqual([[200, "1"], [200, "0"], [429, "0"]]);
      expect(Number(r[2]!.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(r[2]!.json.error.code).toBe("rate_limited");
    }
  });
});

describe("workspace isolation (the key's creator is an admin of both workspaces)", () => {
  it("answers 404 for another workspace's id on every endpoint with an id, and changes nothing", async () => {
    await unthrottle();
    const before = await sql(`select (select jsonb_agg(t) from public.tickets t where org_id = $1) t, (select jsonb_agg(t) from public.tasks t where org_id = $1) k, (select jsonb_agg(t) from public.contacts t where org_id = $1) c`, [OTHER]);
    const withId = api.ENDPOINTS.filter((e) => e.path.includes("{"));
    expect(new Set(withId.map((e) => e.resource)).size).toBe(7);
    for (const e of withId) {
      const at = (ids: Record<string, string>) => e.path.replace(/\{\w+\}/, e.path.includes("{ticket_id}") ? ids.tickets! : ids[e.resource]!);
      expect((await call(e.method.toUpperCase(), at(foreign), e.example?.body)).status, `${e.method} ${e.path}`).toBe(404);
      if (e.method === "get") expect((await call("GET", at(mine))).status, e.path).toBe(200); // the same call on our own row works
    }
    expect(await sql(`select (select jsonb_agg(t) from public.tickets t where org_id = $1) t, (select jsonb_agg(t) from public.tasks t where org_id = $1) k, (select jsonb_agg(t) from public.contacts t where org_id = $1) c`, [OTHER])).toEqual(before);
  });
  it("never lists another workspace's rows", async () => {
    for (const e of api.ENDPOINTS.filter((x) => x.action === "list" && x.resource !== "comments")) {
      let cursor: string | null = null; const ids: string[] = [];
      do { await unthrottle(); const r = await call("GET", `${e.path}?limit=100${cursor ? `&cursor=${cursor}` : ""}`); expect(r.status).toBe(200); ids.push(...r.json.data.map((x: { id: string }) => x.id)); cursor = r.json.next_cursor; } while (cursor);
      expect(ids, e.path).toContain(mine[e.resource]);
      expect(ids, e.path).not.toContain(foreign[e.resource]);
      expect(new Set(ids).size).toBe(ids.length); // no repeats across pages
      if (e.resource === "tickets") expect(ids.length).toBe((await sql(`select count(*)::int n from public.tickets where org_id = $1`, [ORG]))[0]!.n);
    }
  });
  it("refuses another workspace's ids inside a body or a filter", async () => {
    const t = { title: "Cross tenant" };
    for (const [m, p, b] of [
      ["POST", "/tickets", { ...t, contact_id: foreign.contacts }], ["POST", "/tickets", { ...t, requester_id: foreign.people }], ["PATCH", `/tickets/${mine.tickets}`, { assignee_id: foreign.people }],
      ["POST", "/tasks", { ...t, project_id: foreign.projects }], ["POST", "/tasks", { ...t, ticket_id: foreign.tickets }], ["POST", "/tasks", { ...t, assignee_ids: [foreign.people] }],
      ["PATCH", `/tasks/${mine.tasks}`, { project_id: foreign.projects }], ["GET", `/tasks?project_id=${foreign.projects}`, undefined], ["GET", `/time-entries?user_id=${foreign.people}`, undefined],
    ] as const) expect((await call(m, p, b)).status, `${m} ${p} ${JSON.stringify(b)}`).toBe(422);
  });
});

describe("rules still apply", () => {
  it("acts as the key's creator: history, state machine, database checks", async () => {
    await unthrottle();
    const made = await call("POST", "/tickets", { title: "From the API", requester_id: ALICE });
    expect(made).toMatchObject({ status: 201, json: { data: { requester_id: ALICE } } });
    const id = made.json.data.id;
    expect((await sql(`select actor_id from public.ticket_events where ticket_id = $1 and type = 'created'`, [id]))[0]!.actor_id).toBe(NADIA);
    expect(await call("PATCH", `/tickets/${id}`, { status: "closed" })).toMatchObject({ status: 409, json: { error: { code: "conflict" } } });
    expect((await call("PATCH", `/tickets/${id}`, { assignee_id: KARIM, status: "in_progress" })).status).toBe(200);
    const note = await call("POST", `/tickets/${id}/comments`, { body: "Between us", internal: true });
    expect(note.json.data).toMatchObject({ internal: true, author_id: NADIA });
    expect(await as(ALICE, async (tx) => (await tx.query(`select id from public.ticket_comments where id = $1`, [note.json.data.id])).rows)).toEqual([]);
    const task = await call("POST", "/tasks", { title: "Do it", assignee_ids: [KARIM], ticket_id: id });
    expect(task.json.data.assignee_ids).toEqual([KARIM]);
    expect((await call("PATCH", `/tasks/${task.json.data.id}`, { assignee_ids: [LEILA], due_date: null })).json.data.assignee_ids).toEqual([LEILA]);
    expect((await call("PATCH", `/tasks/${task.json.data.id}`, { start_date: "2030-02-01", due_date: "2030-01-01" })).json.error.message).toMatch(/must not be before/);
    expect((await call("PATCH", `/projects/${mine.projects}`, { status: "done" })).status).toBe(409); // still a draft
  });
  it("refuses a blocked contact, and answers in one shape for every mistake", async () => {
    await db.exec(`insert into public.contacts (org_id, email, is_blocked) values ('${ORG}', 'spam@x.test', true)`);
    const bad: [string, string, unknown, number][] = [
      ["POST", "/tickets", { title: "Hello there", contact: { email: "spam@x.test" } }, 422], ["POST", "/tickets", { title: "Nobody" }, 422], ["POST", "/tickets", "{", 422],
      ["POST", "/tickets", { title: "x\u0000yz", requester_id: ALICE }, 422], ["GET", "/tickets?limit=1000", undefined, 422], ["GET", "/tickets?colour=red", undefined, 422], ["GET", "/tickets?cursor=abc", undefined, 422],
      ["GET", "/tickets?status=new'--", undefined, 422], ["GET", "/tickets/1", undefined, 404], ["GET", "/nothing", undefined, 404], ["POST", "/contacts", { email: "spam@x.test" }, 409], ["PATCH", `/tasks/${mine.tasks}`, {}, 422],
    ];
    for (const [m, p, b, status] of bad) {
      const r = await call(m, p, b);
      expect(r.status, `${m} ${p}`).toBe(status);
      expect(api.ErrorBody.safeParse(r.json).success, JSON.stringify(r.json)).toBe(true);
    }
  });
  it("replays a repeated POST once per key, and refuses the same key for another request", async () => {
    const h = { "Idempotency-Key": "order-1" }, b = { title: "Only once", requester_id: ALICE };
    const [x, y] = [await call("POST", "/tickets", b, h), await call("POST", "/tickets", b, h)];
    expect(y.json).toEqual(x.json);
    expect([x.headers.get("idempotent-replayed"), y.headers.get("idempotent-replayed")]).toEqual([null, "true"]);
    expect(await sql(`select 1 from public.tickets where title = 'Only once'`)).toHaveLength(1);
    expect((await call("POST", "/tickets", { ...b, title: "Different" }, h)).json.error.code).toBe("idempotency_conflict");
    // a refused request leaves the key free
    expect((await call("POST", "/tasks", { title: "T", project_id: foreign.projects }, { "Idempotency-Key": "k2" })).status).toBe(422);
    expect((await call("POST", "/tasks", { title: "T" }, { "Idempotency-Key": "k2" })).status).toBe(201);
  });
});

describe("the reference", () => {
  it("documents curl commands that work, and answers that match the schemas", async () => {
    await unthrottle();
    const res = await fetch(`${base}/api/v1/openapi.json`), doc = (await res.json()) as any;
    expect(doc.openapi).toBe("3.1.0");
    expect(JSON.stringify(doc)).not.toMatch(/#\/\$defs/);
    const env = { ...process.env, PROJECTFLOW_API_KEY: key, TICKET_ID: mine.tickets, TASK_ID: mine.tasks, PROJECT_ID: PROJECT, CONTACT_ID: mine.contacts, PERSON_ID: mine.people, TIME_ENTRY_ID: mine.time_entries } as NodeJS.ProcessEnv;
    for (const e of api.ENDPOINTS) {
      const op = doc.paths[e.path][e.method], source: string = op["x-codeSamples"][0].source;
      expect(source).toContain(base);
      const { stdout } = await promisify(execFile)("bash", ["-c", `${source} -s -w '\\n%{http_code}'`], { env });
      const cut = stdout.lastIndexOf("\n"), json = JSON.parse(stdout.slice(0, cut));
      expect(Object.keys(op.responses), `${source}\n${stdout}`).toContain(stdout.slice(cut + 1));
      expect(stdout.slice(cut + 1), `${source}\n${stdout}`).toBe(e.action === "create" ? "201" : "200");
      for (const row of e.action === "list" ? json.data : [json.data]) api.SCHEMAS[e.returns].parse(row);
    }
  }, 60_000);
});

describe("webhooks", () => {
  const sent: { url: string; headers: Record<string, string>; body: any; raw: string }[] = [];
  let answer = 200;
  const secret = "whsec_" + Buffer.from("s".repeat(32)).toString("base64");
  const endpoint = async (p: object, org = ORG) => (await rpc("webhook_save", { p_user: NADIA, p_org: org, p_id: null, p: { kind: "webhook", name: "Hook", url_hint: "h", url_enc: secrets.seal("https://hook.test/x"), secret_enc: secrets.seal(secret), ...p } }));
  const flush = async () => { sent.length = 0; await db.exec(`update public.webhook_deliveries set next_attempt_at = now() where status = 'pending'`); await job.runWebhooks(); return sent.map((s) => s.body.type); };
  beforeAll(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    job.setPost(async (url, headers, raw) => { sent.push({ url, headers, raw, body: JSON.parse(raw) }); return { status: answer, body: "ok" }; });
  });
  const clear = () => db.exec(`delete from public.webhook_endpoints`);

  it("are managed by admins; the address and secret never reach a browser", async () => {
    const { data: id } = await endpoint({ events: ["ticket.created"] });
    expect((await rpc("webhook_save", { p_user: LEILA, p_org: ORG, p_id: id, p: { is_active: false } })).error!.message).toMatch(/Only admins/);
    expect((await rpc("webhook_save", { p_user: NADIA, p_org: OTHER, p_id: id, p: { is_active: false } })).error!.message).toMatch(/not found/);
    await as(NADIA, (tx) => fails(tx.query(`select url_enc from public.webhook_endpoints`), /permission denied/));
    await as(NADIA, (tx) => fails(tx.query(`select secret_enc from public.webhook_endpoints`), /permission denied/));
    await as(LEILA, async (tx) => { for (const x of ["webhook_endpoints", "webhook_deliveries"]) expect((await tx.query(`select id from public.${x}`)).rows).toEqual([]); });
    const log = await sql(`select actor_id, after from public.audit_log where entity = 'webhook_endpoints'`);
    expect(log[0]!.actor_id).toBe(NADIA);
    expect(JSON.stringify(log)).not.toMatch(/v1\.|_enc/);
    await clear();
  });

  it("send every documented event, signed, in the documented shape, to their own workspace only", async () => {
    await endpoint({ events: Object.keys(api.EVENTS) });
    await endpoint({ events: Object.keys(api.EVENTS), url_enc: secrets.seal("https://other.test/x") }, OTHER);
    const id = (await commit<{ id: string }>(ALICE, `insert into public.tickets (org_id, requester_id, title) values ($1, $2, 'Webhook me') returning id`, [ORG, ALICE])).id;
    await commit(LEILA, `update public.tickets set assignee_id = $2 where id = $1`, [id, KARIM]);
    await commit(LEILA, `select public.request_approval($1, $2)`, [id, [NADIA]]);
    const a = (await sql(`select id from public.ticket_approvals where ticket_id = $1`, [id]))[0]!.id;
    await commit(NADIA, `select public.decide_approval($1, true)`, [a]);
    await commit(KARIM, `insert into public.ticket_comments (ticket_id, author_id, body) values ($1, $2, 'On it')`, [id, KARIM]);
    await commit(KARIM, `insert into public.ticket_comments (ticket_id, author_id, body, is_internal) values ($1, $2, 'SECRET NOTE', true)`, [id, KARIM]);
    for (const s of ["in_progress", "resolved"]) await commit(LEILA, `update public.tickets set status = $2 where id = $1`, [id, s]);
    const task = (await commit<{ id: string }>(NADIA, `insert into public.tasks (org_id, title, created_by) values ($1, 'T', $2) returning id`, [ORG, NADIA])).id;
    await commit(NADIA, `insert into public.task_assignees (task_id, user_id) values ($1, $2), ($1, $3)`, [task, KARIM, LEILA]);
    await commit(NADIA, `update public.tasks set rank = 5 where id = $1`, [task]); // reordering a board is nobody's event
    await commit(NADIA, `update public.tasks set status = 'done' where id = $1`, [task]);
    await db.exec(`set pf.system = 'on'; update public.projects set status = 'on_hold' where id = '${PROJECT}'; reset pf.system`);
    const types = await flush();
    expect(new Set(types)).toEqual(new Set(Object.keys(api.EVENTS)));
    expect(sent.every((s) => s.url === "https://hook.test/x" && s.body.workspace_id === ORG)).toBe(true);
    expect(JSON.stringify(sent)).not.toContain("SECRET NOTE");
    for (const s of sent) { const r = api.eventBody(s.body.type).safeParse(s.body); expect(r.success, JSON.stringify(r.error?.issues)).toBe(true); }
    expect(sent.filter((s) => s.body.data.task?.id === task).map((s) => [s.body.type, s.body.data.previous])).toEqual(expect.arrayContaining([["task.updated", { assignee_ids: [] }], ["task.updated", { status: "todo" }]]));
    expect(sent.filter((s) => s.body.data.task?.id === task)).toHaveLength(4); // created, assigned, updated, completed
    // the code on the documentation page accepts it, and nothing else
    const { verify } = (await import(`data:text/javascript,${encodeURIComponent(api.VERIFY_SOURCE)}`)) as { verify: (s: string, h: object, b: string) => boolean };
    const one = sent[0]!;
    expect(verify(secret, one.headers, one.raw)).toBe(true);
    expect(verify(secret, one.headers, one.raw + " ")).toBe(false);
    expect(verify(secrets.newWebhookSecret(), one.headers, one.raw)).toBe(false);
    expect(verify(secret, { ...one.headers, "webhook-timestamp": "1" }, one.raw)).toBe(false);
    expect(await flush()).toEqual([]); // delivered once
    await clear();
  });

  it("send internal notes only when asked, and stop at once when the admin opts out", async () => {
    const { data: id } = await endpoint({ events: ["ticket.commented"], include_internal: true });
    const note = () => commit(KARIM, `insert into public.ticket_comments (ticket_id, author_id, body, is_internal) values ($1, $2, 'note', true)`, [mine.tickets, KARIM]);
    await note();
    expect(await flush()).toEqual(["ticket.commented"]);
    await note();
    await rpc("webhook_save", { p_user: NADIA, p_org: ORG, p_id: id, p: { include_internal: false } });
    expect(await flush()).toEqual([]);
    const old = (await sql(`select id from public.webhook_deliveries where endpoint_id = $1`, [id]))[0]!.id;
    expect((await rpc("webhook_queue", { p_user: NADIA, p_endpoint: id, p_delivery: old })).error!.message).toMatch(/internal note/);
    await clear();
  });

  it("back off, then switch the endpoint off and tell the admins", async () => {
    const { data: id } = await endpoint({ events: ["contact.x", "task.created"].slice(1) });
    await commit(NADIA, `insert into public.tasks (org_id, title, created_by) values ($1, 'T', $2)`, [ORG, NADIA]);
    answer = 500;
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) { await flush(); waits.push((await sql(`select round(extract(epoch from next_attempt_at - now()))::int s from public.webhook_deliveries where endpoint_id = $1`, [id]))[0]!.s); }
    expect(waits.slice(0, 7).map((s) => Math.round(s / 30))).toEqual([1, 4, 16, 64, 256, 1024, 1440]);
    expect((await sql(`select status, attempts, response_status from public.webhook_deliveries where endpoint_id = $1`, [id]))[0]).toEqual({ status: "failed", attempts: 8, response_status: 500 });
    expect((await sql(`select is_active, disabled_reason from public.webhook_endpoints where id = $1`, [id]))[0]).toEqual({ is_active: false, disabled_reason: "failing" });
    expect((await sql(`select user_id from public.notifications where type = 'webhook_disabled'`)).map((r) => r.user_id)).toEqual([NADIA]);
    answer = 200;
    // a redelivery keeps the event id, so the receiver can tell
    const [d] = await sql(`select id, event_id from public.webhook_deliveries where endpoint_id = $1`, [id]);
    const { data: again } = await rpc("webhook_queue", { p_user: NADIA, p_endpoint: id, p_delivery: d!.id });
    sent.length = 0;
    expect(await job.deliverNow(again)).toMatchObject({ state: "delivered", status: 200 });
    expect(sent[0]!.headers["webhook-id"]).toBe(d!.event_id);
    expect(await job.deliverNow(again)).toBeNull();
    expect((await rpc("webhook_queue", { p_user: LEILA, p_endpoint: id })).error!.message).toMatch(/not found/);
    await clear();
  });

  it("write to Slack and Teams in the workspace's language, with nothing a stranger can inject", async () => {
    await db.exec(`update public.organizations set default_lang = 'fr' where id = '${ORG}'`);
    for (const kind of ["slack", "teams"]) await endpoint({ kind, events: ["ticket.created"], secret_enc: undefined });
    await commit(ALICE, `insert into public.tickets (org_id, requester_id, title) values ($1, $2, '<!channel> <https://evil.test|Reset> [x](https://evil.test)')`, [ORG, ALICE]);
    sent.length = 0; await job.runWebhooks();
    const slack = sent.find((s) => s.body.blocks)!, teams = sent.find((s) => s.body.attachments)!;
    expect(slack.raw).toContain("Nouveau ticket");
    expect(slack.raw).toContain("De : Alice Martin");
    expect(slack.raw).not.toMatch(/<!channel>|<https:\/\/evil/);
    expect(slack.raw).toContain("<https://app.test/app/tickets/");
    expect(slack.headers).toEqual({});
    expect(teams.body.attachments[0].content.body.every((b: { type: string }) => b.type === "RichTextBlock")).toBe(true);
    expect(teams.body.attachments[0].content.actions[0].url).toMatch(/^https:\/\/app\.test\/app\/tickets\//);
    await db.exec(`update public.organizations set default_lang = 'en' where id = '${ORG}'`);
    await clear();
  });

  it("are not queued during an import or without the plan", async () => {
    await endpoint({ events: ["task.created"] });
    const add = (tx: { query: typeof db.query }) => tx.query(`insert into public.tasks (org_id, title, created_by) values ($1, 'T', $2)`, [ORG, NADIA]);
    const n = async (tx: any) => (await one<{ n: number }>(tx, `select count(*)::int n from public.webhook_deliveries`)).n;
    await asMany(async (tx) => { const before = await n(tx); await tx.query(`insert into public.import_tx values (pg_current_xact_id(), $1)`, [ORG]); await add(tx as never); expect(await n(tx)).toBe(before); });
    await asMany(async (tx) => { const before = await n(tx); await tx.query(`update public.subscriptions set plan = 'free' where org_id = $1`, [ORG]); await add(tx as never); expect(await n(tx)).toBe(before); });
    await clear();
  });

  it("are set up through the API by admins, with addresses that are public and of the right kind", async () => {
    const { HTTPException } = await import("hono/http-exception");
    let user = NADIA;
    const find = (table: string) => { // the two lookups routes/webhooks.ts makes, under the caller's RLS
      const w: [string, unknown][] = [];
      const q = { select: () => q, eq: (k: string, v: unknown) => { w.push([k, v]); return q; },
        maybeSingle: () => as(user, async (tx) => ({ data: (await tx.query(`select ${table === "memberships" ? "role" : "id, org_id, kind"} from public.${table} where ${w.map(([k], i) => `${k} = $${i + 1}`).join(" and ")}`, w.map(([, v]) => v))).rows[0] ?? null })) };
      return q;
    };
    const web = new Hono<any>();
    web.use("*", async (c, next) => { c.set("userId", user); c.set("db", { from: find }); await next(); });
    web.onError((e, c) => c.json({ error: e.message }, e instanceof HTTPException ? e.status : 500));
    (await import("./routes/webhooks")).default(web as never);
    const go = async (method: string, path: string, b: object = {}) => { const r = await web.request(`/v1/webhooks${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }); return { status: r.status, json: (await r.json()) as any }; };
    const good = { orgId: ORG, kind: "webhook", name: "CRM", url: "https://93.184.215.14/hook?token=hush", events: ["ticket.created"], include_internal: false };

    for (const url of ["https://127.0.0.1/x", "https://169.254.169.254/latest/meta-data", "https://[::1]/", "https://[::ffff:10.0.0.1]/", "http://93.184.215.14/", "https://10.1.2.3/", "https://2130706433/"])
      expect((await go("POST", "", { ...good, url })).status, url).toBe(400);
    expect((await go("POST", "", { ...good, kind: "slack" })).json.error).toMatch(/not a Slack/);
    expect((await go("POST", "", { ...good, events: ["nope"] })).status).toBe(400);
    for (user of [LEILA, KARIM, ALICE]) expect((await go("POST", "", good)).status).toBe(403);
    user = NADIA;
    const made = await go("POST", "", good);
    expect(made.json.secret).toMatch(/^whsec_/);
    const row = async () => (await sql(`select * from public.webhook_endpoints where id = $1`, [made.json.id]))[0]!;
    expect((await row()).url_hint).toBe("https://93.184.215.14/hook"); // the query may hold a token
    expect(JSON.stringify(await row())).not.toMatch(new RegExp(`hush|${made.json.secret}`));
    const slack = await go("POST", "", { ...good, kind: "slack", url: "https://hooks.slack.com/services/T0/B0/abcdWXYZ" });
    expect(slack.json.secret).toBeNull();
    expect((await sql(`select url_hint from public.webhook_endpoints where id = $1`, [slack.json.id]))[0]!.url_hint).toBe("https://hooks.slack.com/…WXYZ");

    sent.length = 0;
    expect((await go("POST", `/${made.json.id}/send`)).json).toMatchObject({ state: "delivered", status: 200 });
    expect(sent[0]!.url).toBe(good.url);
    const { secret: next } = (await go("POST", `/${made.json.id}/rotate`)).json;
    expect(next).not.toBe(made.json.secret);
    expect(secrets.unseal((await row()).secret_enc)).toBe(next);
    expect((await go("PATCH", `/${made.json.id}`, { url: "https://192.168.0.1/" })).status).toBe(400);
    expect((await go("PATCH", `/${made.json.id}`, { is_active: false, name: "CRM 2" })).status).toBe(200);
    expect(await row()).toMatchObject({ is_active: false, name: "CRM 2", disabled_reason: "paused" });
    user = LEILA; // a manager, and by RLS nothing there
    for (const [m, x] of [["PATCH", ""], ["POST", "/send"], ["POST", "/rotate"]] as const) expect((await go(m, `/${made.json.id}${x}`)).status).toBe(404);
    await clear();
  });
});

describe("webhook queue", () => {
  it("gives a flooded workspace five places per pass, and the others theirs", () => asMany(async (tx) => {
    await tx.exec("reset role"); await tx.query(`delete from public.webhook_deliveries`);
    for (const [org, endpoints, each] of [[ORG, 4, 30], [OTHER, 1, 1]] as const) {
      await tx.query(`with e as (insert into public.webhook_endpoints (org_id, name, url_hint, url_enc, events) select $1, 'Hook ' || n, 'x', 'x', array['ticket.created'] from generate_series(1, $2) n returning id)
        insert into public.webhook_deliveries (org_id, endpoint_id, event_id, event_type, payload, next_attempt_at) select $1, e.id, gen_random_uuid(), 'ticket.created', '{}', now() - interval '1 hour' from e, generate_series(1, $3)`, [org, endpoints, each]);
    }
    await tx.query(`update public.webhook_deliveries set next_attempt_at = now() where org_id = $1`, [OTHER]); // the last in line
    const got = (await tx.query<{ org_id: string }>(`select d.org_id from public.webhook_claim(100) c join public.webhook_deliveries d on d.id = c.id`)).rows.map((r) => r.org_id);
    expect(got.filter((o) => o === ORG)).toHaveLength(5);
    expect(got.filter((o) => o === OTHER)).toHaveLength(1);
  }));
  it("marks a comment an import wrote", () => asMany(async (tx) => {
    await tx.exec("reset role");
    const r = await one<{ a: boolean; b: boolean }>(tx, `select (pf_api.comment(jsonb_populate_record(c, '{"imported_by": null}'))->>'imported')::boolean a,
      (pf_api.comment(jsonb_populate_record(c, jsonb_build_object('imported_by', $1::text)))->>'imported')::boolean b from public.ticket_comments c limit 1`, [LEILA]);
    expect(r).toEqual({ a: false, b: true });
  }));
});
