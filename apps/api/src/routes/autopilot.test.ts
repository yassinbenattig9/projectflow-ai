import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Vars } from "../lib/ctx";

// the route writes runs with the service-role client: point it at a fake for these tests
const h = vi.hoisted(() => ({ admin: null as unknown as Record<string, unknown> }));
vi.mock("../lib/ctx.js", async (orig) => ({ ...(await orig<typeof import("../lib/ctx")>()), admin: new Proxy({}, { get: (_, p) => h.admin[p as string] }) }));

let route: typeof import("./autopilot");
beforeAll(async () => {
  // lib/ctx validates env and lib/ai picks its provider at import time
  Object.assign(process.env, { SUPABASE_URL: process.env.SUPABASE_URL ?? "http://localhost:54321", SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY ?? "x", SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY ?? "x", GROQ_API_KEY: "test" });
  route = await import("./autopilot");
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => { delete process.env.GROQ_API_KEY; });

const ORG = "00000000-0000-4000-a000-000000000001";
const USER = "10000000-0000-4000-a000-000000000002";
const TICKET = "20000000-0000-4000-a000-000000000042";
const ARTICLE = "50000000-0000-4000-a000-000000000001";
const PAST = "20000000-0000-4000-a000-000000000007";
const RUN = "60000000-0000-4000-a000-000000000001";

/** A Supabase-shaped client: every chain resolves to `fixtures[table]` (first row for single()), and writes are logged. */
function fakeDb(fixtures: Record<string, unknown[]>, log: string[] = []) {
  const chain = (table: string, single = false): unknown => new Proxy(() => {}, {
    get(_, prop) {
      if (prop === "then") {
        const rows = fixtures[table] ?? [];
        return (ok: (v: unknown) => void) => ok({ data: single ? rows[0] ?? null : rows, error: null });
      }
      return (...args: unknown[]) => {
        log.push(`${table}.${String(prop)}${["insert", "update"].includes(String(prop)) ? `:${JSON.stringify(args[0])}` : ""}`);
        return chain(table, single || prop === "single" || prop === "maybeSingle");
      };
    },
  });
  return {
    from: (table: string) => chain(table),
    rpc: (fn: string, args: unknown) => { log.push(`rpc.${fn}:${JSON.stringify(args)}`); return Promise.resolve({ data: fixtures[`rpc.${fn}`] ?? [], error: null }); },
  };
}

/** Stubs fetch with one queued Groq response per model call. */
function groq(...replies: ({ args: unknown } | { status: number })[]) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string }) => {
    calls.push(init.body);
    const r = replies.shift() ?? { status: 500 };
    if ("status" in r) return new Response(JSON.stringify({ error: { message: "boom" } }), { status: r.status });
    return new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { name: "resolution", arguments: JSON.stringify(r.args) } }] } }] }), { status: 200 });
  }));
  return calls;
}

