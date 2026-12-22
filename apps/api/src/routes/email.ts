import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { checkOrg } from "../jobs/email-intake.js";
import { type App, type Vars, body, isLead, role } from "../lib/ctx.js";
import { mailConfig } from "../lib/email.js";

const lastCheck = new Map<string, number>();

/** Email intake: is a mail MCP server configured, and "Check now" for leads. Settings and decisions go through RLS from the web. */
export default (app: App) => {
  const lead = async (c: Context<{ Variables: Vars }>, orgId: string) => {
    if (!isLead(await role(c.get("db"), orgId, c.get("userId")))) throw new HTTPException(403, { message: "Managers and admins only" });
  };

  app.get("/v1/email/status", async (c) => {
    const orgId = z.string().uuid().safeParse(c.req.query("orgId"));
    if (!orgId.success) throw new HTTPException(400, { message: "orgId is required" });
    await lead(c, orgId.data);
    const cfg = mailConfig();
    return c.json({ configured: !!cfg, transport: cfg ? (cfg.url ? "http" : "stdio") : null });
  });

  app.post("/v1/email/check", async (c) => {
    const { orgId } = await body(c, z.object({ orgId: z.string().uuid() }));
    await lead(c, orgId);
    if (!mailConfig()) throw new HTTPException(409, { message: "No mail server is configured" });
    // shortcut: in-memory, per process, like the AI rate limit
    if (Date.now() - (lastCheck.get(orgId) ?? 0) < 30_000) throw new HTTPException(429, { message: "Checked less than 30 seconds ago, try again shortly" });
    lastCheck.set(orgId, Date.now());
    const r = await checkOrg(orgId);
    if (!r) throw new HTTPException(409, { message: "Turn email intake on first, or wait for the check in progress" });
    return c.json(r);
  });
};
