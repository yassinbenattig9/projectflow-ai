# ProjectFlow API (`@pf/api`)

Node + Hono service for everything that needs a secret: AI endpoints, the copilot, member account data, email intake through MCP, and orphaned-file cleanup. Normal reads and writes do not go through it: the web and mobile apps talk to Supabase directly.

## Run

```bash
cp .env.example .env          # then fill the Supabase keys from `npx supabase status -o env`
pnpm --filter @pf/api dev     # tsx watch, port 8787
pnpm --filter @pf/api test    # vitest: unit tests + database rules on PGlite
pnpm --filter @pf/api build   # tsc -> dist/
```

Docker (from the repo root): `docker build -f apps/api/Dockerfile -t projectflow-api .` The image runs as the `node` user, exposes 8787 and has a health check on `/health`.

## Endpoints

All routes except `/health` need `Authorization: Bearer <Supabase access token>`. The token is verified with Supabase Auth, and queries run through a client bound to it, so RLS applies. `/ai/*` is limited to 30 requests per user per minute.

| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | `/health` | public | `{ ok, ai, provider }` |
| POST | `/ai/triage` | member | Suggest intervention type, application, priority and title for request text (`orgId`, `text`, `lang`). |
| POST | `/ai/tickets/:id/estimate` | anyone who can read the ticket for the first estimate; staff to re-estimate | Estimate hands-on minutes from similar resolved tickets; stores `estimated_minutes`, `ai_confidence`, `ai_reasoning`. |
| POST | `/ai/tickets/:id/summary` | staff | Summary of the public thread; stored in `tickets.ai_summary`. |
| POST | `/ai/tickets/:id/reply` | staff | Draft reply to the requester (never sent automatically). |
| POST | `/ai/projects/:id/clarify` | project owner, project in `draft` / `changes_requested` | 3–5 clarifying questions. |
| POST | `/ai/projects/:id/analyze` | project owner, same states | Plan: modules, risks, tasks, Mermaid class diagram, estimate; stored in `projects.ai_analysis`. |
| POST | `/ai/kb/answer` | member | Answer grounded only in KB articles the caller can read, with citations. |
| POST | `/ai/kb/translate` | staff | Translate an article to the other language (en/fr). |
| POST | `/ai/kb/draft-from-ticket` | staff | Draft a KB article from a resolved or closed ticket. |
| POST | `/ai/copilot/chat` | member | One copilot turn: tool loop with the caller's permissions, returns the answer and proposals. Extra limit: 10 turns per user per minute. |
| GET | `/v1/admin/members?orgId=` | manager, admin | Sign-in email and last sign-in for each member (read from `auth.users`). |
| GET | `/v1/email/status?orgId=` | manager, admin | Whether a mail MCP server is configured, and its transport. |
| POST | `/v1/email/check` | manager, admin | Run email intake for the org now (once per 30 s per org). |

AI endpoints return `source: "ai"` or `"fallback"` (`/ai/kb/answer` returns `"none"` when no article matches). Without an AI key the fallback is deterministic code in `src/lib/heuristics.ts`, `src/lib/copilot/command.ts` and the route files.

## Environment

From `.env.example`. Never commit `.env`.

| Variable | Required | Meaning |
|---|---|---|
| `SUPABASE_URL` | yes | Supabase API URL (local: `http://127.0.0.1:54321`). |
| `SUPABASE_ANON_KEY` | yes | Publishable (anon) key, used for the JWT-bound client. |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Service role key. Server only. |
| `PORT` | no | Default `8787`. |
| `WEB_ORIGIN` | no | Allowed CORS origin(s), comma-separated. Default `http://localhost:5173`. |
| `GROQ_API_KEY` | no | Groq key. Used when set (also required for the copilot's tool loop). |
| `ANTHROPIC_API_KEY` | no | Claude key, used for structured AI calls when no Groq key is set. |
| `EMAIL_MCP_URL` | no | Streamable HTTP endpoint of a mail MCP server. |
| `EMAIL_MCP_TOKEN` | no | Bearer token for that endpoint. |
| `EMAIL_MCP_COMMAND`, `EMAIL_MCP_ARGS` | no | Start the mail MCP server as a stdio child process instead. |
| `EMAIL_MCP_LIST_TOOL`, `EMAIL_MCP_LIST_ARGS` | no | List tool name and JSON args template (`{label}`, `{since}`, `{sinceUnix}`, `{limit}`). |
| `EMAIL_MCP_READ_TOOL`, `EMAIL_MCP_READ_ID_ARG` | no | Read tool name and its id argument. |
| `EMAIL_INTAKE_INTERVAL_MIN` | no | Minutes between intake runs. Default `5`. |
| `EMAIL_INTAKE_MAX_PER_RUN` | no | Messages per run. Default `20`, max `100`. |

Models: Groq `openai/gpt-oss-20b` (fast) and `openai/gpt-oss-120b` (balanced, deep); Claude `claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`. Set in `src/lib/ai.ts`.

## Layout

```
src/
  app.ts               middleware (CORS, secure headers, body limit, auth, AI rate limit), core AI routes, route registry, /cron/jobs
  server.ts            local Node server: starts app.ts and the job timers
  routes/              feature routes, each default-exports (app) => void: admin, copilot, email, kb
  lib/ctx.ts           env, service-role client, body() validation, role helpers
  lib/ai.ts            structured() for Groq / Claude, untrusted() fencing
  lib/heuristics.ts    fallbacks and bounds
  lib/copilot/         tool loop (Groq), tools and proposals, deterministic command parser and criticality judge
  lib/email.ts         MCP client, result normalisation, email cleaning, classification
  jobs/email-intake.ts intake pipeline and timer
  jobs/storage-gc.ts   hourly orphaned-file sweep
  test/db.ts           PGlite harness: every migration and seed, personas, as(user, tx => ...)
  *.db.test.ts         database rule tests per feature
scripts/
  email-fixture-server.mjs, email-fixture.json   tiny stdio MCP server for the local email demo
```

## Jobs

Both start with the server (not under `NODE_ENV=test`) and run in-process:

- **Email intake**: only when `EMAIL_MCP_URL` or `EMAIL_MCP_COMMAND` is set. First run 15 s after start, then every `EMAIL_INTAKE_INTERVAL_MIN` minutes. See [docs/EMAIL_INTAKE.md](../../docs/EMAIL_INTAKE.md).
- **Storage GC**: first run after 60 s, then hourly; deletes up to 500 Storage objects per run that have no `attachments` row.

With several API instances, move both to one scheduled job, and the rate limits to shared storage.