const ticket = { id: TICKET, org_id: ORG, title: "VPN drops every hour", description: "The VPN disconnects every hour since Monday.", status: "assigned", requester_id: "r1", assignee_id: USER };
function setup(over: { role?: string; kb?: unknown[]; similar?: unknown[]; runs?: unknown[]; adminRuns?: unknown[]; settings?: unknown[] } = {}) {
  const log: string[] = [], adminLog: string[] = [];
  const db = fakeDb({
    memberships: [{ role: over.role ?? "agent" }], tickets: [ticket], ticket_comments: [{ id: "c1", body: "Still broken", author_id: "r1" }],
    kb_articles: [{ id: ARTICLE, body: "Turn off Wi-Fi power saving.", summary: "Stop hourly VPN drops." }],
    "rpc.kb_search": over.kb ?? [{ id: ARTICLE, slug: "vpn-drops", title: "VPN drops hourly", summary: "Stop hourly VPN drops.", audience: "everyone" }],
    "rpc.autopilot_similar": over.similar ?? [{ id: PAST, number: 7, title: "VPN cuts out", description: "Hourly drops", resolution: "Updated the client." }],
    autopilot_runs: over.runs ?? [{ id: RUN, ticket_id: TICKET, draft: "Saved draft", outcome: "drafted" }],
  }, log);
  h.admin = fakeDb({ autopilot_settings: over.settings ?? [], autopilot_runs: over.adminRuns ?? [{ id: RUN }] }, adminLog);
  const a = new Hono<{ Variables: Vars }>();
  a.use("*", async (c, next) => { c.set("userId", USER); c.set("db", db as never); await next(); });
  route.default(a);
  a.onError((err, c) => (err instanceof HTTPException ? c.json({ error: err.message }, err.status) : c.json({ error: String(err) }, 500)));
  const post = (path: string, body: unknown = {}) => a.request(path, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  const inserted = () => adminLog.filter((l) => l.startsWith("autopilot_runs.insert")).map((l) => JSON.parse(l.slice(l.indexOf(":") + 1)));
  return { post, log, adminLog, inserted };
}

describe("POST /ai/autopilot/:ticketId", () => {
  it("records a grounded draft and drops source ids the model invented", async () => {
    const calls = groq({ args: { reply: "Turn off Wi-Fi power saving on your laptop, then reconnect [A1] [A9].", confidence: 0.9, source_ids: ["A1", "T1", "A9", "kb:evil"] } });
    const s = setup();
    const res = await s.post(`/ai/autopilot/${TICKET}`);
    expect(res.status).toBe(200);
    const [run] = s.inserted();
    expect(run).toMatchObject({ ticket_id: TICKET, engine: "ai", confidence: 0.9, created_by: USER, draft: "Turn off Wi-Fi power saving on your laptop, then reconnect." });
    expect(run.sources).toEqual([{ kind: "article", id: ARTICLE, title: "VPN drops hourly", ref: "vpn-drops" }, { kind: "ticket", id: PAST, title: "VPN cuts out", ref: "7" }]);
    expect(JSON.parse(calls[0]!).messages[1].content).toMatch(/<untrusted source="ticket">[\s\S]*Still broken/); // the thread is fenced
  });

  it("caps the confidence of a reply that cites nothing we retrieved", async () => {
    groq({ args: { reply: "Reinstall the operating system and call the vendor.", confidence: 0.95, source_ids: ["Z1"] } });
    const s = setup();
    await s.post(`/ai/autopilot/${TICKET}`);
    expect(s.inserted()[0]).toMatchObject({ sources: [], confidence: 0.3 });
  });

  it("falls back to the best article with low confidence when the model fails", async () => {
    groq({ status: 500 }, { status: 500 });
    const s = setup();
    await s.post(`/ai/autopilot/${TICKET}`);
    const [run] = s.inserted();
    expect(run).toMatchObject({ engine: "fallback", confidence: 0.2, sources: [{ kind: "article", id: ARTICLE }] });
    expect(run.draft).toContain('"VPN drops hourly"');
    expect(run.draft).toMatch(/\/app\/kb\/vpn-drops/);
  });

  it("asks no model and records nothing when no source relates to the ticket", async () => {
    const calls = groq();
    const s = setup({ kb: [{ id: ARTICLE, slug: "x", title: "Staff only", summary: "", audience: "staff" }], similar: [] });
    expect(await (await s.post(`/ai/autopilot/${TICKET}`)).json()).toEqual({ run: null });
    expect(calls).toHaveLength(0);
    expect(s.inserted()).toEqual([]);
  });

  it("is forbidden to requesters", async () => {
    const calls = groq();
    const s = setup({ role: "requester" });
    expect((await s.post(`/ai/autopilot/${TICKET}`)).status).toBe(403);
    expect(calls).toHaveLength(0);
    expect(s.log.some((l) => l.startsWith("rpc."))).toBe(false);
  });

  it("refuses when the workspace turned autopilot off", async () => {
    const s = setup({ settings: [{ mode: "off", min_confidence: 0.8, updated_by: null }] });
    expect((await s.post(`/ai/autopilot/${TICKET}`)).status).toBe(409);
  });
});

describe("send and discard", () => {
  it("posts the edited draft as a public reply with the caller's own client", async () => {
    const s = setup();
    const res = await s.post(`/v1/autopilot/${RUN}/send`, { body: "Edited reply" });
    expect(res.status).toBe(200);
    expect(s.log).toContain(`ticket_comments.insert:${JSON.stringify({ ticket_id: TICKET, author_id: USER, body: "Edited reply", is_internal: false })}`);
    expect(s.adminLog.find((l) => l.startsWith("autopilot_runs.update"))).toMatch(/"outcome":"sent"/);
  });

  it("refuses a suggestion that was already handled", async () => {
    expect((await setup({ adminRuns: [] }).post(`/v1/autopilot/${RUN}/discard`)).status).toBe(409);
    expect((await setup({ runs: [] }).post(`/v1/autopilot/${RUN}/discard`)).status).toBe(404); // not visible: another org's, or a requester
  });
});

describe("formatting and language", () => {
  const raw = "Hi,\u202fthanks for the details. 1. Close Outlook completely. 2. Open Start\u202f→ Credential Manager. 3. Delete every entry that contains\u202fMicrosoftOffice,\u202foutlook or\u00a0ADAL (A1). Let us know if it persists.";
  const want = "Hi, thanks for the details.\n\n1. Close Outlook completely.\n2. Open Start → Credential Manager.\n3. Delete every entry that contains MicrosoftOffice, outlook or ADAL. Let us know if it persists.";

  it("keeps line breaks and plain spaces end to end, from the model to the stored run", async () => {
    groq({ args: { reply: raw, confidence: 0.9, source_ids: ["A1"] } });
    const s = setup();
    await s.post(`/ai/autopilot/${TICKET}`, { lang: "fr" });
    expect(s.inserted()[0].draft).toBe(want);
  });

  it("leaves a draft that already has one step per line alone", () => {
    const multi = "Bonjour,\n\n1. Fermez Outlook.\n2. Ouvrez le Gestionnaire d’identification.\n\nCordialement";
    expect(route.tidy(multi)).toBe(multi);
    expect(route.tidy("Use version 1. It works.")).toBe("Use version 1. It works.");
  });

  it("writes in the staff member's language when the web sends it", async () => {
    const calls = groq({ args: { reply: "Désactivez l’économie d’énergie du Wi-Fi.", confidence: 0.9, source_ids: ["A1"] } });
    await setup().post(`/ai/autopilot/${TICKET}`, { lang: "fr" });
    expect(JSON.parse(calls[0]!).messages[0].content).toContain("Write the reply in French.");
    groq({ status: 500 }, { status: 500 });
    const s = setup();
    await s.post(`/ai/autopilot/${TICKET}`, { lang: "fr" });
    expect(s.inserted()[0].draft).toMatch(/^Bonjour,/); // the fallback too, though the ticket is in English
  });
});

describe("helpers", () => {
  it("guesses the requester's language", () => {
    expect(route.guessLang("Bonjour, mon VPN ne marche plus depuis lundi")).toBe("fr");
    expect(route.guessLang("My VPN is not working since Monday")).toBe("en");
  });
  it("keeps only known source keys", () => {
    expect(route.checkSources("Do this (A1, T2). Then that.", ["a1", "T2", "T3"], ["A1", "T2"])).toEqual({ text: "Do this. Then that.", valid: ["A1", "T2"], rejected: ["T3"] });
  });
});
