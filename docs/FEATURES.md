# Building a feature in ProjectFlow AI

ProjectFlow is a pnpm monorepo: `apps/web` (React 19, Vite, Tailwind v4, TanStack Query, react-router 7), `apps/api` (Node, Hono, zod, Groq for AI), `supabase/` (Postgres schema, RLS, seeds). Business rules live in Postgres; the web app talks to Supabase directly with the user's session, and calls the API only for things that need a secret (AI, privileged writes).

A feature is self-contained. **It never edits a shared file**; it adds files in the places below and they are picked up automatically.

| Layer | Where your files go | Picked up by |
|---|---|---|
| Pages, nav, palette commands | `apps/web/src/features/<name>/index.tsx` exporting `feature: Feature` (see `src/features/registry.ts`) | `main.tsx` routes, sidebar, ⌘K palette |
| Top-bar widget, ⌘K live search, panels inside tickets/tasks/projects | `feature.topbar`, `feature.search`, `feature.panels` in your index.tsx (see `registry.ts`) | Layout, palette, `<FeaturePanels>` on ticket, task drawer and project pages |
| French strings | `apps/web/src/features/<name>/fr.ts` with `export default { "English": "Français" }` | `lib/fr.ts` |
| Other web code | anything under `apps/web/src/features/<name>/` | — |
| Schema | `supabase/migrations/<assigned number>_<name>.sql` | `supabase db reset`, the test harness |
| Demo data | `supabase/seeds/<assigned number>_<name>.sql` (idempotent: `on conflict do nothing`) | same |
| API endpoints | `apps/api/src/routes/<name>.ts` default-exporting `(app: App) => void` | `server.ts` loads every file there |
| DB tests | `apps/api/src/<name>.db.test.ts` | `pnpm test` |
| Other tests | `*.test.ts` next to the code | `pnpm test` |

Shared files (`main.tsx`, `Layout.tsx`, `components/ui.tsx`, `styles.css`, `lib/*`, `server.ts`, `lib/ctx.ts`, `lib/ai.ts`, `db.test.ts`, `test/db.ts`, existing migrations, `seed.sql`) are owned by the lead. If you need a change there, describe it precisely in your final report instead of making it.

## Hooks into other features

- **Audit:** `create trigger audit after insert or update or delete on public.<table> for each row execute function public.audit_row('<key cols>', '<hidden col>', ...);` (table needs `org_id`). Add a line to `KINDS` in `features/admin/auditText.ts` only via the lead.
- **Notifications:** every new `type` must be listed in `features/admin/notifyTypes.ts` (a test checks; ask the lead), and its English title pattern added to `lib/notes.ts` so it renders in French. Keep titles in the form "Prefix: {value}".
- **Errors:** messages you `raise` are shown through `t()`: put their French in your `fr.ts`.
- **Leave:** `public.approved_leave_days(org, from, to)`; web `useLeaveDays` in `features/time/lib.ts`.

## Database rules

- Every business table has `org_id uuid not null references public.organizations on delete cascade` and RLS enabled.
- Policies are `to authenticated`, call `auth.uid()` as `(select auth.uid())`, and use the helpers `public.is_member(org)`, `public.is_staff(org)`, `public.is_lead(org)`, `public.my_role(org)`, `public.shares_org(user)`. Roles: `requester`, `agent`, `manager`, `admin` (staff = agent/manager/admin, lead = manager/admin).
- Prefer column-level `grant insert (...)`, `grant update (...)` over table-wide grants when some columns must stay server-controlled; revoke what you don't grant.
- Functions: `security definer` only when needed, always `set search_path = ''`, fully qualified names. Revoke execute from `public, anon`; grant to `authenticated` only for RPCs the app calls. **Every security-definer function you expose to `authenticated` must be declared on a line `-- @exposes: fn_a, fn_b` in your migration**, or the audit test fails. Trigger functions: revoke execute from everyone.
- Index every foreign key. Add tables the UI watches live to the realtime publication: `alter publication supabase_realtime add table public.x;`.
- Notify people with `public.notify(org, user, type, title, body, entity_type, entity_id)`.
- Read `supabase/migrations/20261220000001_core.sql` and `20261220000003_advisors.sql` for the house style before writing yours.

## Tests

`apps/api/src/test/db.ts` boots PGlite (real Postgres in WASM) with every migration and seed. In a DB test:

