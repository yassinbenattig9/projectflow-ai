import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";

/** Shared by server.ts and every module in src/routes: config, the service-role client, auth helpers. */
export const env = z
  .object({
    SUPABASE_URL: z.string().url(),
    SUPABASE_ANON_KEY: z.string().min(1),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
    PORT: z.coerce.number().default(8787),
    WEB_ORIGIN: z.string().default("http://localhost:5173"),
  })
  .parse(process.env);

/** Bypasses RLS: use only after checking the caller may do what you are about to do. */
export const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

/** `userId` is the verified caller; `db` is a client bound to their JWT, so RLS applies to it. */
export type Vars = { userId: string; db: SupabaseClient };
export type App = Hono<{ Variables: Vars }>;

export const body = async <T>(c: { req: { json: () => Promise<unknown> } }, schema: z.ZodType<T>): Promise<T> => {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HTTPException(400, { message: parsed.error.issues[0]?.message ?? "Invalid body" });
  return parsed.data;
};

export async function role(db: SupabaseClient, orgId: string, userId: string) {
  const { data } = await db.from("memberships").select("role").eq("org_id", orgId).eq("user_id", userId).maybeSingle();
  return (data?.role as string | undefined) ?? null;
}
export const isStaff = (r: string | null) => r === "agent" || r === "manager" || r === "admin";
export const isLead = (r: string | null) => r === "manager" || r === "admin";

/**
 * "Is it really you?" for what can't be undone: the token (already verified by the /v1 guard) must come from a sign-in of the last
 * 10 minutes, with the second factor when the account has one. A stolen or forgotten open session is not enough. `user` from the auth admin API.
 */
export function recentSignIn(c: { req: { header: (n: string) => string | undefined } }, user: Pick<User, "factors">) {
  const payload = (c.req.header("Authorization") ?? "").replace(/^Bearer /, "").split(".")[1] ?? "";
  let claims: { aal?: string; amr?: { method?: string; timestamp?: number }[] } = {};
  try { claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as typeof claims ?? {}; } catch { /* no claims: refused below */ }
  const last = Math.max(0, ...(Array.isArray(claims.amr) ? claims.amr : []).map((a) => Number(a?.timestamp) || 0));
  const twoFactor = user.factors?.some((f) => f.status === "verified") && claims.aal !== "aal2";
  if (twoFactor || Date.now() / 1000 - last > 600) throw new HTTPException(403, { message: "Confirm it's you: sign in again, then retry within 10 minutes" });
}
