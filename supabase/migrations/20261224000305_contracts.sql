-- Shared pieces several features build on: external contacts and plan checks.

-- People outside the workspace who write in (portal, widget, email). They have no account and no seat.
create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations on delete cascade,
  email text not null check (email = lower(btrim(email)) and email ~ '^[^@\s]+@[^@\s]+$' and length(email) <= 254),
  full_name text not null default '' check (length(full_name) <= 120),
  company text not null default '' check (length(company) <= 120),
  is_blocked boolean not null default false,
  created_at timestamptz not null default now(),
  unique (org_id, email)
);
alter table public.contacts enable row level security;
revoke all on public.contacts from anon, authenticated;
grant select on public.contacts to authenticated;
grant insert (org_id, email, full_name, company), update (full_name, company, is_blocked) on public.contacts to authenticated;
create policy contacts_read on public.contacts for select to authenticated using (org_id in (select public.staff_orgs()));
create policy contacts_insert on public.contacts for insert to authenticated with check (public.is_staff(org_id));
create policy contacts_update on public.contacts for update to authenticated using (public.is_staff(org_id)) with check (public.is_staff(org_id));
create trigger audit after insert or update or delete on public.contacts for each row execute function public.audit_row('id');

-- A ticket comes from a member or from a contact.
alter table public.tickets add column contact_id uuid references public.contacts;
create index on public.tickets (contact_id);
alter table public.tickets alter column requester_id drop not null;
alter table public.tickets add constraint tickets_has_requester check (requester_id is not null or contact_id is not null);

-- Server only: find or create a contact by address. Keeps the name a workspace already has.
create function public.contact_upsert(p_org uuid, p_email text, p_name text default '')
returns uuid language sql security definer set search_path = '' as $$
  insert into public.contacts as c (org_id, email, full_name) values (p_org, lower(btrim(p_email)), left(coalesce(p_name, ''), 120))
  on conflict (org_id, email) do update set full_name = case when c.full_name = '' then excluded.full_name else c.full_name end
  returning id;
$$;
revoke execute on function public.contact_upsert(uuid, text, text) from public, anon, authenticated;
grant execute on function public.contact_upsert(uuid, text, text) to service_role;

-- Plan checks. Everything is allowed until the plans migration replaces these two bodies.
-- org_limit: null = unlimited. org_has: is a feature part of the workspace's plan.
create function public.org_limit(p_org uuid, p_key text) returns bigint language sql stable set search_path = '' as $$ select null::bigint $$;
create function public.org_has(p_org uuid, p_feature text) returns boolean language sql stable set search_path = '' as $$ select true $$;
revoke execute on function public.org_limit(uuid, text), public.org_has(uuid, text) from public, anon, authenticated;
grant execute on function public.org_limit(uuid, text), public.org_has(uuid, text) to service_role;
