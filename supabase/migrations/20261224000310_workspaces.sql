-- Several workspaces per person, and the scale fixes that go with many workspaces.
-- @exposes: workspace_creation_blocked, member_accounts

-- ───────────── ticket events carry their workspace, so realtime and the dashboard can filter on it
alter table public.ticket_events add column org_id uuid references public.organizations on delete cascade;
update public.ticket_events e set org_id = t.org_id from public.tickets t where t.id = e.ticket_id;
alter table public.ticket_events alter column org_id set not null;
create index on public.ticket_events (org_id, created_at desc);

-- Always the ticket's workspace, whatever the caller sends: none of the functions that log events has to change.
create function public.ticket_event_org() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  select org_id into new.org_id from public.tickets where id = new.ticket_id;
  return new;
end $$;
revoke execute on function public.ticket_event_org() from public, anon, authenticated;
create trigger ticket_event_org before insert on public.ticket_events for each row execute function public.ticket_event_org();
alter table public.ticket_events enable always trigger ticket_event_org; -- also for loads that switch triggers off (seed.sql)

-- ───────────── notifications: unread per workspace, for the bell and the switcher
create index notifications_unread_idx on public.notifications (user_id, org_id) where read_at is null;
create function public.unread_by_org() returns table (org_id uuid, unread integer)
language sql stable set search_path = '' as $$
  select n.org_id, count(*)::integer from public.notifications n
  where n.user_id = (select auth.uid()) and n.read_at is null and n.org_id in (select public.member_orgs())
  group by n.org_id;
$$;
revoke execute on function public.unread_by_org() from public, anon;
grant execute on function public.unread_by_org() to authenticated, service_role;

-- ───────────── may I create another workspace? null = yes, else the reason.
-- Same two rules as create_workspace(), which stays the one that enforces them; workspaces.db.test.ts checks they agree.
create function public.workspace_creation_blocked() returns text
language sql stable security definer set search_path = '' as $$
  select case
    when count(*) filter (where created_at > now() - interval '24 hours') > 0 then 'you created a workspace less than a day ago: try again tomorrow'
    when count(*) >= 3 then 'you have reached the limit of 3 workspaces' end
  from public.organizations where created_by = auth.uid();
$$;
revoke execute on function public.workspace_creation_blocked() from public, anon;
grant execute on function public.workspace_creation_blocked() to authenticated, service_role;

-- ───────────── sign-in email and last activity of every member, in one call. Leads only; anyone else gets an empty list.
-- One jsonb value, so PostgREST's 1,000-row cap doesn't apply.
create function public.member_accounts(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('user_id', m.user_id, 'email', u.email, 'last_sign_in_at', u.last_sign_in_at)), '[]')
          from public.memberships m left join auth.users u on u.id = m.user_id
          where m.org_id = p_org and public.is_lead(p_org));
end $$;
revoke execute on function public.member_accounts(uuid) from public, anon;
grant execute on function public.member_accounts(uuid) to authenticated, service_role;

-- ───────────── every-minute and every-5-minute jobs stop scanning whole tables
create index tickets_sla_watch_idx on public.tickets (resolution_due)
  where escalated_at is null and status in ('new', 'queued', 'assigned', 'in_progress');
create index tickets_resolved_wait_idx on public.tickets (resolved_at) where status = 'resolved';
create index tickets_pending_wait_idx on public.tickets (status_changed_at) where status = 'pending_user';
create index automation_runs_age_idx on public.automation_runs (created_at);
