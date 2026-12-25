import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// ctx validates env at import; the service-role client is replaced by a fake that answers consume_quota and table reads
const fake = vi.hoisted(() => {
  Object.assign(process.env, { SUPABASE_URL: "http://localhost:54321", SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
  return { rpc: { data: null as unknown, error: null as unknown }, calls: [] as unknown[] };
});

vi.mock("./ctx.js", async (orig) => ({
  ...(await orig<typeof import("./ctx")>()),
  admin: {
    rpc: async (_fn: string, args: unknown) => { fake.calls.push(args); return fake.rpc; },
  },
}));

let limits: typeof import("./limits");
beforeAll(async () => { limits = await import("./limits"); });
beforeEach(() => { fake.calls.length = 0; fake.rpc = { data: null, error: null }; });

const ORG = "00000000-0000-4000-a000-000000000001", USER = "10000000-0000-4000-a000-000000000001";
const refuse = (reason: string, retry_after_s = 3600) => { fake.rpc = { data: { allowed: false, reason, retry_after_s, remaining_day: 0 }, error: null }; };

describe("shared rate limits", () => {
  it("answers 429 with Retry-After and the original text when the minute window is spent", async () => {
    refuse("window", 42);
    const e = await limits.limit("ai", USER, ORG).catch((x) => x);
    expect(e.status).toBe(429);
    expect(e.getResponse().headers.get("Retry-After")).toBe("42");
    expect(await e.getResponse().json()).toEqual({ error: "Too many AI requests, try again in a minute", retryAfter: 42 });
    expect(fake.calls).toEqual([{ p_user: USER, p_kind: "ai", p_org: ORG }]);
  });

  it("says which limit was reached, and refuses someone else's workspace", async () => {
    for (const [reason, message] of [["day", limits.DAY_LIMIT], ["global", limits.GLOBAL_LIMIT], ["org_day", limits.ORG_DAY_LIMIT], ["org_month", limits.ORG_MONTH_LIMIT]] as const) {
      refuse(reason);
      await expect(limits.limit("copilot", USER, ORG)).rejects.toMatchObject({ status: 429, message });
    }
    refuse("org");
    await expect(limits.limit("ai", USER, ORG)).rejects.toMatchObject({ status: 403 });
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
