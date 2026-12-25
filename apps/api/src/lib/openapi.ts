import { z } from "zod";

/**
 * The public REST API as one table: routes/v1.ts mounts it, and /api/v1/openapi.json and the /developers page are generated
 * from it. Texts here are shown on that page: their French is in apps/web/src/features/developers/fr.ts (a test checks).
 */

const id = z.guid(); // any Postgres uuid: z.uuid() refuses versions we do not generate but can hold
const time = z.iso.datetime({ offset: true }).describe("ISO 8601");
const day = z.iso.date();
const PRIORITY = z.enum(["low", "normal", "high", "critical"]);
const TICKET_STATUS = z.enum(["new", "queued", "assigned", "in_progress", "pending_user", "resolved", "closed", "cancelled"]);
const TASK_STATUS = z.enum(["todo", "in_progress", "blocked", "done"]);
const PROJECT_STATUS = z.enum(["draft", "in_review", "changes_requested", "approved", "rejected", "in_progress", "on_hold", "done", "cancelled"]);

// ─── what comes back. Strict: a test parses real answers and webhook payloads with these, so an undocumented field fails it.
export const Ticket = z.strictObject({
  id, number: z.int(), reference: z.string(), title: z.string(), description: z.string(), status: TICKET_STATUS, priority: PRIORITY,
  application_id: id.nullable(), intervention_type_id: id.nullable(), requester_id: id.nullable(), contact_id: id.nullable(), assignee_id: id.nullable(),
  rating: z.int().min(1).max(5).nullable(), first_response_due: time.nullable(), resolution_due: time.nullable(), first_response_at: time.nullable(),
  resolved_at: time.nullable(), closed_at: time.nullable(), created_at: time, updated_at: time,
});
export const Comment = z.strictObject({ id, ticket_id: id, author_id: id.nullable(), contact_id: id.nullable(), body: z.string(), internal: z.boolean(),
  imported: z.boolean().describe("True when an import from another tool added it: author and date are what the file said, not checked by ProjectFlow"), created_at: time });
export const Task = z.strictObject({
  id, title: z.string(), description: z.string(), status: TASK_STATUS, priority: PRIORITY, project_id: id.nullable(), ticket_id: id.nullable(),
  assignee_ids: z.array(id), estimate_hours: z.number().nullable(), start_date: day.nullable(), due_date: day.nullable(), created_by: id.nullable(),
  created_at: time, updated_at: time,
});
export const Project = z.strictObject({
  id, title: z.string(), description: z.string(), domain: z.string().nullable(), status: PROJECT_STATUS, owner_id: id,
  start_date: day.nullable(), target_date: day.nullable(), created_at: time, updated_at: time,
});
export const Contact = z.strictObject({ id, email: z.string(), full_name: z.string(), company: z.string(), blocked: z.boolean(), created_at: time });
export const Person = z.strictObject({
  id, full_name: z.string(), title: z.string().nullable(), email: z.string().nullable(), role: z.enum(["requester", "agent", "manager", "admin"]),
  availability: z.enum(["available", "busy", "away", "on_leave", "offline"]),
});
export const TimeEntry = z.strictObject({
  id, user_id: id, task_id: id.nullable(), ticket_id: id.nullable(), category: z.string().nullable(), work_date: day, started_at: time, ended_at: time.nullable(),
  minutes: z.int().nullable(), note: z.string(), billable: z.boolean(), created_at: time, updated_at: time,
});
export const Approval = z.strictObject({
  id, ticket_id: id, step: z.int(), approver_id: id, requested_by: id.nullable(), decision: z.enum(["pending", "approved", "rejected"]), comment: z.string().nullable(),
  requested_at: time, decided_at: time.nullable(),
});
export const ErrorBody = z.strictObject({ error: z.strictObject({
  code: z.enum(["invalid_key", "missing_scope", "plan_required", "forbidden", "not_found", "conflict", "idempotency_conflict", "invalid_request", "rate_limited", "internal"]),
  message: z.string(),
}) });
export const SCHEMAS = { Ticket, Comment, Task, Project, Contact, Person, TimeEntry, Approval, Error: ErrorBody };

