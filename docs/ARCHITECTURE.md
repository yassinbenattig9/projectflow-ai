# Architecture

ProjectFlow AI is a pnpm monorepo with three clients of one Postgres database:

| Part | Path | Role |
|---|---|---|
| Web app | `apps/web` | React 19 SPA. Talks to Supabase directly with the user's session; calls the API for AI. |
| Mobile app | `apps/mobile` | Flutter (iOS, Android). Same Supabase backend and copilot API; voice in and out. |
| API | `apps/api` | Node + Hono. AI endpoints, the copilot, member account data, email intake, file cleanup. |
| Database | `supabase/` | Postgres schema, RLS policies, triggers, RPCs, pg_cron jobs, Storage policies, seeds. |

The design rule: **business rules live in Postgres**. The ticket state machine, routing, SLA, permissions, automations, timesheet and leave rules, and file access are policies, triggers and functions. No client, the API included, can skip them when it acts for a user.

Detailed diagrams (use cases, components, ER, state machines, sequences, deployment) are in [UML.md](UML.md).

## System context

```mermaid
flowchart LR
  people(["Requesters, agents,<br/>managers, admins"])
  pf["ProjectFlow AI<br/>web · mobile · API · Postgres"]
  llm["Groq / Anthropic"]
  mcp["Email MCP server"]
  mail["Support mailbox"]
  people -- "browser, phone" --> pf
  pf -- "structured AI calls" --> llm
  pf -- "list / read tools" --> mcp
  mcp --> mail
```

External dependencies are optional at runtime: without an AI key every AI feature uses a deterministic fallback, and without an MCP server email intake stays off.

## Containers

**Supabase** provides Auth (email + password, invitations, password reset), PostgREST over the `public` schema, Realtime (tickets, comments, notifications and other live tables are in the `supabase_realtime` publication), Storage (one private bucket, `attachments`, 25 MB per file, MIME allowlist), and pg_cron.

**The API** (`apps/api/src/app.ts`) does only what needs a secret:

- verifies the caller's Supabase JWT on `/ai/*` and `/v1/*` and builds a Supabase client bound to that JWT, so queries run under RLS as the caller;
- calls the LLM (Groq when `GROQ_API_KEY` is set, otherwise Anthropic when `ANTHROPIC_API_KEY` is set, otherwise heuristics);
- uses the service role in a few narrow places: writing AI result columns on rows the caller was allowed to read (`tickets.estimated_minutes`, `ai_summary`, `projects.ai_analysis`), reading sign-in emails from `auth.users` for leads, recording email intake, and deleting orphaned Storage objects;
- runs two in-process timers: the email intake job and the hourly orphaned-file sweep.

Feature routes live in `apps/api/src/routes/*.ts` and are registered in `app.ts` (a test fails if one is missing). See [apps/api/README.md](../apps/api/README.md) for the endpoint list.

**pg_cron** runs four jobs inside Postgres:

| Job | Schedule | Function |
|---|---|---|
| `pf-sla-monitor` | every minute | `run_sla_monitor()`: escalate, auto-close |
| `pf-automations` | every 5 minutes | `run_automations()`: time-based automation triggers |
| `pf-stale-timers` | every 5 minutes | `stop_stale_timers()`: stop timers running over 10 hours |
| `pf-leave-availability` | hourly at :05 | `apply_leave_availability()`: set `on_leave` for approved leave |

## Request lifecycle

1. The client signs in with Supabase Auth and holds a JWT.
2. **Plain data** (lists, ticket thread, task edits, approvals): the client calls PostgREST or an RPC with the JWT. Postgres applies RLS, column grants and triggers. Realtime pushes changes back to subscribed clients.
3. **AI and privileged calls**: the client calls the API with `Authorization: Bearer <JWT>`. The middleware checks the token with Supabase Auth, puts `userId` and a user-bound client on the request, and rate-limits `/ai/*` (30 requests per user per minute). Request bodies are capped at 1 MB and validated with zod.
4. Errors raised in Postgres (`raise exception '...'`) come back as messages the web app translates.

