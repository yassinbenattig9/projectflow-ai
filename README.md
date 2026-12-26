<p align="center">
  <img src="brand/png/logo-wordmark-1200.png" alt="ProjectFlow" width="420">
</p>

# ProjectFlow AI

**Service desk, project management and team operations in one workspace, with AI that only acts when you confirm.**

ProjectFlow AI takes a request from the first sentence a user types (or the email they send) to a resolved ticket: the AI suggests the category, priority and title and offers a knowledge-base answer first, Postgres routes the ticket to the best available engineer and runs the SLA clock, and the team plans the follow-up work as tasks and projects, logs time and books leave in the same place. An AI copilot, on the web and by voice on mobile, reads with the user's own permissions and turns requests like "add check the VPN logs to my ticket" into a proposal the user confirms. Web (React), mobile (Flutter), API (Node) and Supabase Postgres, in English and French, light and dark.

---

## Features

A plain-language tour of every screen is in **[docs/feature-guide.html](docs/feature-guide.html)** (open it in a browser). Technical docs are in [docs/](docs).

| Area | What it does |
|---|---|
| **Service desk** | Plain-language request form with AI triage (application, type, priority, title in the user's language) and knowledge-base answers before the ticket is sent. Eight-state lifecycle enforced in Postgres. SLA clocks, escalation and auto-close (pg_cron). Public replies, internal notes, ratings, attachments. |
| **Auto-assignment** | Transparent scoring in SQL: `0.40·skill level + 0.35·free capacity + 0.15·speed on this type + 0.10·idle time`. Only qualified, available engineers under capacity are eligible; otherwise the ticket queues by priority. Approved leave takes people out of routing. |
| **Outside customers** | People without an account write by email, through a branded portal (`/p/<slug>`) or a widget on your own site. They follow and answer their request from a private link. Customer directory, duplicate merging, blocking. |
| **Ticket handling** | Own status names on top of the fixed lifecycle, shared views, canned replies, followers, @mentions, linked and merged tickets, one reply for many tickets about the same problem, bulk changes with undo, multi-step approvals, satisfaction ratings and report. |
| **Work management** | Tasks with a slide-over detail (checklist, sub-tasks, blockers with cycle detection, labels, @mentions, history, time, files), repeating tasks, backlog and sprints with a burndown. A task can be linked to the ticket it is for. Board, List (bulk edit, undo), Calendar and Timeline (critical path, agreed plan, moving a task moves what waits on it) sharing one set of URL filters and saved views. |
| **Projects** | Brief → AI questions → AI plan → manager approval → tasks. Members, milestones, health (computed, with override), planned vs logged hours, project docs with version history, Portfolio. |
| **Knowledge base** | Articles in English and French (AI translation), full-text search ranked in the reader's language, version history with diff, helpful votes with feedback, AI answers grounded only in articles, deflection tracking, articles drafted from resolved tickets. |
| **Time** | Timers (one per person, auto-stop at 10 h), manual entries, categories for non-ticket work, billable flag, weekly timesheets with approval, leave requests with approval and a team calendar, public holidays, contracted hours, capacity and utilisation. |
| **AI copilot** | ⌘J panel on every page. Reads with the user's own permissions through tools (tickets, tasks, KB, projects, workload, time) and cites its sources. Changes are proposals: a card shows exactly what will happen, and the client applies it through the normal database rules after the user confirms. "Add … to my ticket / my tasks" becomes a task whose priority and due date are judged from the request and the linked ticket's priority and deadline. Warns when data contains instructions aimed at the AI. |
| **Voice (mobile)** | Speak to the copilot on iOS or Android, hear the answer, and confirm or cancel a proposal by saying "confirm" / "oui" or "cancel" / "annuler". Hands-free mode keeps listening. |
| **Email intake** | The API reads a support mailbox through any MCP mail server (Gmail, Outlook, IMAP bridge). Requests from known members become tickets, replies in a known thread become comments, anything uncertain waits for a lead, and people are notified. See [docs/EMAIL_INTAKE.md](docs/EMAIL_INTAKE.md). |
| **Automations** | "When … if … then …" rules built as sentences: ticket, task and project triggers, SLA risk, idle and overdue sweeps, business-hours conditions, actions that respect the ticket state machine, dry-run test, run log, loop protection. |
| **Reports** | Service desk (volume, SLA, response and resolution times, reopen rate, CSAT, deflections, agent leaderboard), projects (health, throughput, cycle time, milestone slip, planned vs logged), time, arrivals heatmap. Insights, CSV, print layout, saved and pinned views. |
| **Workspace admin** | Profile and notification preferences, organisation settings (time zone, hours), members and invitation links, teams, skills matrix, service catalog, SLA policies, audit log. |
| **Mobile app** | Flutter app with My work, tickets (new request, thread, replies, status moves, rating), notifications and the voice copilot. See [apps/mobile/README.md](apps/mobile/README.md). |
| **Autopilot** | Drafts the answer to a ticket from cited articles and past tickets. It can send by itself only if a lead turns that on, and holds back anything with a link, number or request the sources don't contain. |
| **Email out** | Replies, notifications, digests and invitations by email in the reader's language, with one-click unsubscribe, bounce handling and replies that come back into the ticket. See [docs/EMAIL.md](docs/EMAIL.md). |
| **Workspaces and plans** | Self-serve signup, several workspaces per person, plans with limits enforced in Postgres, a 14-day trial, Stripe subscriptions. See [docs/BILLING.md](docs/BILLING.md). |
| **Super admin** | The operator's own area: each company's plan, trial, people limit, modules and suspension, behind two-step verification and without access to its content. See [docs/PLATFORM.md](docs/PLATFORM.md). |
| **Sign-in security** | Authenticator app with recovery codes, workspace-wide requirement, device list with remote sign-out, sign-in alerts, joining by verified company domain. |
| **Your data** | Import from Jira, Trello or any CSV with preview and undo; full workspace export; personal data download; account and workspace deletion with a grace period. |
| **Developers** | REST API with scoped keys and OpenAPI, signed webhooks with retries, Slack and Teams messages. Reference at `/developers`. |
| **Platform** | Realtime where it matters, notifications rendered in the reader's language, ⌘K palette with live search across tickets, articles, tasks and projects, Row-Level Security on every table. |

### Screenshots

No screenshots are committed yet. The [feature guide](docs/feature-guide.html) walks through each screen, and the [brand folder](brand/README.md) has the logo and social card.

## Architecture

```mermaid
flowchart LR
  web["Web<br/>React 19 · Vite"]
  mobile["Mobile<br/>Flutter · voice"]
  api["API<br/>Node · Hono"]
  subgraph supa["Supabase"]
    db[("Postgres<br/>RLS · triggers · pg_cron")]
    auth["Auth"]
    st["Storage"]
    rt["Realtime"]
  end
  llm["Groq / Claude"]
  mcp["Email MCP server"]

  web -- "user session" --> db
  mobile -- "user session" --> db
  web -- "JWT" --> api
  mobile -- "JWT" --> api
  api -- "user-bound client (RLS)" --> db
  api --> llm
  api -- "list / read mail" --> mcp
  rt --> web
  rt --> mobile
```

- **Rules live in the database.** State machine, permissions, routing, SLA, automations and storage access are Postgres policies, functions and triggers. The web app, the mobile app, the API and the copilot can't bypass them.
- **The API only does what needs a secret.** It reads through a client bound to the user's JWT, so RLS applies. The service role is used only to store AI results on rows the user could read, to read member sign-in emails for leads, to record email intake, and to clean up orphaned files.
- **AI is optional and bounded.** Structured output through forced tools, validated with zod, invented ids rejected, user content fenced as untrusted, rate limited. Every AI feature has a deterministic fallback, so the app works without a key.
- **Features are plugins.** Each lives in `apps/web/src/features/<name>` and registers its routes, nav, ⌘K search, top-bar widget and panels; its migration, seed, API routes and tests sit in their own files. See [docs/FEATURES.md](docs/FEATURES.md).

More: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (data flows, AI boundaries) and [docs/UML.md](docs/UML.md) (use cases, components, ER, state machines, sequences, deployment).

## Tech stack

| Layer | Stack |
|---|---|
| Web | React 19, Vite, Tailwind v4, React Router 7, TanStack Query, dnd-kit, Recharts, react-markdown, Mermaid |
| Mobile | Flutter, supabase_flutter, speech_to_text, flutter_tts, flutter_markdown |
| API | Node 22, Hono, zod, @modelcontextprotocol/sdk, Anthropic SDK, Groq (OpenAI-compatible API) |
| Database | Supabase: Postgres, RLS, pg_cron, Auth, Storage, Realtime |
| Tests | Vitest, PGlite (Postgres in WebAssembly), flutter_test |
| CI / deploy | GitHub Actions; Docker image for the API; Vercel (or any static host) for the web |

## Quick start

Requirements: Node 22+, pnpm, Docker (for local Supabase). Flutter for the mobile app.

```bash
pnpm install
pnpm db:start                # starts Supabase locally
pnpm db:reset                # applies migrations + seeds
npx supabase status -o env   # copy API_URL, ANON_KEY, SERVICE_ROLE_KEY into the two .env files below
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
pnpm dev                     # web on :5173, API on :8787
```

Add `GROQ_API_KEY` or `ANTHROPIC_API_KEY` to `apps/api/.env` to switch from heuristics to AI (Groq wins when both are set; the copilot's multi-step tool loop uses Groq). For email intake, set one `EMAIL_MCP_*` transport: see [docs/EMAIL_INTAKE.md](docs/EMAIL_INTAKE.md).

Mobile:

```bash
cd apps/mobile
flutter pub get
flutter run --dart-define=SUPABASE_URL=http://127.0.0.1:54321 \
            --dart-define=SUPABASE_ANON_KEY=<publishable key from supabase status> \
            --dart-define=API_URL=http://localhost:8787
```

### Demo seats

Local seed data, all `@atlas.test`, one organisation. The password is in `supabase/seed.sql`; a local build has one-click buttons on the login page (a build that talks to a hosted database never contains the password).

| User | Role |
|---|---|
| `alice` | requester |
| `karim`, `sarah`, `omar` | agents |
| `leila` | manager |
| `sami` | requester, project owner |
| `nadia` | admin |

## Testing

```bash
pnpm typecheck
pnpm test
cd apps/mobile && flutter test && flutter analyze
```

The database tests load every migration and seed into [PGlite](https://pglite.dev) (no Docker) and check the rules as each persona with RLS, column grants and triggers in force: routing, the lifecycle, SLA, projects, tasks and task↔ticket links, knowledge base, time and leave, invitations, automations, storage access, reports, copilot privacy, email intake, isolation between organisations, and an audit of every function exposed to signed-in users. Web tests cover i18n coverage (every string has French, placeholders match), notification types and the pure logic. Mobile tests cover voice intents, spoken text and the ticket moves. CI runs typecheck, tests, the production web build and its size budget, `pnpm audit`, a gitleaks secret scan, Flutter analyze and tests, and Playwright end-to-end tests against a local Supabase on every push to `main` and on pull requests (`.github/workflows/ci.yml`). Run the E2E tests locally with `pnpm --filter @pf/web e2e` against a local build on :5174 (`vite build --mode localstack`, then `vite preview --mode localstack --port 5174`), the API on :8788 and, for the component gallery, `pnpm dev` (`npx playwright install chromium` once).

## Deploy

1. **Database:** create a Supabase project, then `npx supabase link` and `npx supabase db push` (migrations only; seeds are demo data). In Auth settings, set the site URL and add `<web origin>/reset-password` and `<web origin>/invite/**` to the redirect URLs. See [supabase/README.md](supabase/README.md).
2. **API:** `docker build -f apps/api/Dockerfile -t projectflow-api .` and run it with `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `WEB_ORIGIN`, `PORT`, an AI key and, optionally, the `EMAIL_MCP_*` settings. Health check: `GET /health`. Or deploy `apps/api` to Vercel as is: `apps/api/vercel.json` builds it, `api/index.js` serves the app as one function, and a daily Vercel Cron calls `/cron/jobs` (set `CRON_SECRET`). Email intake on Vercel needs `EMAIL_MCP_URL`, since a serverless function can't spawn a local MCP process. See [apps/api/README.md](apps/api/README.md).
3. **Web:** build `apps/web` with `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_URL` (leave `VITE_DEMO_PASSWORD` unset on public builds); `apps/web/vercel.json` sets SPA rewrites, caching and security headers (any static host works with the same rules).
4. **Mobile:** `flutter build ipa` / `flutter build appbundle` with the hosted `--dart-define` values. Store publishing is not set up.

**Self-serve signup.** Anyone can create an account at `/signup` (email and password through Supabase Auth) and then set up a workspace at `/start`: name, time zone and a starter template (IT support, HR, facilities, agency or blank), then optional invite links for teammates. The `create_workspace` RPC makes the creator the workspace's admin and seeds applications, intervention types, SLA policies, KB categories, working hours and two example automations, in English or French. Each person can create one workspace per 24 hours and three in total. If the hosted project requires email confirmation, the signup page shows "check your inbox" and the confirmation link lands on `/start`, so add `<web origin>/start` to the Auth redirect URLs. Signed-in people without a workspace are sent to `/start`; people joining an existing one use their invite link instead.

## Security model

- Row-Level Security on every table; a second organisation sees nothing (tested).
- Column-level grants keep server-controlled fields (SLA dates, AI results, counters) out of clients' reach; triggers enforce the state machines for everyone.
- Security-definer functions use an empty `search_path`, are revoked from `anon`, and must be declared to pass an automated audit test. Changes to configuration and approvals are written to an admin-only audit log.
- AI output is schema-validated, ids are checked, untrusted text is fenced, and the copilot can only propose; the user's own session applies the change.
- A workspace that requires two-step verification is closed to a password-only session in Postgres itself, not only in the interface.
- Rate limits and daily AI quotas (per user, plus a global daily budget) counted in Postgres, so they hold across serverless instances; tune them in the `quota_limits` table, no env vars needed. 1 MB request bodies; CORS restricted to the web origin; an enforced Content-Security-Policy and security headers.

Details and the vulnerability reporting process: [docs/SECURITY.md](docs/SECURITY.md).

Operations (backups and restore, key rotation, switching AI or email off, incidents, deploy and rollback, logs): [docs/RUNBOOK.md](docs/RUNBOOK.md).

## Project structure

```
apps/
  web/          React SPA (features in src/features/<name>)
  api/          Node + Hono API (routes/, lib/, jobs/, *.db.test.ts)
  mobile/       Flutter app (lib/, test/)
supabase/
  migrations/   schema, RLS, triggers, RPCs, cron jobs, storage policies
  seed.sql      demo organisation and users
  seeds/        per-feature demo data
brand/          logo (SVG + PNG), colours, usage rules
docs/           architecture, UML, security, runbook, features, email intake, feature guide
.github/        CI workflow
```

## Roadmap and known limits

- The email intake timer and the orphaned-file sweep run in the API process (or the daily cron). With several long-running instances, move the jobs to one scheduler. Rate limits are already shared through Postgres.
- Payments, outgoing email, bot protection and Google/Microsoft sign-in stay off until their keys are set. They are tested against stand-ins, not the real services.
- The timeline shows the first 1,000 dated tasks. Undoing a bulk change doesn't undo what automations did because of it.
- Not built: SAML single sign-on, SCIM, custom roles, own branding, company goals.
- One email MCP server per API instance; organisations are separated by mailbox label.
- The copilot's tool loop needs Groq; with only an Anthropic key, the copilot falls back to its command parser.
- Mobile store publishing is not set up, and the mobile app loads its fonts from Google on first start.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

All rights reserved. No license file is included; contact the author before reusing the code.
