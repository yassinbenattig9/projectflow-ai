# Security

## Threat model summary

**Assets:** tickets and their threads (including internal notes), time and leave records, project plans, KB drafts, private copilot conversations, email contents, attachments, member accounts, and the service-role and AI keys held by the API.

**Actors and trust levels:**

| Actor | Trust |
|---|---|
| Signed-in member | Trusted only for their role in their own organisation (`requester` < `agent` < `manager` / `admin`). |
| Member of another organisation | Untrusted for this organisation's data. |
| Anonymous visitor | Can reach the landing page, sign-in, sign-up, password reset and invitation preview only. |
| Content authors (ticket text, emails, KB, uploaded files) | Untrusted input, including for the AI. |
| LLM provider | Trusted to process the prompts sent to it; its output is untrusted until validated. |
| Email MCP server | Trusted with mailbox credentials; its output (email content) is untrusted. |

**Main threats considered:**

1. A member reads or changes data outside their role or organisation (broken access control).
2. A client writes server-controlled fields (SLA dates, AI results, counters, status moves the state machine forbids).
3. Prompt injection through ticket text, email or KB content that makes the AI leak data or act.
4. Abuse of AI endpoints (cost, denial of service).
5. A leaked secret in the repository or the client bundle.
6. File upload abuse (oversize, executable types, reading other people's files).
7. One organisation receiving another organisation's email.

## Controls

### Access control in the database

- RLS is enabled on every table in `public`. Policies are `to authenticated` and use `public.is_member`, `is_staff`, `is_lead`, `my_role`, `shares_org`.
- Column-level `grant insert (...)` / `grant update (...)` limit what clients can write. Table-wide grants are revoked where some columns must stay server-controlled.
- Triggers enforce business rules for every caller: the ticket state machine (`ticket_transition_allowed`), reassignment (managers only), rating (the requester, on a closed ticket), project lifecycle (`projects_guard`, `set_project_status`), timesheet and leave decisions (a lead cannot approve their own), one running timer per person, task-to-ticket links within the same org and only to a readable ticket (`tasks_check_ticket`).
- Security-definer functions use `set search_path = ''` and fully qualified names, revoke execute from `public` and `anon`, and are granted to `authenticated` only when the app calls them. Every such function must be declared on a `-- @exposes:` line in its migration; `apps/api/src/db.test.ts` fails if an exposed function is undeclared.
- Report functions are security invoker, so a report never counts more than the caller could read row by row.
- Copilot threads and messages are readable only by their owner, admins included.
- Email intake: `email_intake_record` is executable only by the service role; `email_intake_decide` only by leads of the email's org. Each mailbox label is unique across organisations and is a plain name with no search syntax (database constraints); `EMAIL_INTAKE_MAILBOXES` lets the operator restrict which labels may be read.

### Tested

`pnpm test` loads every migration and seed into PGlite and runs the rules as each persona with RLS, column grants and triggers in force, including isolation between two organisations, copilot privacy, storage access and the audit of exposed functions.

### API

- `/ai/*` and `/v1/*` require a Supabase JWT, verified with Supabase Auth on each request. Queries then run through a client bound to that JWT, so RLS applies.
- The service role is used only after an explicit permission check, for: AI result columns, member sign-in emails (leads only), email intake recording, orphaned-file cleanup.
- Input validated with zod; request bodies capped at 1 MB; CORS limited to `WEB_ORIGIN`; `secureHeaders()` on every response; errors return a generic message for unexpected failures.
- Rate limits are counted in Postgres (`consume_quota`, table `quota_limits`) and shared by every instance: AI, copilot, email checks, domain checks.

### AI

- Structured output through one forced tool call, validated with zod; any failure falls back to deterministic code.
- Untrusted text is wrapped in `<untrusted>` blocks with every `<` replaced, so the block cannot be closed from inside; the system prompt says to treat it as data.
- Ids returned by the model are checked against data the caller can read.
- Internal notes never reach summaries or suggested replies; the estimate prompt never contains other tickets' text.
- The copilot cannot write: it proposes, and the user confirms; the client applies the change with the user's session. Content that looks like instructions to the AI raises a visible caution. Answers lose links to records the copilot did not read.

### Files

- One private Storage bucket, `attachments`: 25 MB per file and a MIME allowlist (images, PDF, text, CSV, Markdown, JSON, ZIP, Office documents).
- Storage policies make a file readable exactly when its parent (ticket, comment, task, project, KB article, project doc) is readable.
- Orphaned objects are removed hourly by the API (`storage_orphans()` + Storage API).

### Email intake

- Mail credentials stay in the MCP server's configuration, never in ProjectFlow's env or database.
- A stdio MCP server is started with a minimal environment, so it never receives the API's Supabase or AI keys.
- Email bodies are stripped of quoted replies and fenced as untrusted before classification. Only known members' confident requests become tickets automatically; everything else waits for a lead.

### Web

- `apps/web/vercel.json` sets `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, and a `Permissions-Policy` that disables camera, geolocation and microphone.
- User Markdown is rendered with `react-markdown`, never `dangerouslySetInnerHTML`.
- The web bundle contains only the Supabase URL, the publishable (anon) key and the API URL.

### Secrets

- `.env*` files are git-ignored except `*.example`. The examples contain no values.
- The demo password is in `supabase/seed.sql` and applies only to local seed data. Do not run the seeds against a production project.

## Accounts and sign-in

Code: `supabase/migrations/20261224000400_security.sql`, `apps/web/src/features/security/`, `apps/api/src/routes/security.ts`. Tests: `apps/api/src/security.db.test.ts`.

### The session gate

A browser token carries a `session_id`. `session_state()` says `ended` (the session was signed out), `code` (the person has an authenticator, this session has only the password), `single` or `strong`. The first two reach nothing but the person's own profile, the RPCs that finish the sign-in and sign out. It is enforced in the database, so direct REST calls meet it too:

1. `my_role`, `is_member`, `member_orgs`, `staff_orgs` answer "nothing" (`is_staff` and `is_lead` follow);
2. a restrictive `session_gate` policy on every table with an `org_id`;
3. a trigger refuses their writes, also through definer functions.

**A later migration that adds a table with an `org_id` must end with `select public.security_guard_tables();`.** API keys and jobs act with claims that hold no `session_id`: the gate does not apply to them.

### Two-step verification

- TOTP through Supabase Auth. Ten recovery codes, stored hashed, five wrong tries per 15 minutes. A recovery code removes the authenticator (all ten codes die with it) and signs the other devices out: it lets the person in, then they enrol the new phone.
- Turning it off, or making new codes, needs a code entered in the last 10 minutes. A trigger on `auth.mfa_factors` enforces it for Auth's own API as well.
- An admin can require it for a workspace, with 0 to 90 days of delay, once they use it themselves. After the delay that workspace is closed to members without it; their other workspaces are not affected.
- **Reset rule.** An admin may reset the authenticator of someone who belongs to *their workspace only*, with a fresh code of their own. The authenticator protects the whole account, so the admin of one workspace must not be able to weaken access to another. A person in several workspaces uses a recovery code, or asks the operator, who checks their identity and runs `select public.security_drop_factors('<user id>');` in the SQL editor.

### Sessions, passwords, email address

- People see their sessions with device and last use, and end one or all others. An ended session stops at once, although its token is valid for up to an hour.
- A sign-in from a device and network never seen for the account sends an email. So do a password change, an address change (to the old address) and turning two-step verification off.
- New passwords: 10 characters. Older, shorter ones keep working for sign-in (Supabase documented behaviour, not tested here). Changing it asks for the current one and ends the other sessions.
- An address change needs a sign-in of the last 10 minutes and both mailboxes.
- Google and Microsoft: Supabase links a provider identity to an existing account only when the provider reports the address as verified. Microsoft needs the `xms_edov` claim for this; without it a tenant admin could claim any address.

### Audit log

Sign-ins, wrong passwords and codes, password, address, two-step and session changes, exports and settings, with IP address and device. Failures are recorded for existing accounts only and the visitor gets the same answer either way. Admins read, filter and export it as CSV. Each workspace keeps everything or a number of days (90 or more); a nightly job erases the rest, except removals of members, which stop a removed person from coming back through a domain.

### Joining through a company domain

An admin adds a domain, publishes a TXT record `_projectflow.<domain>` holding `projectflow-verify=<token>`, and the API checks it. Then people whose *confirmed* address is exactly at that domain may join, always as requesters. Public email providers are refused. The proof is not checked again later: remove a domain you no longer own.

### Hosted settings (Supabase dashboard, Authentication)

| Setting | Value |
|---|---|
| Sign In / Providers › Email: Confirm email | On. Domain join ignores accounts that were never sent a confirmation |
| Email: Secure email change | On |
| Email: Secure password change | Off: it emails a code the app has no field for. The next line replaces it |
| Email: Require current password when updating | On |
| Email: Minimum password length | 10 |
| Email: Prevent use of leaked passwords | On (Pro plan and above) |
| Multi-Factor: TOTP | Enabled (enrol and verify) |
| Allow manual linking | Off |
| Hooks: Password verification attempt, MFA verification attempt | Postgres, `public.auth_attempt_hook` (Team plan and above). Without them wrong passwords and codes are not in the audit log; everything else is |
| Attack Protection: CAPTCHA | Turnstile and its secret, **after** a web build with `VITE_TURNSTILE_SITE_KEY` is live: it also applies to sign-in |
| URL Configuration | Site URL = the web origin; redirect URLs `<origin>/login**`, `/signup`, `/start`, `/invite/**`, `/reset-password`, `/app/**` |

Google: in Google Cloud, create an OAuth web client with redirect URI `https://<project ref>.supabase.co/auth/v1/callback`, paste its id and secret in Providers › Google, then build the web app with `VITE_AUTH_GOOGLE=1`.

Microsoft: in Entra, register an app (any organisation and personal accounts) with the same redirect URI and a client secret; under Token configuration add the optional claims `email` and `xms_edov` to the ID token; fill Providers › Azure; build with `VITE_AUTH_MICROSOFT=1`.

## Known gaps

- The mobile app has no code screen: someone with two-step verification signs in there and sees no data.
- Passkeys, SAML and SCIM are not offered.
- The mobile app stores the Supabase session with the `supabase_flutter` defaults.

## Audit results

**Date:** 2026-12-22. **Scope:** every migration and seed (RLS, column grants, security-definer functions, triggers, Storage, Realtime), the API (auth, service-role use, validation, limits, errors, email MCP client, AI and copilot paths), the web app (Markdown, links, redirects, bundle contents, headers), the mobile release config, and a secret scan of every file that would be committed (`.gitignore` applied, scanned in a scratch copy).

**Secret scan:** clean. No AI keys, Supabase secret or service-role keys, JWTs, private keys, hosted project URLs or personal emails in tracked files; `.env*` files are ignored and the examples are empty. The one credential found is the demo password (see the public-demo recommendation below).

| ID | Severity | Area | Finding | Status |
|---|---|---|---|---|
| S-1 | High | Demo / auth | The demo password is in `supabase/seed.sql` and in the web login page's one-click buttons (so it is also in the deployed JS bundle). The hosted project uses the same users, so anyone can sign in to the hosted demo, as an admin too, and spend AI calls. `/login?as=<persona>` signs a visitor in without a click. | Recommended (owner decides) |
| S-2 | Medium | Email intake | A lead's mailbox label went into the MCP search query (`label:{label}`) as-is. Search syntax (`x OR in:anywhere`) or another label could read mail outside the org's label, including other organisations' mail on the shared mailbox. | Fixed: labels are plain names (constraint in `20261223000130_security.sql`, form `pattern`), and the operator can restrict labels with `EMAIL_INTAKE_MAILBOXES` |
| S-3 | Medium | Email intake | The sender's identity is the `From` header, which can be forged. A forged member address can file a ticket as that member, or add a comment as staff to a ticket in a known email thread. | Fixed: a sender is matched to a member only when the MCP server's `Authentication-Results`/`Received-SPF` show an aligned DMARC, DKIM or SPF pass, or a lead turns on *Trust unverified senders* (off by default, with a warning); otherwise `needs_review` ("Sender could not be verified"). Gmail's MCP server exposes no such headers, so its senders always go to review (docs/EMAIL_INTAKE.md) |
| S-4 | Medium | API / AI cost | `POST /ai/triage` called the model for any signed-up account, member or not (sign-up is open). | Fixed: membership is checked first |
| S-5 | Low | API | Unexpected database errors were returned to the client as raw Postgres messages (estimate, summary, analyse, member accounts). | Fixed: logged server-side, generic `Internal error` to the client |
| S-6 | Low | Database | `TRUNCATE` (which skips RLS) was granted to `anon` and `authenticated` by default privileges. Not reachable through PostgREST. | Fixed: revoked (defense in depth) |
| S-7 | Low | API / AI cost | Rate limits were per user and per process, with no global AI budget. | Fixed (`20261224000200_ai_quota`): limits are counted in Postgres (`consume_quota`, service role only) and shared by every instance: per user 30 AI requests a minute and 500 a day, 10 copilot turns a minute and 200 a day, a global daily budget of 20 000 AI requests and 5 000 copilot turns, one email "Check now" per organization per 30 s. Tunable in `quota_limits`; admins see today's usage under Settings › AI usage. If the quota call itself fails the request is allowed and logged (availability over strictness; keep a spending cap on the provider key) |
| S-8 | Low | Web | No Content-Security-Policy. React escapes output and Markdown drops raw HTML and `javascript:` links, so this is defense in depth. | Fixed: `apps/web/vercel.json` enforces a full policy. The two inline scripts are allowed by their sha256 hash: recompute it when one changes, and add the origin when a page starts to load from somewhere new |
| S-9 | Low | Auth config | Email confirmation is off in `supabase/config.jsonc`; on a hosted project this lets anyone register any address. Invitations still need the secret token. | Recommended: turn confirmations on in the hosted project (see Hosted settings) |
| S-10 | Info | Web | KB articles (staff-written) may embed external images, which load in readers' browsers. | Accepted |
| S-11 | Info | Email intake | With auto-create on, an AI verdict creates a ticket without a person confirming (known members, confidence ≥ 0.7, priority capped when the email addresses the AI). | Accepted (by design, switchable) |
| S-12 | Info | Mobile | Release builds are signed with the debug key; cleartext traffic is allowed only in the debug manifest and ATS allows local networking only. | Accepted for a demo; use a real signing key before any store release |

Checked and found sound: RLS on every `public` table; every security-definer function pins `search_path` and the `@exposes` audit covers all migrations (including `20261223000110` and `20261223000120`); copilot threads private to their owner; the copilot never writes (proposals are applied by the client with the user's session); `tasks.ticket_id` can only point to a ticket of the same org that the author can read (`tasks_check_ticket` runs as the caller); email MCP command, args and URL come from env only; stdio MCP servers get no API secrets; Realtime uses RLS, and tables with `replica identity full` send only primary keys on delete.

### Pre-launch review (2026-12-24 and 25)

Two adversarial passes over the multi-tenant code, each finding proved by running it in a rolled-back transaction, then fixed with a test. No read or write across workspaces was found in the second pass.

| Severity | Finding | Fix |
|---|---|---|
| High | A task with an endless or far-off date, or many failing series, could stop the shared job that repeats tasks for every workspace. | Dates are limited to 1970-2199; missed periods are skipped by arithmetic; workspaces take turns; a failing series waits an hour; a pass stops after 4 seconds; 200 sub-tasks at most |
| Medium | Undoing a bulk change wrote as the system, past a pending approval. | `ticket_restore` asks `approval_gate` itself |
| Medium | "Download my data" ignored a workspace's two-step requirement, and gave former members internal notes and article texts. | Blocked workspaces are left out and named; internal notes and article texts stay with the workspace |
| Medium | Deleting an account trusted an address that Supabase confirms by itself while "Confirm email" is off. | `proven_email_of`: a confirmation mail was really sent, or Google/Microsoft vouches |
| Low | A session blocked by a two-step requirement still saw colleagues' names. | `shares_org` asks `session_allows` |
| Low | Automatic replies let through "evil dot com", short numbers and requests for a password. | `strayPointers` holds them for a person. Rewording can still get past a pattern: the main limit is that unproven contacts never get an automatic reply |
| Low | A public build could contain the demo password from a local env file. | `vite.config.ts` empties it in any build whose database isn't local |
| Low | The web content policy was only reported. | Enforced |

### Public-demo recommendation

- Show the one-click demo buttons (and `?as=`) only when a build flag is set (for example `VITE_DEMO_LOGIN=1`), and read the demo password from an env variable instead of the source, so the public repository holds no working password.
- Rotate the hosted demo users' passwords to a value that is not in the repository. If a public one-click demo is wanted, expose only the requester and agent personas, reset the demo data on a schedule, and keep admin and manager accounts private.
- Before announcing the demo: check the global daily AI budget in `quota_limits` (S-7), keep the hosted API on fallback mode or a capped Groq key, set `EMAIL_INTAKE_MAILBOXES` (or leave email intake off) on the hosted API, and turn on email confirmation (S-9).

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting on this repository (Security tab, "Report a vulnerability"), or contact the maintainer through their GitHub profile. Include the steps to reproduce and the impact you expect. You will get an answer as soon as possible; please give a reasonable time to fix before any public disclosure.
