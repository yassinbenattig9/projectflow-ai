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

  // Admins: today's AI and copilot calls per member (UTC day; a member's count covers all their workspaces) and what is left
  // of the global daily budgets. Counters live in quota_usage, which only the service role can read.
  app.get("/v1/admin/ai-usage", async (c) => {
    const orgId = z.string().uuid().safeParse(c.req.query("orgId"));
    if (!orgId.success) throw new HTTPException(400, { message: "orgId is required" });
    const db = c.get("db");
    if ((await role(db, orgId.data, c.get("userId"))) !== "admin") throw new HTTPException(403, { message: "Only admins can see AI usage" });

    // memberships references profiles twice (user_id, manager_id): name the FK or PostgREST refuses the embed
    const { data: members, error } = await db.from("memberships").select("user_id, profiles!memberships_user_id_fkey(full_name)").eq("org_id", orgId.data);
    if (error) throw error;
    const NIL = "00000000-0000-0000-0000-000000000000", kinds = ["ai", "copilot"];
    const today = `${new Date().toISOString().slice(0, 10)}T00:00:00Z`;
    const [usage, limits] = await Promise.all([
      admin.from("quota_usage").select("kind, subject, used").in("kind", kinds).eq("scope", "day").eq("bucket", today)
        .in("subject", [NIL, ...(members ?? []).map((m) => m.user_id as string)]),
      admin.from("quota_limits").select("kind, per_day, global_per_day").in("kind", kinds).order("kind"),
    ]);
    if (usage.error) throw usage.error;
    if (limits.error) throw limits.error;
    const used = (kind: string, subject: string) => (usage.data ?? []).find((u) => u.kind === kind && u.subject === subject)?.used as number ?? 0;
    return c.json({
      users: (members ?? []).map((m) => ({
        user_id: m.user_id as string,
        full_name: (m.profiles as { full_name?: string } | null)?.full_name ?? null,
        ai: used("ai", m.user_id as string), copilot: used("copilot", m.user_id as string),
      })).filter((u) => u.ai || u.copilot).sort((a, b) => b.ai + b.copilot - a.ai - a.copilot),
      limits: (limits.data ?? []).map((l) => ({
        kind: l.kind as string, per_day: l.per_day as number | null, global_per_day: l.global_per_day as number | null, global_used: used(l.kind, NIL),
        global_remaining: l.global_per_day == null ? null : Math.max(0, (l.global_per_day as number) - used(l.kind, NIL)),
      })),
    });
  });
}