## AI boundaries

- **Structured output only.** `structured()` in `apps/api/src/lib/ai.ts` forces a single tool call whose input is a JSON schema, then validates it with zod. Invalid output returns `null` and the caller uses its fallback.
- **Model ids are never trusted.** Ids the model returns (intervention type, ticket, person) are checked against what the caller can read; unknown ids are dropped.
- **Untrusted content is fenced.** User text, ticket threads, emails and KB articles are wrapped by `untrusted(label, text)` in `<untrusted>` tags; every `<` inside is replaced so the block cannot be closed from inside. The system prompt tells the model to treat fenced content as data.
- **Bounded numbers.** Estimates and plan sizes are clamped (`BOUNDS` in `lib/heuristics.ts`).
- **Least data.** The estimate prompt gets only durations of similar tickets, never other people's titles. Summaries and suggested replies use the public thread only, never internal notes.
- **The copilot only proposes.** Its read tools run with the caller's RLS-bound client. Its `propose_*` tools validate a change and check the caller is allowed, then return a proposal card. The API never applies it. The client applies a confirmed proposal with the user's own session, through the normal tables and RPCs.
- **Injection warning.** Tool results and page context that look like instructions to the AI (regex `INJECTION` in `lib/copilot/tools.ts`) set a `caution` flag shown to the user. Tool outputs are capped at 6,000 characters. Links in the answer to ids the copilot did not see are removed.
- **Copilot model.** The copilot's multi-step tool loop (`lib/copilot/loop.ts`, at most 6 model calls per turn) calls Groq. Without `GROQ_API_KEY`, the copilot answers with a deterministic parser for "add … to my tasks / my ticket", "remind me to …" and "add a note to my ticket …", and otherwise points to search. Other AI features work with either provider.

## Security model (summary)

Full detail in [SECURITY.md](SECURITY.md).

