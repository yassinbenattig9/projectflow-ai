import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Vars } from "../lib/ctx";

const h = vi.hoisted(() => ({ admin: null as unknown as Record<string, unknown> }));
vi.mock("../lib/ctx.js", async (orig) => ({ ...(await orig<typeof import("../lib/ctx")>()), admin: new Proxy({}, { get: (_, p) => h.admin[p as string] }) }));

let route: typeof import("./portal");
beforeAll(async () => {
  Object.assign(process.env, { SUPABASE_URL: process.env.SUPABASE_URL ?? "http://localhost:54321", SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY ?? "x", SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY ?? "x" });
  route = await import("./portal");
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-24T12:00:00Z")); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const ORG = "00000000-0000-4000-a000-000000000001", T = "20000000-0000-4000-a000-000000000042";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]);
const FILE = `${ORG}/inbox/30000000-0000-4000-a000-000000000001/file`;
function setup(over: { info?: object | null; rpc?: Record<string, { data?: unknown; error?: unknown }>; deny?: RegExp; bytes?: Uint8Array; type?: string; size?: number } = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [], moved: string[][] = [];
  h.admin = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === "portal_allow") return { data: !over.deny?.test(String(args.p_key)), error: null };
      if (fn === "portal_info") return { data: over.info === undefined ? { org_id: ORG, name: "Acme", domains: ["www.acme.com", "localhost:5173"] } : over.info, error: null };
      return { data: null, error: null, ...over.rpc?.[fn] };
    },
    storage: { from: () => ({
      info: async () => ({ data: { size: over.size ?? 6, contentType: over.type ?? "image/png" } }),
      download: async () => ({ data: new Blob([(over.bytes ?? PNG) as BlobPart]) }),
      move: async (a: string, b: string) => { moved.push([a, b]); return { error: null }; },
    }) },
  };
  const a = new Hono<{ Variables: Vars }>();
  route.default(a);
  a.onError((e, c) => (e instanceof HTTPException ? c.json({ error: e.message }, e.status) : c.json({ error: "Internal error" }, 500)));
  const post = (path: string, body: unknown) => a.request(`/portal/acme/${path}`, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", Authorization: "Bearer key" } });
  const ran = (fn: string) => calls.filter((c) => c.fn === fn);
  return { a, post, calls, ran, moved };
}
const form = (over: object = {}) => ({ email: " Eve@Client.test ", name: "Eve", title: "Broken cup", body: "It broke", form: route.formKey("acme", Date.now() - 10_000), ...over });

describe("a new request", () => {
  it("answers the same for a known, new or blocked address and gives no reference away", async () => {
    const a = await (await setup({ rpc: { portal_submit: { data: T } } }).post("requests", form())).text();
    const blocked = setup();
    expect(await (await blocked.post("requests", form())).text()).toBe(a);
    expect(a).not.toContain(T);
    expect(blocked.ran("portal_submit")[0]!.args).toMatchObject({ p_email: "eve@client.test", p_source: "portal" });
  });

  it("drops bots and refuses forged, stale and instant forms", async () => {
    const bot = setup();
    expect((await bot.post("requests", form({ website: "http://spam" }))).status).toBe(200);
    expect(bot.ran("portal_submit")).toHaveLength(0);
    for (const key of ["", `${Date.now() - 10_000}.beef`, route.formKey("other", Date.now() - 10_000), route.formKey("acme", Date.now() - 2 * 86_400_000), route.formKey("acme")]) {
      const s = setup();
      expect((await s.post("requests", form({ form: key }))).status, key).toBe(400);
      expect(s.ran("portal_submit")).toHaveLength(0);
    }
  });

  it("lets an address in once more when others used up the workspace's cap", async () => {
    const s = setup({ deny: /^submit:org/ });
    expect((await s.post("requests", form())).status).toBe(200);
    expect(s.ran("portal_submit")).toHaveLength(1);
  });

  it("stops at the rate limits, without storing an address or email in clear", async () => {
    for (const deny of [/^submit:ip/, /^submit(-over)?:org/, /^submit(-first:ip|:org)/, /^submit:email/]) {
      const s = setup({ deny });
      expect((await s.post("requests", form())).status).toBe(429);
      expect(s.ran("portal_submit")).toHaveLength(0);
      expect(JSON.stringify(s.ran("portal_allow"))).not.toMatch(/eve@/i);
    }
    const down = setup({ rpc: {} });
    (h.admin as { rpc: unknown }).rpc = async () => ({ data: null, error: { message: "db down" } });
    expect((await down.post("requests", form())).status).toBe(500); // fails closed
  });

  it("accepts only files that are ours, small and what they claim", async () => {
    const files = [{ path: FILE, name: "cup.png" }];
    const good = setup({ rpc: { portal_submit: { data: T } } });
    expect((await good.post("requests", form({ files }))).status).toBe(200);
    expect(good.moved[0]).toEqual([FILE, expect.stringMatching(new RegExp(`^${ORG}/ticket/${T}/[0-9a-f-]{36}-file\\.png$`))]);
    const bad: [object, Parameters<typeof setup>[0]][] = [
      [{ files }, { bytes: new TextEncoder().encode("<script>") }], [{ files }, { type: "text/html" }], [{ files }, { size: route.MAX_FILE + 1 }],
      [{ files: [{ path: FILE, name: "cup.svg" }] }, {}], [{ files: [{ path: `${ORG}/ticket/${T}/secret.png`, name: "a.png" }] }, {}],
      [{ files: [{ path: FILE.replace("0001/inbox", "0002/inbox"), name: "a.png" }] }, {}], [{ files: [files[0], files[0]] }, {}],
    ];
    for (const [body, over] of bad) {
      const s = setup(over);
      expect((await s.post("requests", form(body))).status, JSON.stringify([body, over])).toBe(400);
      expect(s.ran("portal_submit")).toHaveLength(0);
    }
  });
});

