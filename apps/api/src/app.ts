import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { aiEnabled, provider, structured, untrusted } from "./lib/ai.js";
import { admin, body, env, isStaff, role, type Vars } from "./lib/ctx.js";
import { runJobs } from "./jobs/runner.js";
import accountRoutes from "./routes/account.js";
import adminRoutes from "./routes/admin.js";
import autopilotRoutes from "./routes/autopilot.js";
import billingRoutes from "./routes/billing.js";
import copilotRoutes from "./routes/copilot.js";
import emailRoutes from "./routes/email.js";
import kbRoutes from "./routes/kb.js";
import v1Routes from "./routes/v1.js";
import webhookRoutes from "./routes/webhooks.js";
import mailRoutes, { bearerIs } from "./routes/mail.js";
import portalRoutes from "./routes/portal.js";
import securityRoutes from "./routes/security.js";
import { BOUNDS, analysisHeuristic, clamp, clarifyHeuristic, median, triageHeuristic } from "./lib/heuristics.js";

const app = new Hono<{ Variables: Vars }>();

app.use("*", cors({ origin: env.WEB_ORIGIN.split(","), allowHeaders: ["Authorization", "Content-Type"], allowMethods: ["GET", "POST", "PATCH", "DELETE"] }));

app.use("*", secureHeaders());
// AI prompts and copilot threads are text: 1 MB is generous; files go straight to Storage, never through the API
app.use("*", bodyLimit({ maxSize: 1024 * 1024, onError: (c) =>
  c.json({ error: c.req.path.startsWith("/api/v1") ? { code: "invalid_request", message: "The request is over 1 MB." } : "Request too large" }, 413) }));

app.get("/health", (c) => c.json({ ok: true, ai: aiEnabled(), provider }));

// Auth: verify the Supabase JWT, then query with a client bound to it so Postgres RLS decides what the user sees.
// /ai/* are the AI endpoints; /v1/* is everything else the feature modules in src/routes add.
for (const path of ["/ai/*", "/v1/*"]) app.use(path, async (c, next) => {
  const token = c.req.header("Authorization")?.replace(/^Bearer /, "");
  if (!token) throw new HTTPException(401, { message: "Missing token" });
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw new HTTPException(401, { message: "Invalid token" });
  c.set("userId", data.user.id);
  c.set("db", createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  }));
  await next();
});

async function loadTicket(db: SupabaseClient, id: string) {
  const { data } = await db
    .from("tickets")
    .select("*, intervention_types(name, default_minutes), applications(name)")
    .eq("id", id)
    .maybeSingle();
  if (!data) throw new HTTPException(404, { message: "Ticket not found" });
  return data;
}

// ─── Triage (spec §4.1.1): suggest application, type, priority and title while the user types.
const Priority = z.enum(["low", "normal", "high", "critical"]);
app.post("/ai/triage", async (c) => {
  const { orgId, text, lang } = await body(c, z.object({ orgId: z.string().uuid(), text: z.string().min(8).max(4000), lang: z.enum(["en", "fr"]).default("en") }));
  const db = c.get("db");
  // RLS returns an empty catalogue to outsiders, not an error: check membership so any signed-up account can't spend AI calls
  if (!(await role(db, orgId, c.get("userId")))) throw new HTTPException(403, { message: "Not a member of this organization" });
  const [{ data: apps }, { data: types }] = await Promise.all([
    db.from("applications").select("id, name").eq("org_id", orgId).eq("is_active", true),
    db.from("intervention_types").select("id, name, application_id, default_minutes").eq("org_id", orgId).eq("is_active", true),
  ]);
  if (!apps || !types) throw new HTTPException(403, { message: "Not a member of this organization" });

  const catalog = types.map((t) => `- type_id=${t.id} | ${apps.find((a) => a.id === t.application_id)?.name ?? "General"} › ${t.name}`).join("\n");
  const ai = await structured({
    org: orgId, user: c.get("userId"), automatic: true,
    model: "fast",
    tool: "triage",
    system:
      "You triage internal IT support requests. Pick the best matching intervention type from the catalogue " +
      "(or null if none fits), a priority (critical = people blocked or a business deadline today) and a short, specific title (max 80 chars). " +
      `Write the title in ${lang === "fr" ? "French" : "English"}, whatever language the request uses.`,
    prompt: `Catalogue:\n${catalog}\n\n${untrusted("requester", text)}`,
    schema: {
      type: "object",
      properties: {
        intervention_type_id: { type: ["string", "null"] },
        priority: { type: "string", enum: Priority.options },
        title: { type: "string" },
        confidence: { type: "number", minimum: 0, maximum: 1 },
      },
      required: ["intervention_type_id", "priority", "title", "confidence"],
    },
    parse: z.object({ intervention_type_id: z.string().nullable(), priority: Priority, title: z.string().min(3).max(120), confidence: z.number().min(0).max(1) }),
  });
  if (ai) {
    const type = types.find((t) => t.id === ai.intervention_type_id); // never trust ids the model invents
    return c.json({ ...ai, intervention_type_id: type?.id ?? null, application_id: type?.application_id ?? null, source: "ai" });
  }
  return c.json({ ...triageHeuristic(text, apps, types), source: "fallback" });
});

