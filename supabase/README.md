# Supabase: schema, rules and seeds

Everything the database enforces lives here: tables, Row-Level Security, column grants, triggers, RPCs, pg_cron jobs and Storage policies. Clients (web, mobile, API) rely on it rather than repeating the rules.

## Migrations

Applied in order by `supabase db reset` (local), `supabase db push` (hosted) and the PGlite test harness.

| File | What it adds |
|---|---|
| `20261220000001_core.sql` | Organisations, profiles, memberships and roles, catalog (applications, intervention types), skills, SLA policies, tickets with the 8-state machine, comments, events, routing, SLA monitor (`pf-sla-monitor`, every minute), projects, tasks, notifications, RLS helpers. |
| `20261220000002_hardening.sql` | Column-level grants, stricter ticket and project guards, routing that respects release and capacity, leads notified on escalation. |
| `20261220000003_advisors.sql` | Fixes from the Supabase security and performance advisors: fixed `search_path`, split policies, indexes. |
| `20261220000004_routing_scores.sql` | `routing_scores()`: one scoring function for routing and the "why this engineer" panel. |
| `20261220000005_avatar_default.sql` | Default avatar colour in the brand palette. |
| `20261221000010_admin.sql` | Organisation settings (time zone, hours, capacity), invitations, teams, lead editing of catalog / skills / SLA, notification preferences, audit log (`audit_row`). |
| `20261221000020_work.sql` | Task details (labels, checklists, dependencies with cycle check, comments with mentions, history), project members, dates, milestones, `on_hold` / `cancelled`, health, portfolio. |
| `20261221000030_kb.sql` | Knowledge base: categories, articles (en/fr), versions, votes, full-text search, deflections. |
| `20261221000040_time.sql` | Time entries and timers, categories, holidays, weekly timesheets, leave with approval, capacity; `pf-stale-timers` and `pf-leave-availability` jobs. |
| `20261222000050_copilot.sql` | Private copilot threads and messages. |
| `20261222000060_automations.sql` | Automation rules (validated JSON), engine with loop protection, run log, `pf-automations` job (every 5 minutes). |
| `20261222000070_files.sql` | Private `attachments` Storage bucket and policies, attachment rows, project docs with versions. |
| `20261222000080_reports.sql` | Report functions (security invoker), saved and pinned report views. |
| `20261222000090_perf.sql` | `staff_orgs()` to evaluate ticket RLS once per statement. |
| `20261222000100_hardening.sql` | `storage_orphans()` for the API's orphaned-file cleanup. |
| `20261223000110_task_ticket_link.sql` | `tasks.ticket_id`: a task can point at a ticket in the same org that its author can read. |
| `20261223000120_email_intake.sql` | Email intake settings and processed messages, `email_intake_record` (service role) and `email_intake_decide` (leads). |

## Seeds

`config.jsonc` loads `seed.sql` and then `seeds/*.sql` after migrations on `supabase db reset`. They create one demo organisation with seven users (requester, three agents, manager, a requester who owns a project, admin), tickets, tasks, projects, KB articles in both languages, time and leave, automations, files, report data and email intake settings. Feature seeds in `seeds/` are written to be idempotent (`on conflict do nothing`).

The demo password is in `seed.sql`. Seeds are demo data: never run them against a production project.

## How the rules work

- Every business table has `org_id` and RLS enabled. Policies are `to authenticated` and use the helpers `is_member(org)`, `is_staff(org)`, `is_lead(org)`, `my_role(org)`, `shares_org(user)`. Roles: `requester`, `agent`, `manager`, `admin` (staff = agent, manager, admin; lead = manager, admin).
- Clients write only the columns granted to them (`grant insert (...)`, `grant update (...)`).
- Triggers enforce state machines and business rules (tickets, projects, timesheets, leave, timers, task links) and write history, notifications and audit rows.
- System actions (routing, SLA, automations, email intake) set `pf.system` so the guards know the change is not a user's.
- Security-definer functions set `search_path = ''`, revoke execute from `public` and `anon`, and are granted to `authenticated` only when the app calls them. Each one exposed to signed-in users is declared on a `-- @exposes:` line in its migration.

## Tests

The rules are tested without Docker: `apps/api/src/test/db.ts` loads every migration and seed into [PGlite](https://pglite.dev), stubbing only the Supabase platform pieces (auth schema, API roles, pg_cron, Realtime publication, Storage). Tests in `apps/api/src/*.db.test.ts` run queries as each persona with RLS in force.

```bash
pnpm --filter @pf/api test
```

## Local development

```bash
pnpm db:start                 # supabase start (Docker)
pnpm db:reset                 # migrations + seeds
npx supabase status -o env    # URLs and keys for the .env files
```

Studio runs at http://127.0.0.1:54323. Add a migration with `npx supabase migration new <name>` and follow the conventions in [docs/FEATURES.md](../docs/FEATURES.md).

## Apply to a hosted project

```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>
npx supabase db push          # migrations only, no seeds
```

The core migration runs `create extension if not exists pg_cron` and schedules the jobs. Then, in the dashboard, set the Auth site URL to the web origin, and add `<web origin>/reset-password` and `<web origin>/invite/**` to the redirect URLs.
