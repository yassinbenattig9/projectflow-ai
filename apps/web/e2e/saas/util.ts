// Shared by the SaaS specs: LOCAL stack only. Every spec builds its own users and workspaces, so they can run in parallel.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, type Page } from "@playwright/test";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runId } from "../helpers";

export { runId };

// playwright runs from apps/web
const envFile = (path: string) => Object.fromEntries(
  readFileSync(resolve(process.cwd(), path), "utf8").split("\n").flatMap((l) => {
    const m = l.match(/^([A-Z_]+)=(.*)$/);
    return m ? [[m[1]!, m[2]!.replace(/^["']|["']$/g, "")] as const] : [];
  }));
const api = envFile("../api/.env.localstack");
export const API = process.env.E2E_API_URL ?? "http://localhost:8788";
export const WEB = process.env.E2E_BASE_URL ?? "http://localhost:5174";
const SUPABASE = api.SUPABASE_URL!;
for (const u of [SUPABASE, api.SUPABASE_URL!, API, WEB]) {
  if (!["127.0.0.1", "localhost"].includes(new URL(u).hostname)) throw new Error(`refusing to run against ${new URL(u).hostname}`);
}

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
/** Service role: for seeding and for reading what only the server may see (mail_outbox). */
export const service = createClient(SUPABASE, api.SUPABASE_SERVICE_ROLE_KEY!, opts);

// Supabase's auth answers carry null fields next to an error, so the data type is taken from the whole response
export const ok = async <R extends { data: unknown; error: { message: string } | null }>(r: PromiseLike<R>) => {
  const { data, error } = await r;
  if (error) throw new Error(error.message);
  return data as Extract<R, { error: null }>["data"];
};

export interface User { id: string; email: string; password: string; name: string; db: SupabaseClient; session: unknown }
/** A confirmed account, signed in once (local auth allows only 30 sign-ins per 5 minutes: reuse it). */
export async function newUser(name: string): Promise<User> {
  const email = `e2e-${runId()}@example.test`, password = `pw-${runId()}-${runId()}`;
  const { user } = await ok(service.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } }));
  const db = createClient(SUPABASE, api.SUPABASE_ANON_KEY!, opts);
  const { session } = await ok(db.auth.signInWithPassword({ email, password }));
  return { id: user!.id, email, password, name, db, session };
}

export interface Workspace { orgId: string; name: string; admin: User }
export async function newWorkspace(admin?: User, name = `WS ${runId()}`): Promise<Workspace> {
  admin ??= await newUser("Ada Admin");
  const orgId = await ok(admin.db.rpc("create_workspace", { p_name: name, p_time_zone: "Europe/Paris", p_template: "it", p_lang: "en" })) as string;
  return { orgId, name, admin };
}
export async function addMember(ws: Workspace, role: "admin" | "manager" | "agent" | "requester", name = `${role} ${runId()}`) {
  const u = await newUser(name);
  await ok(service.from("memberships").insert({ org_id: ws.orgId, user_id: u.id, role }));
  return u;
}

/** Puts the user's session in the browser and opens `to`. */
export async function open(page: Page, user: User, to = "/app") {
  await page.goto("/favicon.svg"); // same origin, no app code to race with
  await page.evaluate(([s]) => { localStorage.clear(); localStorage.setItem("sb-127-auth-token", s!); }, [JSON.stringify(user.session)]);
  await page.goto(to);
}

/** Collects console errors and failed requests. `allow` matches intended refusals ("403 …/path"). */
export function watch(page: Page, allow: RegExp[] = []) {
  const problems: string[] = [];
  const add = (p: string) => { if (!allow.some((a) => a.test(p))) problems.push(p); };
  page.on("pageerror", (e) => add(`pageerror ${e.message}`));
  // "Failed to load resource" repeats what the response listener already says, without the address
  page.on("console", (m) => { if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) add(`console ${m.text()}`); });
  page.on("response", (r) => { if (r.status() >= 400) add(`${r.status()} ${r.request().method()} ${r.url()}`); });
  page.on("requestfailed", (r) => { if (r.failure()?.errorText !== "net::ERR_ABORTED") add(`failed ${r.url()} ${r.failure()?.errorText}`); });
  return problems;
}
export const settled = async (page: Page) => {
  await page.waitForLoadState("networkidle");
  await expect(page.locator(".skeleton")).toHaveCount(0);
};
/** RFC 6238: HMAC-SHA1 of the 30 second counter, six digits. */
export function totp(secret: string, at = Date.now()) {
  const bits = [...secret.replace(/[\s=]/g, "")].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest(), o = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