```ts
import { beforeAll, describe, expect, it } from "vitest";
import { ALICE, KARIM, LEILA, ORG, as, asMany, bootDb, fails, one } from "./test/db";
beforeAll(bootDb, 120_000);
it("...", () => as(KARIM, async (tx) => { /* tx.query(...) runs as Karim with RLS */ }));
```

Personas (org `ORG`, password-less in tests): ALICE requester, KARIM agent, SARAH agent, OMAR agent, LEILA manager, SAMI requester (project owner), NADIA `id(7)` admin. Test what matters: who can read and write what (including a second org seeing nothing), and the business rules. Run `pnpm --filter @pf/api test` and `pnpm --filter @pf/web test`, and `pnpm typecheck` from the repo root. All must pass.

## Web conventions

- Data: `supabase` from `lib/supabase` with TanStack Query; `useLive(table, [queryKeys], filter?)` from `lib/data` for realtime refresh; `useMe()` from `lib/session` for the user (`id, orgId, role, isStaff, isLead, full_name`); `usePeople(orgId)` for names and avatars. `api(path, body?, method?)` calls the Node API with the session token.
- Layout: wrap a page in `<Page>` (or `<Page wide>`), or `<Split rail={...} railLabel={...}>` when there is a navy side panel of context. Use `PageHeader` (title + one accented word), `Empty`, `Avatar`, `Spinner`, `ErrorNote`, `useToast`, `StatusPill`, `PriorityTag` from `components/ui`. Icons: `components/icons` (add your own SVGs inside your feature folder, same style).
- Design: light/dark tokens only, never raw hex for surfaces or text: `bg-paper`, `bg-surface`, `text-fg`, `text-mute`, `text-dim`, `border-line`, `border-line-strong`, `bg-fg/[.04]`, selected = `bg-ink text-on-ink`, `rose` only for urgency or the single main action. Classes: `card`, `field`, `label`, `eyebrow`, `btn btn-solid | btn-rose | btn-ghost | btn-quiet | btn-sm`. A `navy` section is the "already handled" side. Check both themes.
- Every user-visible string goes through `t("English text", { vars })` from `lib/prefs`, with its French in your `fr.ts`. The i18n test fails on a missing translation or mismatched `{placeholders}`. Don't name a variable `t`. Dates: `toLocaleDateString(locale(), ...)`.
- Accessibility: real buttons and labels, `aria-label` on icon buttons, keyboard reachable, visible focus, dialogs trap and restore focus, no information by colour alone.
- Works at 375px wide (no page-level horizontal scroll; wide tables scroll inside `overflow-x-auto`).
- Loading, empty and error states: `DataState` or `QueryError` with a retry. Never show "nothing here" when a request failed. Ask before something hard to undo with `useConfirm()`, never `window.confirm`.
- One filter in a list bar is `<FilterMenu>`. A word that needs two French translations takes a context after `##`: `t("Any##filter")`.
- French loads on demand (`loadFrench()` in `lib/prefs`), so read translations when rendering, not at module level.
- Lazy-load pages: `const X = lazy(() => import("./X"))` in your index.tsx.

## API conventions

`apps/api/src/lib/ctx.ts` exports `env`, `admin` (service role, bypasses RLS: check permissions first), `body(c, zodSchema)`, `role(db, orgId, userId)`, `isStaff`, `isLead`, and the `App` type. Routes under `/v1/*` and `/ai/*` are authenticated: `c.get("userId")` and `c.get("db")` (a client bound to the caller's JWT, so RLS applies). AI: `structured({ model: "fast" | "balanced" | "deep", system, prompt, tool, schema, parse })` from `lib/ai` returns validated JSON or `null` (then use a heuristic fallback); wrap user content with `untrusted(label, text)`.

## Local test copy

A local Supabase stack runs with the same migrations and seeds. The local web app is at http://localhost:5174 (API on :8788). Demo seats: `alice | karim | sarah | omar | leila | sami | nadia` `@atlas.test`, password in `supabase/seed.sql`; the login page has one-click buttons. Only the lead resets the local database (`npx supabase db reset`), between waves. Never run commands against the hosted project.

## Dependencies

Available in the web app: React, react-router, TanStack Query, dnd-kit, recharts, mermaid, clsx, `react-markdown` + `remark-gfm` (render user Markdown with these; never `dangerouslySetInnerHTML`). Don't run `pnpm add` yourself while other features are being built: ask for a dependency in your report, and prefer what is already here.

## Your final report

End with: what you built (by screen), files added or changed, migrations and the functions they expose, test results (commands and counts), every change you need in a shared file (exact file and code), and known gaps.
