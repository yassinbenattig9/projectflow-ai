# Runbook

What to do when something breaks, and the routine operations: backups, key rotation, kill switches, deploys. Production has three parts:

| Part | Where | Deployed from |
|---|---|---|
| Database, Auth, Storage, Realtime | Supabase project (see `npx supabase projects list`; the repo is linked with `npx supabase link`) | `supabase/migrations` via `npx supabase db push` |
| API (Hono) | Vercel project for `apps/api` (`api/index.js` entry, daily cron `GET /cron/jobs`) | `apps/api` via Vercel |
| Web (static SPA) | Vercel project for `apps/web` | `apps/web` via Vercel |

Keep this page short and true: if you change a procedure, change it here in the same pull request.

## Incident checklist

1. **Confirm and scope.** Which part is failing: web loads? `GET <api>/health` answers `{ ok: true }`? Supabase status page and the project's dashboard health? One organization or all?
2. **Open an incident note** (time, symptom, who is on it). Write down every action with its time as you go.
3. **Stop the bleeding before diagnosing.** Use the kill switches below: [AI off](#switch-ai-off-fast), [email intake / outbox paused](#pause-email-intake-and-the-outbox), or [roll back the deploy](#roll-back). A bad migration is the exception: do not reset anything, see [restore](#backups-and-point-in-time-restore).
4. **Suspected leaked key or account takeover:** [rotate the key](#rotating-keys) first, then read the audit log (Settings › Audit log, table `audit_log`) and the Supabase Auth logs for what it was used for.
5. **Read the logs** (see [where logs live](#where-logs-live)) around the first failure.
6. **Fix forward or roll back**, then verify: sign in, create a ticket, reply, move a task (the same path as the E2E tests in `apps/web/e2e`).
7. **Tell affected customers** what happened and what data, if any, was affected. Personal data breaches: the DPO decides on notification (GDPR: 72 hours to the authority).
8. **Write the post-mortem** within a week: timeline, root cause, what made it worse, follow-ups with owners. Add a test or a check so it can't recur silently.

## Backups and point-in-time restore

- **Daily backups** are taken by Supabase on paid plans (Dashboard › Database › Backups); free projects have none, so production must be on a paid plan.
- **Point-in-time recovery (PITR)** is an add-on (Dashboard › Database › Backups › Point in time). With it you can restore to any second in the retention window. Turn it on for production.
- **Restoring replaces the whole database** and causes downtime; data written after the restore point is lost. Before restoring:
  1. Pause writers: [AI off](#switch-ai-off-fast), [email paused](#pause-email-intake-and-the-outbox), and consider putting the web in maintenance by rolling it back to a static notice or pausing the Vercel project.
  2. Take a logical dump of the current state so nothing is lost for good: `npx supabase db dump --linked -f before-restore.sql` (schema) and `npx supabase db dump --linked --data-only -f before-restore-data.sql` (data). Store it encrypted; it holds personal data.
  3. Restore from the dashboard (backup or PITR timestamp).
  4. Check `supabase_migrations.schema_migrations` matches the migrations you expect, then re-apply anything newer with `npx supabase db push`.
- **Storage files** (attachments, docs) are not part of a database restore. Rows that point at deleted objects are swept by the storage GC; objects deleted after the restore point are gone.
- **One table or one organization** wrong (a bad bulk update): prefer restoring a PITR copy to a *new* project and copying the rows back with SQL over restoring production.
- Rehearse a restore to a scratch project once a quarter; note how long it took here.

## Rotating keys

Rotate on a schedule (yearly) and immediately when a key may have leaked (committed, pasted in a chat, laptop lost, person with access left). After each rotation, redeploy and check `<api>/health` and a sign-in.

| Secret | Lives in | Rotate |
|---|---|---|
| Supabase **service role** / secret key | API Vercel env `SUPABASE_SERVICE_ROLE_KEY` | Dashboard › Project Settings › API Keys: create a new secret key, set it in the API's Vercel env (Production), redeploy the API, then revoke the old key. On projects still on the legacy JWT keys, rolling the JWT secret also invalidates the anon key and every session: set the new anon key in both Vercel projects (`SUPABASE_ANON_KEY` for the API, `VITE_SUPABASE_ANON_KEY` for the web, then rebuild) and expect everyone to sign in again. |
| Supabase **anon / publishable** key | API `SUPABASE_ANON_KEY`, web `VITE_SUPABASE_ANON_KEY` (baked in at build) | Public by design (RLS protects data), so rotate only with the JWT secret or when moving to new publishable keys. The web must be rebuilt. |
| **Groq** API key | API Vercel env `GROQ_API_KEY` | Groq console › API Keys: create a new key with a spending limit, set it, redeploy the API, delete the old key. `ANTHROPIC_API_KEY` works the same way. |
| **Vercel** env and tokens | Vercel › Project › Settings › Environment Variables; personal/team tokens under Account › Tokens | Change the variable, then **redeploy** (env changes apply only to new deployments). Revoke CI or personal tokens that may have leaked. |
| **Google OAuth** client (if Google sign-in or Gmail access is enabled) | Supabase Dashboard › Authentication › Providers › Google; Google Cloud Console › APIs & Services › Credentials | In Google Cloud, add a new client secret to the OAuth client, paste it into the Supabase Google provider, save, test a Google sign-in, then delete the old secret. A Gmail MCP server keeps its own OAuth token on its host: re-run its sign-in there. |
| `CRON_SECRET` | API Vercel env | Generate `openssl rand -hex 32`, set it, redeploy the API. Vercel Cron sends it automatically; anything else calling `/cron/jobs` gets 401 until updated. |
| Email MCP token | API env `EMAIL_MCP_TOKEN` / `EMAIL_MCP_<SOURCE>_TOKEN` and the MCP server's config | Change both sides, redeploy the API. |

Never put a secret in the repo, a migration, a seed or a `VITE_*` variable (those ship to every browser). CI runs gitleaks on the whole history.

## Switch AI off fast

Pick the fastest that fits; none needs a migration.

- **All AI, instantly, no deploy:** set a tiny global budget in the database (service role or SQL editor). The check constraint needs a positive number, so use 1:
  ```sql
  update public.quota_limits set global_per_day = 1 where kind in ('ai', 'copilot');
  ```
  The API answers 429 "AI is paused until tomorrow" once today's single call is used. Undo by restoring the defaults (`20000` for `ai`, `5000` for `copilot`, see `supabase/migrations/20261224000200_ai_quota.sql`). Note: if the quota call itself errors, the API allows the request (availability over strictness), so also keep a spending cap on the provider key.
- **Back to heuristics (fallback mode):** remove `GROQ_API_KEY` (and `ANTHROPIC_API_KEY`) from the API's Vercel env and redeploy. Every AI feature keeps working with its deterministic fallback; `/health` then shows `ai: false`.
- **Provider side:** revoke the key in the Groq console. Calls then fail and the features fall back per request; prefer the two options above, which fail cleanly.

## Pause email intake and the outbox

- **One organization:** a lead turns off "Read the mailbox" in the app (Email intake), or `update public.email_intake_settings set enabled = false where org_id = '<org>';`.
- **Everyone, reading:** unset the `EMAIL_MCP_*` transport variables (`EMAIL_MCP_URL` / `EMAIL_MCP_COMMAND`, or `EMAIL_MCP_SOURCES`) on the API and redeploy. The Node server then starts no intake timer, and the cron finds no mail server.
- **Everyone, sending (outbox):** set `EMAIL_MCP_SEND_TOOL=none` (or `EMAIL_MCP_<SOURCE>_SEND_TOOL=none`) and redeploy. Caution: queued replies are then marked `skipped` with a reason, not kept queued; after the incident, re-queue the ones you still want to send (`update public.email_outbox set status = 'queued', next_attempt_at = now() where status = 'skipped' and created_at > '<incident start>';`). `failed` rows can be retried by a lead from the app.
- Mail credentials live only in the MCP server's own configuration: to cut access completely, stop that server or revoke its account token at the mail provider.

## Deploy

Normal path: merge to `main` after CI is green (typecheck, unit and DB tests, web build and size budget, audit, gitleaks, Flutter, Playwright E2E). Then:

1. **Database first**, and only additive changes in the same release as code that needs them:
   ```bash
   npx supabase link --project-ref <ref>   # once per machine
   npx supabase db push --dry-run          # read the list of migrations it will apply
   npx supabase db push
   ```
   Never edit a migration that is already applied; write a new one. Seeds are demo data and are never pushed.
2. **API:** `cd apps/api && npx vercel --prod` (or the Git integration deploys `main`). Check `<api>/health`.
3. **Web:** `cd apps/web && npx vercel --prod`. Never set `VITE_DEMO_PASSWORD` on a public build. Check sign-in and one ticket.

## Roll back

- **Web or API:** `npx vercel rollback` from `apps/web` or `apps/api` (or Vercel › Deployments › a previous deployment › Promote to Production). Instant, no rebuild. A rolled-back deployment keeps the env it was built with; the API reads env at runtime, the web had it baked in.
- **Database:** there is no automatic down-migration. Write a new migration that reverts the change and `db push` it. If data was damaged, see [restore](#backups-and-point-in-time-restore). Because migrations are additive, rolling back code alone is usually enough.
- After a rollback, stop the bad commit from going out again (revert it on `main`).

## Where logs live

| What | Where |
|---|---|
| API requests, errors (`console.error` from `onError`), job output (`email-intake`, `email-outbox`, `autopilot`, quota warnings) | Vercel › API project › Logs (runtime logs; short retention, add a log drain for longer). Local: the terminal running `pnpm dev`. |
| Daily cron runs (`/cron/jobs`) | Vercel › API project › Cron Jobs, then its logs |
| Builds and deploys | Vercel › each project › Deployments |
| Browser crashes | Sent to `VITE_ERROR_ENDPOINT` when set (message, stack, path, release; no user data) |
| Database, Auth, Storage, Realtime, PostgREST | Supabase Dashboard › Logs (Postgres, Auth, API gateway); `npx supabase inspect db ...` for locks, bloat, long queries |
| Who changed what | In the app: Settings › Audit log (admins), table `audit_log`; email decisions in `email_messages`, replies in `email_outbox` |
| AI usage and quotas | Settings › AI usage (admins); tables `quota_limits`, `quota_usage` |
| CI | GitHub › Actions; E2E failures upload a `playwright-report` artifact |
