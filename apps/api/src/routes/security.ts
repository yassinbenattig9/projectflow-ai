import { Resolver } from "node:dns/promises";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { admin, type App } from "../lib/ctx.js";

const PREFIX = "projectflow-verify=";
/** True when the TXT record holds the workspace's token. A record may come in several chunks; other records are ignored. */
export async function hasProof(domain: string, token: string, resolve: (name: string) => Promise<string[][]>) {
  try {
    return (await resolve(`_projectflow.${domain}`)).some((chunks) => chunks.join("").trim() === PREFIX + token);
  } catch (e) {
    if (["ENOTFOUND", "ENODATA"].includes((e as { code?: string }).code ?? "")) return false;
    throw e;
  }
}

export default function routes(app: App) {
  app.post("/v1/security/domains/:id/verify", async (c) => {
    const id = z.string().uuid().safeParse(c.req.param("id"));
    // row level security: only an admin of the workspace sees the row
    const { data: row } = id.success ? await c.get("db").from("workspace_domains").select("id, org_id, domain, token").eq("id", id.data).maybeSingle() : { data: null };
    if (!row) throw new HTTPException(404, { message: "This domain is no longer in the list. Reload the page." });
    const { data: quota, error: q } = await admin.rpc("consume_quota", { p_user: c.get("userId"), p_kind: "domain_check" });
    if (q) throw q;
    if (!(quota as { allowed: boolean }).allowed) throw new HTTPException(429, { message: "Too many checks. Wait a minute, then try again." });
    const dns = new Resolver({ timeout: 3000, tries: 2 });
    const ok = await hasProof(row.domain, row.token, (n) => dns.resolveTxt(n)).catch(() => {
      throw new HTTPException(409, { message: "The DNS servers of this domain didn't answer. Try again in a few minutes." });
    });
    if (!ok) throw new HTTPException(422, { message: "The TXT record isn't visible yet. Check its name and value; a new record can take an hour to appear." });
    const { error } = await admin.from("workspace_domains").update({ verified_at: new Date().toISOString() }).eq("id", row.id).eq("token", row.token);
    if (error) throw error;
    return c.json({ ok: true });
  });
}
