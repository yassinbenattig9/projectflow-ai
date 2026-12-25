import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { deliverNow } from "../jobs/webhooks.js";
import { canSeal, newWebhookSecret, seal } from "../lib/apikeys.js";
import { chatHostOk } from "../lib/chat.js";
import { admin, body, type App, type Vars } from "../lib/ctx.js";
import { EVENTS } from "../lib/openapi.js";
import { BlockedUrl, checkUrl, publicAddresses } from "../lib/ssrf.js";

/** Settings > Webhooks: what needs the sealing key or an outgoing request. Who may do it is decided in Postgres (webhook_save, webhook_queue). */

type Kind = "webhook" | "slack" | "teams";
const fields = {
  name: z.string().trim().min(2).max(60), url: z.string().trim().min(1).max(2000),
  events: z.array(z.string().refine((e) => e in EVENTS)).min(1).max(20), include_internal: z.boolean(),
};

const must = <T>({ data, error }: { data: T; error: { code?: string; message: string } | null }) => {
  if (error?.code === "P0001") throw new HTTPException(403, { message: error.message }); // written for people, translated by the web app
  if (error) throw new Error(error.message);
  return data;
};

async function address(kind: Kind, raw: string) {
  try {
    const u = checkUrl(raw);
    if (kind === "slack" && !chatHostOk(kind, u)) throw new HTTPException(400, { message: "This is not a Slack webhook address. It starts with https://hooks.slack.com/services/" });
    if (kind === "teams" && !chatHostOk(kind, u)) throw new HTTPException(400, { message: "This is not a Microsoft Teams webhook address. Copy it from the workflow in Teams." });
    await publicAddresses(u);
    // the path of a chat address is the secret: show the host and the last characters
    return { url_enc: seal(u.href), url_hint: kind === "webhook" ? `${u.origin}${u.pathname}`.slice(0, 200) : `${u.origin}/…${u.href.slice(-4)}` };
  } catch (e) {
    if (e instanceof BlockedUrl) throw new HTTPException(400, { message: e.message });
    throw e;
  }
}

export default (app: App) => {
  /** The endpoint as its admin sees it: RLS hides everybody else's. */
  const own = async (c: Context<{ Variables: Vars }>) => {
    const id = z.guid().safeParse(c.req.param("id"));
    const { data } = id.success ? await c.get("db").from("webhook_endpoints").select("id, org_id, kind").eq("id", id.data).maybeSingle() : { data: null };
    if (!data) throw new HTTPException(404, { message: "Webhook not found" });
    return data as { id: string; org_id: string; kind: Kind };
  };
  const save = async (user: string, org: string, id: string | null, p: object) =>
    must(await admin.rpc("webhook_save", { p_user: user, p_org: org, p_id: id, p })) as string;
  const sealed = () => {
    if (!canSeal()) throw new HTTPException(409, { message: "Webhooks are not set up on this server yet: WEBHOOK_SECRET_KEY is missing" });
  };

  app.post("/v1/webhooks", async (c) => {
    const { orgId, url, ...p } = await body(c, z.object({ orgId: z.guid(), kind: z.enum(["webhook", "slack", "teams"]), ...fields }));
    // before any DNS lookup: only an admin of that workspace gets us to resolve a name
    const { data: me } = await c.get("db").from("memberships").select("role").eq("org_id", orgId).eq("user_id", c.get("userId")).maybeSingle();
    if (me?.role !== "admin") throw new HTTPException(403, { message: "Only admins can manage webhooks" });
    sealed();
    const secret = p.kind === "webhook" ? newWebhookSecret() : null;
    const id = await save(c.get("userId"), orgId, null, { ...p, ...(await address(p.kind, url)), ...(secret && { secret_enc: seal(secret) }) });
    return c.json({ id, secret });
  });

  app.patch("/v1/webhooks/:id", async (c) => {
    const e = await own(c);
    const { url, ...p } = await body(c, z.object({ ...fields, is_active: z.boolean() }).partial());
    if (url) sealed();
    await save(c.get("userId"), e.org_id, e.id, { ...p, ...(url && (await address(e.kind, url))) });
    return c.json({ ok: true });
  });

  app.post("/v1/webhooks/:id/rotate", async (c) => {
    const e = await own(c);
    if (e.kind !== "webhook") throw new HTTPException(400, { message: "Only plain webhooks have a signing secret" });
    sealed();
    const secret = newWebhookSecret();
    await save(c.get("userId"), e.org_id, e.id, { secret_enc: seal(secret) });
    return c.json({ secret });
  });

  // {delivery}: send that one again. Without it: a test message.
  app.post("/v1/webhooks/:id/send", async (c) => {
    const e = await own(c);
    const { delivery } = await body(c, z.object({ delivery: z.guid().optional() }));
    const id = must(await admin.rpc("webhook_queue", { p_user: c.get("userId"), p_endpoint: e.id, p_delivery: delivery ?? null })) as string;
    return c.json((await deliverNow(id)) ?? { id, state: "pending", status: null, error: null });
  });
};
