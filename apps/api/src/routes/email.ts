import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { checkOrg } from "../jobs/email-intake.js";
import { type App, type Vars, body, isLead, role } from "../lib/ctx.js";
import { mailConfigs } from "../lib/email.js";
import { limit } from "../lib/limits.js";

/** Email intake: is a mail MCP server configured, and "Check now" for leads. Settings and decisions go through RLS from the web. */
export default (app: App) => {
  const lead = async (c: Context<{ Variables: Vars }>, orgId: string) => {
    if (!isLead(await role(c.get("db"), orgId, c.get("userId")))) throw new HTTPException(403, { message: "Managers and admins only" });
  };

  app.get("/v1/email/status", async (c) => {
    const orgId = z.string().uuid().safeParse(c.req.query("orgId"));
    if (!orgId.success) throw new HTTPException(400, { message: "orgId is required" });
    await lead(c, orgId.data);
    const cfgs = mailConfigs();
    return c.json({
      configured: cfgs.length > 0, transport: cfgs[0] ? (cfgs[0].url ? "http" : "stdio") : null,
      sources: cfgs.map((x) => ({ name: x.name ?? "default", transport: x.url ? "http" : "stdio", sends: !!x.sendTool })),
    });
  });

  app.post("/v1/email/check", async (c) => {
    const { orgId } = await body(c, z.object({ orgId: z.string().uuid() }));
    await lead(c, orgId);
    if (!mailConfigs().length) throw new HTTPException(409, { message: "No mail server is configured" });
    await limit("email_check", orgId); // once per 30 s per organization, shared by every instance
    const r = await checkOrg(orgId);
    if (!r) throw new HTTPException(409, { message: "Turn email intake on first, or wait for the check in progress" });
    return c.json(r);
  });
};
