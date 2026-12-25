import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { isLead, role, type App } from "../lib/ctx.js";

/** Workspace admin. Sign-in emails and last activity live in auth.users: member_accounts() reads them for leads of the org. */
export default function routes(app: App) {
  app.get("/v1/admin/members", async (c) => {
    const orgId = z.string().uuid().safeParse(c.req.query("orgId"));
    if (!orgId.success) throw new HTTPException(400, { message: "orgId is required" });
    const db = c.get("db");
    if (!isLead(await role(db, orgId.data, c.get("userId")))) throw new HTTPException(403, { message: "Only managers and admins can see member accounts" });

    const { data: accounts, error } = await db.rpc("member_accounts", { p_org: orgId.data });
    if (error) throw error; // logged by onError; the client gets a generic message
    return c.json({ accounts });
  });
}