// ─── Estimate (spec §10.2): few-shot on similar resolved tickets, clamped, stored on the ticket.
app.post("/ai/tickets/:id/estimate", async (c) => {
  const db = c.get("db");
  const t = await loadTicket(db, c.req.param("id"));
  // requesters may trigger the first estimate of their own ticket; re-estimating is staff work
  if (t.ai_confidence != null && !isStaff(await role(db, t.org_id, c.get("userId")))) {
    throw new HTTPException(403, { message: "Only support staff can re-estimate a ticket" });
  }
  // durations only: other people's ticket titles must not reach a requester through the reasoning
  const base = admin.from("tickets").select("created_at, resolved_at").eq("org_id", t.org_id);
  const { data: similar } = await (t.intervention_type_id ? base.eq("intervention_type_id", t.intervention_type_id) : base.is("intervention_type_id", null))
    .not("resolved_at", "is", null)
    .order("resolved_at", { ascending: false })
    .limit(12);
  const durations = (similar ?? []).map((s) => Math.round((Date.parse(s.resolved_at) - Date.parse(s.created_at)) / 60000));
  const examples = durations.length ? `${durations.join(", ")} minutes` : "";

  const ai = await structured({
    org: t.org_id, user: c.get("userId"), automatic: true,
    model: "fast",
    tool: "estimate",
    system: "You are an IT support lead. Estimate the hands-on minutes needed to resolve the ticket, calibrated on the past examples.",
    prompt: `Type: ${t.intervention_types?.name ?? "unknown"} (default ${t.intervention_types?.default_minutes ?? 60} min)\nPriority: ${t.priority}\nResolution times of recent tickets of this type: ${examples || "none"}\n\n${untrusted("ticket", `${t.title}\n\n${t.description}`)}`,
    schema: {
      type: "object",
      properties: { estimated_minutes: { type: "number" }, confidence: { type: "number", minimum: 0, maximum: 1 }, reasoning: { type: "string" } },
      required: ["estimated_minutes", "confidence", "reasoning"],
    },
    parse: z.object({ estimated_minutes: z.number().positive(), confidence: z.number().min(0).max(1), reasoning: z.string().max(600) }),
  });
  const fallback = median(durations) ?? t.intervention_types?.default_minutes ?? 60;
  const result = ai
    ? { estimated_minutes: clamp(ai.estimated_minutes, BOUNDS.ticketMinutes), ai_confidence: ai.confidence, ai_reasoning: ai.reasoning }
    : { estimated_minutes: clamp(fallback, BOUNDS.ticketMinutes), ai_confidence: durations.length ? 0.5 : 0.2,
        ai_reasoning: durations.length ? `Median of ${durations.length} similar resolved tickets.` : "Default duration for this type." };
  const { error } = await admin.from("tickets").update(result).eq("id", t.id);
  if (error) throw error; // logged by onError; the client gets a generic message
  return c.json({ ...result, source: ai ? "ai" : "fallback" });
});