// ─── what goes in
const several = (e: z.ZodEnum) => z.string().regex(new RegExp(`^(${e.options.join("|")})(,(${e.options.join("|")}))*$`), `one or more of: ${e.options.join(", ")}`)
  .describe("One value, or several separated by commas");
const page = { limit: z.coerce.number().int().min(1).max(100).default(25), cursor: z.string().max(200).optional().describe("next_cursor of the page before") };
const updated_since = time.optional();
const oneField = [(o: object) => Object.keys(o).length > 0, "Send at least one field to change"] as const;
const title = z.string().trim().min(3).max(200), description = z.string().max(20_000);
const task = {
  description: description.optional(), status: TASK_STATUS.optional(), priority: PRIORITY.optional(), project_id: id.nullable().optional(), ticket_id: id.nullable().optional(),
  assignee_ids: z.array(id).max(20).optional(), estimate_hours: z.number().min(0).max(10_000).nullable().optional(), start_date: day.nullable().optional(), due_date: day.nullable().optional(),
};
const contact = { full_name: z.string().trim().max(120).optional(), company: z.string().trim().max(120).optional() };
const email = z.email().max(254);

export const SCOPES = ["tickets:read", "tickets:write", "tasks:read", "tasks:write", "projects:read", "projects:write", "contacts:read", "contacts:write", "people:read", "time:read"] as const;
export type Scope = (typeof SCOPES)[number];

export interface Endpoint {
  method: "get" | "post" | "patch"; path: string; summary: string; description?: string; tag: string; scope: Scope;
  /** What public.api_request() does with it. */
  resource: string; action: "list" | "get" | "create" | "update";
  returns: keyof typeof SCHEMAS; query?: z.ZodObject; body?: z.ZodType;
  /** Query and body of the curl example. A test runs every example against the real handlers. */
  example?: { query?: Record<string, string>; body?: unknown };
}

const read = (tag: string, path: string, resource: string, returns: keyof typeof SCHEMAS, scope: Scope, texts: { list: string; get: string; note?: string }, filters: z.ZodRawShape, query: Record<string, string>): Endpoint[] => [
  { method: "get", path, tag, scope, resource, action: "list", returns, summary: texts.list, description: texts.note, query: z.strictObject({ ...page, ...filters }), example: { query } },
  { method: "get", path: `${path}/{id}`, tag, scope, resource, action: "get", returns, summary: texts.get },
];