describe("links and secret-link pages", () => {
  it("says the same whether or not the mail limit for the address was reached", async () => {
    const b = setup({ deny: /^link:email/ });
    const rb = await b.post("link", { email: "eve@client.test" });
    expect([rb.status, await rb.json(), b.ran("portal_send_link").length]).toEqual([200, { ok: true }, 0]);
  });
  it("maps a dead link to 401, a rule to 400, and hides everything else", async () => {
    const get = async (error: object) => { const r = await setup({ rpc: { portal_tickets: { error } } }).a.request("/portal/acme/requests"); return [r.status, ((await r.json()) as { error: string }).error]; };
    expect(await get({ code: "28000", message: "dead" })).toEqual([401, "dead"]);
    expect(await get({ code: "P0001", message: "rule" })).toEqual([400, "rule"]);
    expect(await get({ code: "42P01", message: "relation secret" })).toEqual([500, "Internal error"]);
  });
  it("checks the ticket is theirs before looking at files", async () => {
    const s = setup({ rpc: { portal_ticket: { error: { code: "P0001", message: "no" } } } });
    expect((await s.post(`requests/${T}/reply`, { body: "hi", files: [{ path: FILE, name: "a.png" }] })).status).toBe(400);
    expect(s.moved).toEqual([]);
  });
});

describe("the page and the widget frame", () => {
  it("keeps the workspace id and the allowed sites private", async () => {
    const j = await (await setup().a.request("/portal/acme")).text();
    expect(j).toContain("Acme");
    expect(j).not.toMatch(new RegExp(`${ORG}|acme.com`));
    expect((await setup({ info: null }).a.request("/portal/acme")).status).toBe(404);
  });
  it("limits every address except the widget page, whose visitors share the web host's", async () => {
    const s = setup({ deny: /^any:/ });
    for (const p of ["", "/articles/embed", "/requests/embed", "/files/embed"]) expect((await s.a.request(`/portal/acme${p}`)).status, p).toBe(429);
    vi.stubGlobal("fetch", async () => new Response("<html></html>"));
    expect((await s.a.request("/portal/acme/embed")).status).not.toBe(429);
  });

  it("lets only the listed sites frame it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>")));
    const csp = async (info?: object | null) => (await setup({ info }).a.request("/portal/acme/embed")).headers.get("Content-Security-Policy");
    expect(await csp()).toMatch(/^frame-ancestors https:\/\/www\.acme\.com http:\/\/localhost:5173;/);
    expect(await csp({ org_id: ORG, domains: [] })).toMatch(/^frame-ancestors 'none';/);
    expect(await csp(null)).toMatch(/^frame-ancestors 'none';/);
  });
  it("trusts x-real-ip only on Vercel and groups IPv6 by /64", () => {
    const c = (header: string, socket: string) => ({ req: { header: () => header }, env: { incoming: { socket: { remoteAddress: socket } } } });
    expect(route.clientIp(c("1.1.1.1", "9.9.9.9"))).toBe("9.9.9.9");
    vi.stubEnv("VERCEL", "1");
    expect(route.clientIp(c("1.1.1.1", "9.9.9.9"))).toBe("1.1.1.1");
    expect(route.clientIp(c("2001:db8::1", ""))).toBe(route.clientIp(c("2001:db8:0:0:ffff::2", "")));
    vi.unstubAllEnvs();
  });
});