// ─── Summary (staff): context, actions, state, next step.
app.post("/ai/tickets/:id/summary", async (c) => {
  const db = c.get("db");
  const t = await loadTicket(db, c.req.param("id"));
  if (!isStaff(await role(db, t.org_id, c.get("userId")))) throw new HTTPException(403, { message: "Staff only" });
  // public thread only: the summary is stored on the ticket, which its requester can read
  const { data: comments } = await db.from("ticket_comments").select("body, created_at, contact_id, profiles(full_name)").eq("ticket_id", t.id).eq("is_internal", false).order("created_at");
  const thread = (comments ?? []).map((m) => `[${m.created_at}] ${m.contact_id ? "Customer" : (m.profiles as { full_name?: string } | null)?.full_name ?? "?"}: ${m.body}`).join("\n");

  const ai = await structured({
    org: t.org_id, user: c.get("userId"),
    model: "fast",
    tool: "summary",
    system: "Summarise a support ticket for the engineer picking it up. Be concrete and brief. Plain text, no markdown.",
    prompt: untrusted("ticket", `Title: ${t.title}\nStatus: ${t.status}\nDescription: ${t.description}\n\nThread:\n${thread || "(no replies yet)"}`),
    schema: {
      type: "object",
      properties: { context: { type: "string" }, done: { type: "string" }, next_step: { type: "string" } },
      required: ["context", "done", "next_step"],
    },
    parse: z.object({ context: z.string(), done: z.string(), next_step: z.string() }),
  });
  const summary = ai
    ? `${ai.context}\n\nDone so far: ${ai.done}\n\nNext step: ${ai.next_step}`
    : `${t.description.slice(0, 220)}\n\n${comments?.length ?? 0} replies so far. Status: ${t.status.replace("_", " ")}.`;
  const { error } = await admin.from("tickets").update({ ai_summary: summary }).eq("id", t.id);
  if (error) throw error; // logged by onError; the client gets a generic message
  return c.json({ summary, source: ai ? "ai" : "fallback" });
});

// ─── Suggested reply (staff, never sent automatically).
app.post("/ai/tickets/:id/reply", async (c) => {
  const db = c.get("db");
  const t = await loadTicket(db, c.req.param("id"));
  if (!isStaff(await role(db, t.org_id, c.get("userId")))) throw new HTTPException(403, { message: "Staff only" });
  // internal notes stay out of anything that could be sent to the requester
  const { data: comments } = await db.from("ticket_comments").select("body").eq("ticket_id", t.id).eq("is_internal", false).order("created_at");
  const { data: me } = await db.from("profiles").select("full_name").eq("id", c.get("userId")).single();

  const ai = await structured({
    org: t.org_id, user: c.get("userId"),
    model: "balanced",
    tool: "reply",
    system:
      "Draft a reply from the support engineer to the requester. Warm, clear, specific, no jargon, max 120 words. " +
      "Sign with the engineer's first name.",
    prompt: `Engineer: ${me?.full_name ?? "Support"}\n${untrusted("ticket", `${t.title}\n${t.description}\n\n${(comments ?? []).map((m) => m.body).join("\n---\n")}`)}`,
    schema: { type: "object", properties: { reply: { type: "string" } }, required: ["reply"] },
    parse: z.object({ reply: z.string().min(10).max(2000) }),
  });
  const first = me?.full_name?.split(" ")[0] ?? "Support";
  return c.json({
    reply: ai?.reply ?? `Hi,\n\nThanks for reporting "${t.title}". I'm looking into it now and will update you within the hour.\n\n${first}`,
    source: ai ? "ai" : "fallback",
  });
});

// ─── Project assistant (spec §4.4.1).
async function ownedProject(db: SupabaseClient, id: string, userId: string) {
  const { data: p } = await db.from("projects").select("*").eq("id", id).maybeSingle();
  if (!p) throw new HTTPException(404, { message: "Project not found" });
  if (p.owner_id !== userId) throw new HTTPException(403, { message: "Only the project owner can run the assistant" });
  if (!["draft", "changes_requested"].includes(p.status)) throw new HTTPException(409, { message: "Project already submitted" });
  return p;
}

app.post("/ai/projects/:id/clarify", async (c) => {
  const p = await ownedProject(c.get("db"), c.req.param("id"), c.get("userId"));
  const ai = await structured({
    org: p.org_id, user: c.get("userId"),
    model: "balanced",
    tool: "questions",
    system: "You are a senior business analyst. Ask 3 to 5 precise questions that most reduce uncertainty about scope, users, integrations and constraints.",
    prompt: untrusted("project", `Title: ${p.title}\nDomain: ${p.domain ?? "n/a"}\n\n${p.description}`),
    schema: { type: "object", properties: { questions: { type: "array", items: { type: "string" }, minItems: 3, maxItems: 5 } }, required: ["questions"] },
    parse: z.object({ questions: z.array(z.string().min(5)).min(3).max(5) }),
  });
  return c.json({ questions: ai?.questions ?? clarifyHeuristic(p.title), source: ai ? "ai" : "fallback" });
});