- **RLS on every business table**, written with helpers `is_member`, `is_staff`, `is_lead`, `my_role`, `shares_org`. Every table carries `org_id`; a second organisation sees nothing (tested).
- **Column-level grants**: clients may update only the columns a person can legitimately set (for example a requester can change a ticket's status and rating but not its priority or assignee). Server-controlled columns (AI fields, SLA timestamps, counters) are not writable by clients.
- **Security-definer functions** set `search_path = ''`, revoke execute from `public` and `anon`, and grant to `authenticated` only for RPCs the app calls. Each exposed function must be listed on a `-- @exposes:` line in its migration; a DB test fails otherwise. Trigger functions are not executable by anyone.
- **Audit log**: an `audit_row` trigger (security definer) records inserts, updates and deletes on 21 tables: organisation, memberships, invitations, teams and team members, catalog (applications, intervention types), skills, SLA policies, projects, tasks, KB articles, holidays, time categories, timesheets, leave, automation rules, attachments, project docs, email intake settings and email decisions. Only admins can read it. Copilot conversations are deliberately not audited, so private prompts never land in an admin-readable table.
- **Rate limits**: `/ai/*` 30/min per user, copilot 10 turns/min per user, email "Check now" once per 30 s per org. Counted in Postgres, shared by every API instance.

## Data flows

### Ticket submission, AI triage, routing

1. While the requester types, the web app calls `POST /ai/triage` (application, type, priority, title in the user's language) and `POST /ai/kb/answer` (an answer grounded only in KB articles, with citations). If the answer solves it, a deflection is recorded instead of a ticket.
2. Submitting inserts into `tickets` with the user's session.
3. `tickets_before_insert` assigns the number and computes `first_response_due` and `resolution_due` from the org's `sla_policies` for that priority.
4. `tickets_after_insert` logs a `ticket_events` row, notifies the requester and calls `assign_ticket()`.
5. `routing_scores()` ranks agents: `0.40·skill + 0.35·free capacity + 0.15·speed on this type + 0.10·idle time`. Eligible means available, skilled to the type's required level, and under capacity (critical tickets may go 20% over). The best agent gets the ticket (`assigned`); otherwise it is `queued` and `drain_queue()` hands it out when capacity frees up.
6. The client asks `POST /ai/tickets/:id/estimate` for the first estimate.
7. Automation rules with ticket triggers fire in the same transaction.

### Copilot: proposal, confirm, apply

1. Web (⌘J panel) or mobile (voice or text) sends `POST /ai/copilot/chat` with `orgId`, optional `threadId`, the message, the language and the page context.
2. The API checks membership, stores the user message in the caller's private thread, runs the tool loop, and stores the assistant message with `tool_results.proposals`.
3. The client shows each proposal as a card stating exactly what will change.
4. On confirm (a click, or on mobile a short spoken "confirm" / "oui"), the client performs the write itself with the user's session: insert a ticket, insert a task (optionally linked to a ticket via `tasks.ticket_id`) and its assignee, post a comment, update ticket status/priority/assignee, or log time. RLS and triggers decide whether it succeeds.
5. The client updates the message's `tool_results` to mark the proposal `done` or `dismissed`, so the card stays settled when the thread is reopened.

Task criticality (`judge()` in `lib/copilot/command.ts`): the model's priority (or keywords), raised to the linked ticket's priority and to `high` / `critical` when the ticket's resolution deadline is tomorrow / past. The due date follows the priority and never falls after the ticket's deadline.

### Email intake

See [EMAIL_INTAKE.md](EMAIL_INTAKE.md) for configuration. In short: the API job connects to the configured MCP server, lists new messages under each enabled org's mailbox label since the cursor, skips recorded ids, reads bodies, strips quotes and signatures, fences the text, classifies it (AI or keyword heuristic) and calls `email_intake_record` with the service role. That function files a ticket as a known sender (confidence ≥ 0.7 and auto-create on), adds a reply in a known thread as a comment, or keeps the email for a lead (`needs_review`) or as `ignored`. Leads decide pending emails with `email_intake_decide`.

### SLA and automation sweeps

- `run_sla_monitor()` (every minute, as the system): notifies leads and sets `escalated_at` for high/critical tickets unassigned after 15 minutes and for assigned/in-progress tickets past `resolution_due`; closes `resolved` tickets after 72 hours and `pending_user` tickets after 7 days in that state.
- Automation rules (`automation_rules`) are validated JSON: trigger, `all`/`any` conditions, 1–10 actions. Event triggers (`ticket_created`, status/priority changes, assignment, comments, task created/status) run inside the writing transaction from `*_zz_automations` triggers. Time triggers (`ticket_sla_at_risk`, `ticket_sla_breached`, `ticket_idle`, `task_overdue`, `project_health_changed`) run from `run_automations()` every 5 minutes, once per entity (`automation_marks`). Actions run as the system through the same transition rules; a rule never re-fires on its own change, chains stop at depth 3, and one transaction runs at most 50 rules. Each run is logged in `automation_runs`.

## Multi-tenant rules

- **A row never points into another workspace.** `workspace_guard_tables()` puts a trigger on every table with an `org_id`: each reference is checked against the row's own workspace. The last migration of a release calls it again, so new tables are covered.
- **Every permission helper asks the session too.** `is_member`, `is_staff`, `is_lead`, `my_role`, `member_orgs` and `shares_org` answer no while the session still owes a second step (`session_allows`).
- **Plans are limits in SQL** (`org_has`, `org_limit`): the web app writes straight to Postgres, so a hidden button is not a limit.
- **Shared jobs take turns.** Webhooks, emails and repeating tasks are picked by workspace rank, so one busy or broken workspace can't hold up the others.
- **Exports are complete by test.** A database test fails when a new workspace table is neither exported nor listed as left out on purpose.

## Known limits

- The email intake timer and the orphaned-file sweep live in the API process. With several API instances, use one scheduler.
- One email MCP server per API instance; organisations are separated by mailbox label.
- Emails, webhooks and repeating tasks go out when the API's jobs run: every minute with pg_cron calling `/cron/jobs` ([EMAIL.md](EMAIL.md)), once a day with Vercel's own cron alone.
- The copilot's tool loop needs Groq.
