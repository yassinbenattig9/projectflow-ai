# Contributing

## Set up

Follow "Quick start" in the [README](README.md): Node 22+, pnpm, Docker for local Supabase, Flutter for the mobile app.

## Adding a feature

Features are self-contained and should not need edits to shared files. The full guide, with where each file goes and how it is picked up, is [docs/FEATURES.md](docs/FEATURES.md). In short:

| Layer | Add |
|---|---|
| Web | `apps/web/src/features/<name>/index.tsx` exporting `feature` (routes, nav, ⌘K, panels), plus `fr.ts` |
| Schema | `supabase/migrations/<timestamp>_<name>.sql` |
| Demo data | `supabase/seeds/<timestamp>_<name>.sql`, idempotent |
| API | `apps/api/src/routes/<name>.ts` default-exporting `(app) => void` |
| Tests | `apps/api/src/<name>.db.test.ts` for database rules, `*.test.ts` next to other code |

If a shared file has to change (`main.tsx`, `Layout.tsx`, `components/ui.tsx`, `lib/*`, `server.ts`, `lib/ctx.ts`, `lib/ai.ts`, existing migrations, `seed.sql`), say so in the pull request and keep that change small.

## Conventions

**Database**
- Every business table: `org_id ... references public.organizations on delete cascade`, RLS on, policies `to authenticated` using the helpers (`is_member`, `is_staff`, `is_lead`, `my_role`, `shares_org`), `(select auth.uid())`.
- Prefer column-level grants when some columns must stay server-controlled.
- `security definer` only when needed, always `set search_path = ''` and fully qualified names; revoke execute from `public, anon`. Declare every function exposed to `authenticated` on a `-- @exposes:` line, or the audit test fails.
- Index every foreign key. Never edit a migration that has been applied; add a new one.

**API**
- Validate input with `body(c, zodSchema)`. Use `c.get("db")` (RLS applies). Use `admin` (service role) only after checking the caller may do the action.
- AI: `structured(...)` with a schema and a zod parser, wrap user content with `untrusted(label, text)`, always provide a deterministic fallback.

**Web**
- Every visible string through `t("English", { vars })` with its French in the feature's `fr.ts` (a test checks).
- Theme tokens only (`bg-paper`, `text-fg`, `border-line`, ...), no raw hex for surfaces or text. Check light and dark.
- Accessible by default: real buttons and labels, `aria-label` on icon buttons, keyboard reachable, visible focus, no information by colour alone. No page-level horizontal scroll at 375 px.
- Render user Markdown with `react-markdown`; never `dangerouslySetInnerHTML`.

**Mobile**
- Mirror the web's behaviour and strings; the database stays the judge of what is allowed.
- `flutter analyze` clean.

**General**
- Smallest change that does the job; no new dependency for a few lines.
- Comment the why, not the what.
- Never commit `.env` files or keys. Only `*.example` files are tracked.

## Tests

Run before opening a pull request:

```bash
pnpm typecheck
pnpm test                          # API unit + database rules (PGlite), web unit tests
pnpm --filter @pf/web build
cd apps/mobile && flutter analyze && flutter test   # if you touched the mobile app
```

CI (`.github/workflows/ci.yml`) runs typecheck, tests and the web build on pushes to `main` and on pull requests.

## Commits and pull requests

- Short imperative subject line (under 72 characters), for example `Add leave calendar export` or `Fix SLA clock on reopened tickets`. Explain the why in the body when it is not obvious.
- One topic per pull request. Describe what changed by screen or endpoint, the migrations added and the functions they expose, and how you tested it.
- Security problems: do not open a public issue; see [docs/SECURITY.md](docs/SECURITY.md).