const Analysis = z.object({
  summary: z.string(),
  modules: z.array(z.object({ name: z.string(), description: z.string() })).min(1).max(12),
  risks: z.array(z.object({ title: z.string(), mitigation: z.string() })).max(10),
  tasks: z.array(z.object({ title: z.string().min(2).max(200), description: z.string().default(""), estimate_hours: z.number().positive(), priority: Priority })).min(3).max(60),
  uml: z.string().max(6000),
  confidence: z.number().min(0).max(1),
});

app.post("/ai/projects/:id/analyze", async (c) => {
  const db = c.get("db");
  const p = await ownedProject(db, c.req.param("id"), c.get("userId"));
  const { answers } = await body(c, z.object({ answers: z.array(z.object({ q: z.string().max(500), a: z.string().max(2000) })).max(5).default([]) }));

  const ai = await structured({
    org: p.org_id, user: c.get("userId"),
    model: "deep",
    tool: "analysis",
    maxTokens: 8000,
    system:
      "You are a senior software architect. Turn the project brief into a delivery plan: modules, key risks with mitigations, " +
      "and a task breakdown where each task is 2–40 hours with a priority. Add a Mermaid classDiagram of the core entities (Mermaid syntax only, no code fences).",
    prompt: untrusted("project", `Title: ${p.title}\nDomain: ${p.domain ?? "n/a"}\n\n${p.description}\n\nClarifications:\n${answers.map((x) => `Q: ${x.q}\nA: ${x.a}`).join("\n") || "none"}`),
    schema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        modules: { type: "array", items: { type: "object", properties: { name: { type: "string" }, description: { type: "string" } }, required: ["name", "description"] } },
        risks: { type: "array", items: { type: "object", properties: { title: { type: "string" }, mitigation: { type: "string" } }, required: ["title", "mitigation"] } },
        tasks: {
          type: "array",
          items: {
            type: "object",
            properties: { title: { type: "string" }, description: { type: "string" }, estimate_hours: { type: "number" }, priority: { type: "string", enum: Priority.options } },
            required: ["title", "estimate_hours", "priority"],
          },
        },
        uml: { type: "string" },
        confidence: { type: "number", minimum: 0, maximum: 1 },
      },
      required: ["summary", "modules", "risks", "tasks", "uml", "confidence"],
    },
    parse: Analysis,
  });

  const analysis = ai
    ? (() => {
        const tasks = ai.tasks.map((t) => ({ ...t, estimate_hours: clamp(t.estimate_hours, BOUNDS.taskHours) }));
        const hours = tasks.reduce((s, t) => s + t.estimate_hours, 0);
        return { ...ai, tasks, estimated_days: clamp(Math.ceil((hours * 1.2) / 6), BOUNDS.projectDays), source: "ai" as const };
      })()
    : analysisHeuristic(p.title, p.description);

  // AI columns are not client-writable; ownership and status were checked in ownedProject
  const { data, error } = await admin.from("projects").update({ ai_analysis: analysis, estimated_days: analysis.estimated_days })
    .eq("id", p.id).in("status", ["draft", "changes_requested"]).select("id");
  if (error) throw error; // logged by onError; the client gets a generic message
  if (!data.length) throw new HTTPException(409, { message: "The project was submitted meanwhile; reload it" });
  return c.json(analysis);
});

app.onError((err, c) => {
  if (err instanceof HTTPException) return err.res ? err.getResponse() : c.json({ error: err.message }, err.status); // res: 429s carry Retry-After
  console.error(err);
  return c.json({ error: "Internal error" }, 500);
});

// Feature modules: each file in src/routes default-exports `(app) => void`. Listed statically so serverless bundlers include them
// (app.test.ts fails if a file in src/routes is missing here).
export const ROUTES = { account: accountRoutes, admin: adminRoutes, autopilot: autopilotRoutes, billing: billingRoutes, copilot: copilotRoutes, email: emailRoutes, kb: kbRoutes, mail: mailRoutes, portal: portalRoutes, security: securityRoutes, v1: v1Routes, webhooks: webhookRoutes };
for (const register of Object.values(ROUTES)) register(app);

// Scheduled jobs for serverless hosts, called with `Authorization: Bearer $CRON_SECRET`: once a day by Vercel's free cron, every
// minute by pg_cron (docs/EMAIL.md). The Node server runs the same jobs on its own timer.
app.on(["GET", "POST"], "/cron/jobs", async (c) => {
  if (!bearerIs(c, process.env.CRON_SECRET)) throw new HTTPException(401, { message: "Unauthorized" });
  return c.json({ ok: true, ran: await runJobs() });
});

export default app;