export const ENDPOINTS: Endpoint[] = [
  ...read("Tickets", "/tickets", "tickets", "Ticket", "tickets:read", { list: "List tickets", get: "Get a ticket" },
    { status: several(TICKET_STATUS).optional(), priority: PRIORITY.optional(), assignee_id: id.optional(), requester_id: id.optional(), contact_id: id.optional(), updated_since },
    { status: "assigned,in_progress", limit: "10" }),
  { method: "post", path: "/tickets", tag: "Tickets", scope: "tickets:write", resource: "tickets", action: "create", returns: "Ticket", summary: "Create a ticket",
    description: "Say who it is for with exactly one of requester_id (a member), contact_id, or contact (found by email address, or created). Routing, SLA deadlines and notifications apply as in the app.",
    body: z.strictObject({
      title, description: description.optional(), priority: PRIORITY.optional(), application_id: id.optional(), intervention_type_id: id.optional(),
      requester_id: id.optional(), contact_id: id.optional(), contact: z.strictObject({ email, full_name: contact.full_name }).optional(),
    }).refine((o) => [o.requester_id, o.contact_id, o.contact].filter(Boolean).length === 1, "Give exactly one of requester_id, contact_id or contact"),
    example: { body: { title: "Card reader rejects every payment", description: "Since this morning, on the front desk terminal.", priority: "high", contact: { email: "jane@example.com", full_name: "Jane Doe" } } } },
  { method: "patch", path: "/tickets/{id}", tag: "Tickets", scope: "tickets:write", resource: "tickets", action: "update", returns: "Ticket", summary: "Change a ticket's status, priority or assignee",
    description: "The status follows the same steps as in the app. A step that is not allowed answers 409 and changes nothing.",
    body: z.strictObject({ status: TICKET_STATUS.optional(), priority: PRIORITY.optional(), assignee_id: id.nullable().optional() }).refine(...oneField),
    example: { body: { priority: "critical" } } },
  { method: "get", path: "/tickets/{ticket_id}/comments", tag: "Tickets", scope: "tickets:read", resource: "comments", action: "list", returns: "Comment", summary: "List a ticket's replies and notes",
    description: "Newest first. internal is true for notes the requester never sees.", query: z.strictObject(page), example: { query: { limit: "10" } } },
  { method: "post", path: "/tickets/{ticket_id}/comments", tag: "Tickets", scope: "tickets:write", resource: "comments", action: "create", returns: "Comment", summary: "Reply to a ticket, or add an internal note",
    description: "A reply goes to the requester, by email when they are a contact. Set internal to true for a note only staff can see.",
    body: z.strictObject({ body: z.string().trim().min(1).max(20_000), internal: z.boolean().optional() }), example: { body: { body: "A replacement terminal is on its way.", internal: false } } },

  ...read("Tasks", "/tasks", "tasks", "Task", "tasks:read", { list: "List tasks", get: "Get a task" },
    { status: several(TASK_STATUS).optional(), project_id: id.optional(), ticket_id: id.optional(), assignee_id: id.optional(), updated_since }, { status: "todo,in_progress" }),
  { method: "post", path: "/tasks", tag: "Tasks", scope: "tasks:write", resource: "tasks", action: "create", returns: "Task", summary: "Create a task",
    body: z.strictObject({ title: z.string().trim().min(1).max(200), ...task }), example: { body: { title: "Order a spare terminal", priority: "normal", due_date: "2030-03-31" } } },
  { method: "patch", path: "/tasks/{id}", tag: "Tasks", scope: "tasks:write", resource: "tasks", action: "update", returns: "Task", summary: "Change a task",
    description: "Only the fields you send change. assignee_ids replaces the whole list; null clears a date, an estimate, the project or the ticket.",
    body: z.strictObject({ title: z.string().trim().min(1).max(200).optional(), ...task }).refine(...oneField), example: { body: { status: "done" } } },

  ...read("Projects", "/projects", "projects", "Project", "projects:read", { list: "List projects", get: "Get a project" }, { status: several(PROJECT_STATUS).optional(), updated_since }, { status: "in_progress" }),
  { method: "post", path: "/projects", tag: "Projects", scope: "projects:write", resource: "projects", action: "create", returns: "Project", summary: "Create a project",
    description: "It starts as a draft owned by the person who created the key, and goes through review in the app.",
    body: z.strictObject({ title, description: description.optional(), domain: z.string().trim().max(120).optional() }), example: { body: { title: "Replace the payment terminals", description: "All twelve sites before summer." } } },
  { method: "patch", path: "/projects/{id}", tag: "Projects", scope: "projects:write", resource: "projects", action: "update", returns: "Project", summary: "Change a project's status or dates",
    body: z.strictObject({ status: z.enum(["in_progress", "on_hold", "done", "cancelled"]).optional(), start_date: day.nullable().optional(), target_date: day.nullable().optional() }).refine(...oneField),
    example: { body: { target_date: "2030-06-30" } } },

  ...read("Contacts", "/contacts", "contacts", "Contact", "contacts:read", { list: "List contacts", get: "Get a contact", note: "Contacts are people outside the workspace who send requests. They have no account." }, { email: email.optional() }, { email: "jane@example.com" }),
  { method: "post", path: "/contacts", tag: "Contacts", scope: "contacts:write", resource: "contacts", action: "create", returns: "Contact", summary: "Create a contact",
    description: "Answers 409 when the address is already known.", body: z.strictObject({ email, ...contact }), example: { body: { email: "sam@example.com", full_name: "Sam Lee", company: "Example Ltd" } } },
  { method: "patch", path: "/contacts/{id}", tag: "Contacts", scope: "contacts:write", resource: "contacts", action: "update", returns: "Contact", summary: "Change a contact",
    body: z.strictObject({ ...contact, blocked: z.boolean().optional() }).refine(...oneField), example: { body: { company: "Example Group" } } },

  ...read("People", "/people", "people", "Person", "people:read", { list: "List people", get: "Get a person", note: "The members of the workspace. Use their ids for assignees and requesters." }, { email: email.optional() }, { limit: "50" }),
  ...read("Time entries", "/time-entries", "time_entries", "TimeEntry", "time:read", { list: "List time entries", get: "Get a time entry" },
    { from: day.optional(), to: day.optional(), user_id: id.optional(), task_id: id.optional(), ticket_id: id.optional() }, { from: "2026-01-01", to: "2026-12-31" }),
];

