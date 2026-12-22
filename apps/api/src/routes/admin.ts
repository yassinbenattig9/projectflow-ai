import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { admin, isLead, role, type App } from "../lib/ctx.js";

/** Workspace admin: sign-in emails and last activity live in auth.users, which only the service role can read. */
export default function routes(app: App) {
  app.get("/v1/admin/members", async (c) => {
    const orgId = z.string().uuid().safeParse(c.req.query("orgId"));
    if (!orgId.success) throw new HTTPException(400, { message: "orgId is required" });
    const db = c.get("db");
    if (!isLead(await role(db, orgId.data, c.get("userId")))) throw new HTTPException(403, { message: "Only managers and admins can see member accounts" });

    const { data: members, error } = await db.from("memberships").select("user_id").eq("org_id", orgId.data);
    if (error) throw error; // logged by onError; the client gets a generic message
    // shortcut: one auth lookup per member; switch to a paged listUsers() past a few hundred members.
    const accounts = await Promise.all((members ?? []).map(async (m) => {
      const { data } = await admin.auth.admin.getUserById(m.user_id as string);
      return { user_id: m.user_id as string, email: data.user?.email ?? null, last_sign_in_at: data.user?.last_sign_in_at ?? null };
    }));
    return c.json({ accounts });
  });
}
