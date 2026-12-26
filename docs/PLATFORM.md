# Super admin

`/platform` is for the people who run ProjectFlow: every company, its plan or trial, its people limit, its modules and its access.
Rules and functions are in `supabase/migrations/20261225000100_platform.sql`, screens in `apps/web/src/features/platform`, tests in `apps/api/src/platform.db.test.ts`.

## Name or remove a super admin

Only with SQL (Supabase dashboard, SQL editor). No screen or API can do it. The person needs an account first.

```sql
insert into public.platform_admins (user_id) select id from auth.users where email = 'you@example.com';
delete from public.platform_admins where user_id = (select id from auth.users where email = 'you@example.com');
```

They then open `/platform` (also in their user menu). Two-step verification is required, whatever the workspaces ask.

## What a super admin can do

| Action | Effect |
|---|---|
| Trial | Everything in Business until a date, for a number of people. A new workspace starts with 14 days and 11 people: its admin and 10 others. Requesters and open invitations count. |
| Plan | Gives a plan and seats without billing, with or without an end date. Refused for a company that pays by card: change it in Stripe. |
| Modules | Knowledge base, time, reports, customer portal, automations, AI, email intake, API and webhooks, import. Tickets, tasks and projects are always on. |
| Suspend | Closes the workspace to its people, API keys, portal and jobs at once. A card subscription keeps running in Stripe: cancel it there. |

Every action is written to `platform_log` (shown under each company) and to the company's own audit log, as done by the system.

## What a super admin can't do

Read a company's tickets, tasks, articles, files or messages. They see its name, its admins' names and emails, counts, plan and usage.

## Good to know

- A module that is off hides its data and deletes nothing. The company's own export leaves it out too: switch it on before a customer exports to leave.
- Workspaces created before this migration have no people limit until you set one.
- Rules live in Postgres. The web app hides what is off; a direct call gets nothing or an error.
- Adding a module: the check on `organizations.modules_off`, its tables or `org_has` in a new migration, then `apps/web/src/features/modules.ts` and `module` in the feature's `index.tsx`.
