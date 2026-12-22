# ProjectFlow web (`@pf/web`)

React 19 single-page app: React Router 7, TanStack Query, Tailwind v4, dnd-kit, Recharts, react-markdown, Mermaid. English and French, light and dark themes, usable from 375 px wide.

It reads and writes through Supabase with the user's session (RLS decides), subscribes to Realtime for live updates, and calls the API (`VITE_API_URL`) only for AI and the two lead-only API features (member accounts, email intake check).

## Run

```bash
cp .env.example .env.local    # fill VITE_SUPABASE_ANON_KEY from `npx supabase status -o env`
pnpm --filter @pf/web dev     # http://localhost:5173
pnpm --filter @pf/web test    # vitest
pnpm --filter @pf/web build   # tsc -b && vite build -> dist/
```

| Variable | Meaning |
|---|---|
| `VITE_SUPABASE_URL` | Supabase API URL (local: `http://127.0.0.1:54321`). |
| `VITE_SUPABASE_ANON_KEY` | Publishable (anon) key. Public by design; RLS protects the data. |
| `VITE_API_URL` | ProjectFlow API (local: `http://localhost:8787`). |

## Screens

Core pages (`src/pages`): landing, sign-in, dashboard, tickets (list, new request, detail), board, projects (list, new, detail).

Feature modules (`src/features/<name>`), each registering its own routes, nav, ⌘K commands, live search, top-bar widgets and panels:

| Feature | Routes under `/app` | What it adds |
|---|---|---|
| `work` | `my-work`, `work/:view`, `portfolio` | My work, task list / calendar / timeline views, task drawer, portfolio |
| `kb` | `kb`, `kb/:slug`, `kb/new`, `kb/:slug/edit`, `kb/:slug/history`, `kb/c/:id` | Knowledge base, editor, history with diff, self-service on the request form |
| `time` | `time` | Timer, timesheet, leave, team calendar, capacity |
| `copilot` | (panel, ⌘J) | AI copilot panel with proposal cards |
| `automations` | `automations`, `automations/:id` | Rule builder, dry-run test, run log |
| `files` | `files`, `projects/:id/docs`, `projects/:id/docs/:docId` | Attachments, project docs with versions |
| `reports` | `reports` | Service desk, agents, projects, time, arrivals; saved and pinned views |
| `email` | `email` | Email intake settings, processed emails, review queue |
| `admin` | `settings/*`; public `signup`, `forgot-password`, `reset-password`, `invite/:token` | Profile, organisation, members, invitations, teams, skills, catalog, SLA, audit log |

How to add a feature without touching shared files: [docs/FEATURES.md](../../docs/FEATURES.md).

## Layout

```
src/
  main.tsx              routes: core pages + every feature's routes (features/registry.ts)
  features/registry.ts  Feature interface; modules found with import.meta.glob
  features/<name>/      one folder per feature (index.tsx, fr.ts, pages, tests)
  pages/                core pages
  components/           ui.tsx (Page, PageHeader, StatusPill, ...), icons.tsx (incl. Logo), ErrorBoundary
  lib/                  supabase client, session, prefs + t(), data (useLive), notes, types, fr.ts
public/                 favicon.svg, apple-touch-icon.png, og-image.png
vercel.json             SPA rewrites, security headers, immutable asset caching
```

## Tests

`pnpm --filter @pf/web test` runs: i18n coverage (every string has French, placeholders match), notification types, audit text, automation model, KB diff, file helpers, copilot context and pure logic.

## Deploy

Any static host. On Vercel, `vercel.json` already sets the build command, `dist` output, SPA rewrites (everything except `/assets/*` to `index.html`) and headers. Set the three `VITE_*` variables at build time.