// ─── webhooks
const previous = z.record(z.string(), z.unknown()).describe("The old values of the fields that changed");
export const EVENTS: Record<string, { summary: string; data: z.ZodObject }> = {
  "ticket.created": { summary: "A ticket was opened", data: z.strictObject({ ticket: Ticket }) },
  "ticket.updated": { summary: "Any field of a ticket changed", data: z.strictObject({ ticket: Ticket, previous }) },
  "ticket.resolved": { summary: "A ticket was resolved (ticket.updated is sent too)", data: z.strictObject({ ticket: Ticket }) },
  "ticket.commented": { summary: "Someone replied. Internal notes only if the webhook asks for them", data: z.strictObject({ ticket: Ticket, comment: Comment }) },
  "task.created": { summary: "A task was added", data: z.strictObject({ task: Task }) },
  "task.updated": { summary: "Any field of a task changed, assignees included", data: z.strictObject({ task: Task, previous }) },
  "task.completed": { summary: "A task was finished (task.updated is sent too)", data: z.strictObject({ task: Task }) },
  "project.status_changed": { summary: "A project moved to another status", data: z.strictObject({ project: Project, previous }) },
  "approval.requested": { summary: "Someone was asked to approve a ticket", data: z.strictObject({ approval: Approval, ticket: Ticket }) },
  "approval.decided": { summary: "An approver decided", data: z.strictObject({ approval: Approval, ticket: Ticket }) },
};
export const eventBody = (type: string) => z.strictObject({ id, type: z.literal(type), created_at: time, workspace_id: id, data: EVENTS[type]!.data });

/** Shown on the page as it is; a test runs this source against a payload signed by the sender. */
export const VERIFY_SOURCE = `import { createHmac, timingSafeEqual } from "node:crypto";

// secret: whsec_..., headers: the request's headers in lower case, body: the raw text, before JSON.parse
export function verify(secret, headers, body) {
  const id = headers["webhook-id"], timestamp = headers["webhook-timestamp"];
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false; // older than 5 minutes: a replay
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const expected = Buffer.from("v1," + createHmac("sha256", key).update(\`\${id}.\${timestamp}.\${body}\`).digest("base64"));
  const received = Buffer.from(headers["webhook-signature"] ?? "");
  return received.length === expected.length && timingSafeEqual(received, expected);
}`;

