-- Ties the SaaS features together. Runs after all of them.

-- One email per workspace admin, three days before a trial ends. Service role only (job "trial-reminders").
create function public.trial_reminders()
returns integer language sql security definer set search_path = '' as $$
  select count(public.mail_enqueue(s.org_id, u.email, 'trial_ending', null,
    jsonb_build_object('ends_at', s.trial_ends_at, 'path', '/app/settings/plan'), 'trial:' || s.org_id || ':' || m.user_id))::integer
  from public.subscriptions s
  join public.memberships m on m.org_id = s.org_id and m.role = 'admin'
  join auth.users u on u.id = m.user_id
  where s.status = 'trialing' and s.trial_ends_at between now() and now() + interval '3 days';
$$;
revoke execute on function public.trial_reminders() from public, anon, authenticated;
grant execute on function public.trial_reminders() to service_role;

-- Someone who stops being support staff keeps no open tickets: they go back to the queue.
create function public.memberships_demoted()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_sys text := coalesce(current_setting('pf.system', true), ''); v_life text := coalesce(current_setting('pf.lifecycle', true), '');
begin
  perform set_config('pf.system', 'on', true);
  perform set_config('pf.lifecycle', 'on', true);
  update public.tickets set status = 'queued'
  where org_id = new.org_id and assignee_id = new.user_id and status in ('assigned', 'in_progress', 'pending_user');
  perform public.drain_queue(new.org_id);
  perform set_config('pf.lifecycle', v_life, true);
  perform set_config('pf.system', v_sys, true);
  return null;
end $$;
revoke execute on function public.memberships_demoted() from public, anon, authenticated;
create trigger memberships_demoted after update of role on public.memberships for each row
  when (old.role <> 'requester' and new.role = 'requester') execute function public.memberships_demoted();

-- Supabase grants TRUNCATE by default. It skips RLS and row triggers, and nothing here uses it.
revoke truncate on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke truncate on tables from anon, authenticated;

-- The read-only guard of a workspace being deleted must cover the tables created after migration 340.
select public.workspace_guard_tables();
-- And the sign-in gate (two-step verification, ended sessions) those created after migration 400.
select public.security_guard_tables();
