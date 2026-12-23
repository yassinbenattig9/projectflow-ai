import { Hono } from "hono";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Vars } from "./ctx";

// ctx validates env at import; the service-role client is replaced by a fake that answers consume_quota and table reads
const fake = vi.hoisted(() => {
  Object.assign(process.env, { SUPABASE_URL: "http://localhost:54321", SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
  return { rpc: { data: null as unknown, error: null as unknown }, calls: [] as unknown[], tables: {} as Record<string, unknown[]> };
});

/** A Supabase-shaped query: every chained call returns itself, awaiting it yields `rows` (first row after maybeSingle). */
const query = (rows: unknown[], single = false): unknown => new Proxy(() => {}, {
  get: (_, prop) => prop === "then"
    ? (ok: (v: unknown) => void) => ok({ data: single ? rows[0] ?? null : rows, error: null })
    : () => query(rows, single || prop === "maybeSingle" || prop === "single"),
});

vi.mock("./ctx.js", async (orig) => ({
  ...(await orig<typeof import("./ctx")>()),
  admin: {
    rpc: async (_fn: string, args: unknown) => { fake.calls.push(args); return fake.rpc; },
    from: (t: string) => query(fake.tables[t] ?? []),
    auth: { getUser: async () => ({ data: { user: { id: "10000000-0000-4000-a000-000000000001" } }, error: null }) },
  },
}));

let app: typeof import("../app").default;
let limits: typeof import("./limits");
let adminRoutes: typeof import("../routes/admin").default;
beforeAll(async () => {
  [app, limits, adminRoutes] = await Promise.all([import("../app").then((m) => m.default), import("./limits"), import("../routes/admin").then((m) => m.default)]);
});
beforeEach(() => { fake.calls.length = 0; fake.rpc = { data: null, error: null }; fake.tables = {}; });

const ORG = "00000000-0000-4000-a000-000000000001";
const triage = () => app.request("/ai/triage", { method: "POST", headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: "{}" });

describe("shared rate limits", () => {
  it("answers 429 with Retry-After and the original text when the minute window is spent", async () => {
    fake.rpc = { data: { allowed: false, reason: "window", retry_after_s: 42, remaining_day: 100 }, error: null };
    const res = await triage();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("42");
    expect(await res.json()).toEqual({ error: "Too many AI requests, try again in a minute", retryAfter: 42 });
    expect(fake.calls).toEqual([{ p_user: "10000000-0000-4000-a000-000000000001", p_kind: "ai", p_cost: 1 }]);
  });

  it("names the daily cap and the global budget", async () => {
    fake.rpc = { data: { allowed: false, reason: "day", retry_after_s: 3600, remaining_day: 0 }, error: null };
    await expect(limits.limit("copilot", "u")).rejects.toMatchObject({ status: 429, message: limits.DAY_LIMIT });
    fake.rpc = { data: { allowed: false, reason: "global", retry_after_s: 3600, remaining_day: 5 }, error: null };
    const res = await triage();
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: limits.GLOBAL_LIMIT, retryAfter: 3600 });
  });

  it("lets the request through when allowed, and when the database call fails (logged)", async () => {
    fake.rpc = { data: { allowed: true, reason: null, retry_after_s: 0, remaining_day: 3 }, error: null };
    await expect(limits.limit("email_check", ORG)).resolves.toBeUndefined();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fake.rpc = { data: null, error: { message: "connection refused" } };
    await expect(limits.limit("ai", "u")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe("GET /v1/admin/ai-usage", () => {
  const mini = (myRole: string) => {
    const a = new Hono<{ Variables: Vars }>();
    const members = [
      { role: myRole, user_id: "u1", profiles: { full_name: "Nadia Cherif" } },
      { role: "agent", user_id: "u2", profiles: { full_name: "Karim Haddad" } },
      { role: "agent", user_id: "u3", profiles: { full_name: "Idle" } },
    ];
    // like PostgREST, refuse an ambiguous profiles embed: memberships references profiles twice (user_id, manager_id)
    const db = { from: () => ({ select: (cols: string) => /(^|[\s,])profiles\(/.test(cols)
      ? Promise.resolve({ data: null, error: new Error("PGRST201: more than one relationship was found for 'memberships' and 'profiles'") })
      : query(members) }) };
    a.use("*", async (c, next) => { c.set("userId", "u1"); c.set("db", db as never); await next(); });
    a.onError((err, c) => c.json({ error: err.message }, (err as { status?: 403 }).status ?? 500));
    adminRoutes(a);
    return a;
  };

  it("shows today's usage per member and the global budget left, to admins", async () => {
    fake.tables = {
      quota_usage: [
        { kind: "ai", subject: "u2", used: 40 }, { kind: "copilot", subject: "u2", used: 3 }, { kind: "ai", subject: "u1", used: 2 },
        { kind: "ai", subject: "00000000-0000-0000-0000-000000000000", used: 1200 },
      ],
      quota_limits: [{ kind: "ai", per_day: 500, global_per_day: 20000 }, { kind: "copilot", per_day: 200, global_per_day: 5000 }],
    };
    const res = await mini("admin").request(`/v1/admin/ai-usage?orgId=${ORG}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.users).toEqual([
      { user_id: "u2", full_name: "Karim Haddad", ai: 40, copilot: 3 },
      { user_id: "u1", full_name: "Nadia Cherif", ai: 2, copilot: 0 },
    ]);
    expect(body.limits).toEqual([
      { kind: "ai", per_day: 500, global_per_day: 20000, global_used: 1200, global_remaining: 18800 },
      { kind: "copilot", per_day: 200, global_per_day: 5000, global_used: 0, global_remaining: 5000 },
    ]);
  });

  it("refuses managers and checks the org id", async () => {
    expect((await mini("manager").request(`/v1/admin/ai-usage?orgId=${ORG}`)).status).toBe(403);
    expect((await mini("admin").request(`/v1/admin/ai-usage?orgId=nope`)).status).toBe(400);
  });
});
