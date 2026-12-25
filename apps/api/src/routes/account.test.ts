import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Vars } from "../lib/ctx";

const h = vi.hoisted(() => ({ admin: null as unknown as Record<string, unknown> }));
vi.mock("../lib/ctx.js", async (orig) => ({ ...(await orig<typeof import("../lib/ctx")>()), admin: new Proxy({}, { get: (_, p) => h.admin[p as string] }) }));

let route: typeof import("./account");
beforeAll(async () => {
  Object.assign(process.env, { SUPABASE_URL: "http://localhost:54321", SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
  route = await import("./account");
});

async function del(claims: unknown, factors: { status: string }[] = []) {
  const erased: string[] = [];
  h.admin = {
    auth: { admin: { getUserById: async () => ({ data: { user: { email: "eve@client.test", factors } }, error: null }), updateUserById: async () => ({ error: null }) } },
    rpc: async (fn: string) => { erased.push(fn); return { error: null }; },
  };
  const a = new Hono<{ Variables: Vars }>();
  a.use("*", async (c, next) => { c.set("userId", "u1"); await next(); });
  route.default(a);
  a.onError((e, c) => c.json({ error: e.message }, e instanceof HTTPException ? e.status : 500));
  const token = `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
  const res = await a.request("/v1/account", { method: "DELETE", body: JSON.stringify({ email: "eve@client.test" }), headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` } });
  return { status: res.status, erased };
}

describe("DELETE /v1/account", () => {
  const ago = (s: number) => Math.floor(Date.now() / 1000) - s;
  it("needs a sign-in of the last ten minutes, not just an open session", async () => {
    expect(await del({ amr: [{ method: "password", timestamp: ago(60) }] })).toEqual({ status: 200, erased: ["erase_account"] });
    for (const claims of [{ amr: [{ method: "password", timestamp: ago(3600) }], iat: ago(5) }, { amr: ["password"] }, {}, null]) expect(await del(claims)).toEqual({ status: 403, erased: [] });
  });
  it("needs the second factor of an account that has one", async () => {
    const amr = [{ method: "password", timestamp: ago(60) }];
    expect((await del({ amr, aal: "aal1" }, [{ status: "verified" }])).status).toBe(403);
    expect((await del({ amr, aal: "aal1" }, [{ status: "unverified" }])).status).toBe(200);
    expect((await del({ amr, aal: "aal2" }, [{ status: "verified" }])).status).toBe(200);
  });
});