// ─── the document
const json = (schema: unknown) => ({ "application/json": { schema } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const inline = (s: z.ZodType) => { const { $schema: _, ...rest } = z.toJSONSchema(s, { io: "input" }); return rest; };

/** The shell command of an endpoint's example. Ids are shell variables: TICKET_ID, TASK_ID… */
export function curl(base: string, e: Endpoint): string {
  const noun = { comments: "TICKET", time_entries: "TIME_ENTRY", people: "PERSON" }[e.resource] ?? e.resource.replace(/s$/, "").toUpperCase();
  const query = e.example?.query ? `?${Object.entries(e.example.query).map(([k, v]) => `${k}=${encodeURIComponent(v).replace(/%2C/g, ",")}`).join("&")}` : "";
  return [
    `curl${e.method === "get" ? "" : ` -X ${e.method.toUpperCase()}`} "${base}${e.path.replace(/\{\w+\}/, `$${noun}_ID`)}${query}"`,
    `-H "Authorization: Bearer $PROJECTFLOW_API_KEY"`,
    ...(e.method === "post" ? [`-H "Idempotency-Key: $(uuidgen)"`] : []),
    ...(e.example?.body ? [`-H "Content-Type: application/json"`, `-d '${JSON.stringify(e.example.body)}'`] : []),
  ].join(" \\\n  ");
}

export function openapi(origin: string) {
  const base = `${origin}/api/v1`;
  const registry = z.registry<{ id: string }>();
  for (const [name, s] of Object.entries(SCHEMAS)) registry.add(s, { id: name });
  const { schemas } = z.toJSONSchema(registry, { uri: (n) => `#/components/schemas/${n}` });
  const error = (description: string) => ({ description, content: json(ref("Error")) });
  const paths: Record<string, Record<string, unknown>> = {};
  for (const e of ENDPOINTS) {
    const query = e.query && (inline(e.query) as { properties: Record<string, object>; required?: string[] });
    (paths[e.path] ??= {})[e.method] = {
      operationId: `${e.resource}_${e.action}`, tags: [e.tag], summary: e.summary, ...(e.description && { description: e.description }), security: [{ key: [] }], "x-scope": e.scope,
      parameters: [
        ...[...e.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string", format: "uuid" } })),
        ...Object.entries(query?.properties ?? {}).map(([name, schema]) => ({ name, in: "query", required: false, schema })),
        ...(e.method === "post" ? [{ name: "Idempotency-Key", in: "header", required: false, schema: { type: "string", maxLength: 200 } }] : []),
      ],
      ...(e.body && { requestBody: { required: true, content: json(inline(e.body)) } }),
      responses: {
        [e.action === "create" ? "201" : "200"]: {
          description: "OK",
          content: json(e.action === "list"
            ? { type: "object", required: ["data", "next_cursor"], properties: { data: { type: "array", items: ref(e.returns) }, next_cursor: { type: ["string", "null"] } } }
            : { type: "object", required: ["data"], properties: { data: ref(e.returns) } }),
        },
        401: error("The key is missing, unknown, expired or revoked"), 403: error("The key lacks the scope, or the plan does not include the API"),
        ...(e.path.includes("{") && { 404: error("Nothing with this id in the workspace") }),
        ...(e.method !== "get" && { 409: error("A business rule or an Idempotency-Key refused it") }),
        422: error("A value is missing or invalid"), 429: error("Too many requests: wait for the seconds in Retry-After"),
      },
      "x-codeSamples": [{ lang: "shell", label: "curl", source: curl(base, e) }],
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "ProjectFlow AI API", version: "1", description: "Tickets, tasks, projects, contacts, people and time entries of one workspace." },
    servers: [{ url: base }],
    paths,
    webhooks: Object.fromEntries(Object.entries(EVENTS).map(([type, e]) => [type, { post: {
      summary: e.summary, requestBody: { content: json(inline(eventBody(type))) }, responses: { "2XX": { description: "Received" } },
    } }])),
    components: { schemas, securitySchemes: { key: { type: "http", scheme: "bearer", description: "An API key of the workspace" } } },
    "x-webhook-verify": VERIFY_SOURCE,
  };
}
