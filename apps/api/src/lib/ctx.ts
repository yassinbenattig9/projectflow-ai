import { createClient, type SupabaseClient } from "@supabase/supabase-js";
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
