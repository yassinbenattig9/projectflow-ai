-- AI copilot: each person's private conversations. Nothing here is visible to anyone else, admins included,
-- so there is deliberately no audit trigger (the audit log would copy private prompts into an admin-readable table).
-- The copilot never writes business data: it proposes, and the web client performs confirmed actions through the
-- normal tables and RPCs, so every existing rule still applies.

create table public.copilot_threads (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  title text not null default '' check (char_length(title) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.copilot_threads (user_id, org_id, updated_at desc);
create index on public.copilot_threads (org_id);

create table public.copilot_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.copilot_threads (id) on delete cascade,
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (char_length(content) <= 20000),
  -- tool names and arguments the model used, in order (observability for the owner; never other people's content)
  tool_calls jsonb not null default '[]' check (jsonb_typeof(tool_calls) = 'array'),
  -- what the answer rests on: { citations: [...], proposals: [...] }; the client marks proposals done or dismissed
  tool_results jsonb not null default '{}' check (jsonb_typeof(tool_results) = 'object'),
  created_at timestamptz not null default now()
);
create index on public.copilot_messages (thread_id, created_at);
create index on public.copilot_messages (org_id);
create index on public.copilot_messages (user_id);

-- a message keeps its thread fresh in the recent list (definer: updated_at is not client-writable)
create or replace function public.copilot_messages_after_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.copilot_threads set updated_at = now() where id = new.thread_id;
  return null;
end $$;
create trigger copilot_messages_after_insert after insert on public.copilot_messages
  for each row execute function public.copilot_messages_after_insert();
revoke execute on function public.copilot_messages_after_insert() from public, anon, authenticated;

-- ───────────────────────────────────────────── row level security: owner only, inside an org they belong to
alter table public.copilot_threads enable row level security;
alter table public.copilot_messages enable row level security;

create policy copilot_threads_read on public.copilot_threads for select to authenticated
  using (user_id = (select auth.uid()) and public.is_member(org_id));
create policy copilot_threads_insert on public.copilot_threads for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_member(org_id));
create policy copilot_threads_update on public.copilot_threads for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy copilot_threads_delete on public.copilot_threads for delete to authenticated
  using (user_id = (select auth.uid()));

create policy copilot_messages_read on public.copilot_messages for select to authenticated
  using (user_id = (select auth.uid()) and public.is_member(org_id));
create policy copilot_messages_insert on public.copilot_messages for insert to authenticated
  with check (user_id = (select auth.uid()) and exists (
    select 1 from public.copilot_threads t
    where t.id = thread_id and t.user_id = (select auth.uid()) and t.org_id = copilot_messages.org_id));
create policy copilot_messages_update on public.copilot_messages for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy copilot_messages_delete on public.copilot_messages for delete to authenticated
  using (user_id = (select auth.uid()));

revoke all on public.copilot_threads, public.copilot_messages from anon, authenticated;
grant select, insert (org_id, user_id, title), delete on public.copilot_threads to authenticated;
grant update (title) on public.copilot_threads to authenticated;
grant select, insert (thread_id, org_id, user_id, role, content, tool_calls, tool_results), delete on public.copilot_messages to authenticated;
grant update (tool_results) on public.copilot_messages to authenticated;
