-- The operator of ProjectFlow (super admin): every company's plan, trial, people limit, modules and suspension.
-- Never a company's tickets, tasks, articles or files: a super admin has no more access to those than any stranger.
-- docs/PLATFORM.md explains how to use it and how to name a super admin.
-- @exposes: platform_me, platform_companies, platform_company, platform_set_plan, platform_set_trial, platform_set_modules, platform_suspend
-- @exposes: module_off_orgs, my_suspended_workspaces

-- ═════════════════════════════════════════════ tables
-- Written with SQL only (docs/PLATFORM.md): no screen and no API can make someone a super admin.
create table public.platform_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.platform_admins enable row level security;
revoke all on public.platform_admins from public, anon, authenticated;

-- What super admins did. Not named org_id: these rows belong to the operator and outlive the company.
create table public.platform_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_id uuid references public.profiles (id) on delete set null,
  company_id uuid references public.organizations (id) on delete set null,
  company_name text not null,
  action text not null check (action in ('plan', 'trial', 'modules', 'suspended', 'reopened')),
  detail jsonb not null default '{}'
);
create index on public.platform_log (company_id, at desc);
create index on public.platform_log (actor_id);
alter table public.platform_log enable row level security;
revoke all on public.platform_log from public, anon, authenticated;

alter table public.organizations -- members can read these; the column grants on this table keep them from writing them
  add column modules_off text[] not null default '{}'
    check (modules_off <@ array['kb', 'time', 'reports', 'portal', 'automations', 'ai', 'email', 'integrations', 'import']),
  add column suspended_at timestamptz,
  add column suspended_reason text check (char_length(suspended_reason) <= 300);
alter table public.subscriptions add column people_cap integer check (people_cap between 1 and 10000); -- while on trial; null: no limit
grant select (people_cap) on public.subscriptions to authenticated;

-- ═════════════════════════════════════════════ modules
create function public.module_on(p_org uuid, p_key text) returns boolean language sql stable security definer set search_path = '' as $$
  select not (p_key = any (modules_off)) from public.organizations where id = p_org;
$$;
revoke execute on function public.module_on(uuid, text) from public, anon, authenticated;
grant execute on function public.module_on(uuid, text) to service_role;
-- My workspaces where this module is off. Empty for nearly everyone, and evaluated once per statement.
create function public.module_off_orgs(p_key text) returns setof uuid language sql stable security definer set search_path = '' rows 1 as $$
  select m.org_id from public.memberships m join public.organizations o on o.id = m.org_id
  where m.user_id = (select auth.uid()) and p_key = any (o.modules_off);
$$;
revoke execute on function public.module_off_orgs(text) from public, anon;
grant execute on function public.module_off_orgs(text) to authenticated;

-- Nothing is deleted: the rows are out of reach until the module is back on.
do $$
declare r record;
begin
  for r in select * from (values
    ('kb', 'kb_articles'), ('kb', 'kb_categories'), ('kb', 'kb_article_versions'), ('kb', 'kb_votes'), ('kb', 'kb_deflections'),
    ('time', 'time_entries'), ('time', 'time_categories'), ('time', 'timesheet_weeks'), ('time', 'leave_requests'),
    ('reports', 'report_views'), ('reports', 'report_pins'),
    ('automations', 'automation_rules'), ('automations', 'automation_runs'),
    ('ai', 'copilot_threads'), ('ai', 'copilot_messages'), ('ai', 'autopilot_settings'),
    ('email', 'email_intake_settings'), ('email', 'email_messages')) x(module, tbl)
  loop
    execute format('create policy module_gate on public.%I as restrictive for all to authenticated using (org_id not in (select public.module_off_orgs(%L)))', r.tbl, r.module);
  end loop;
end $$;

-- The rest hangs on the plan checks: what a module needs and the operator switched off is not part of the plan either.
create or replace function public.org_has(p_org uuid, p_feature text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p.features ? p_feature and o.suspended_at is null and not (o.modules_off && case p_feature
    when 'portal' then '{portal}' when 'import' then '{import}' when 'autopilot' then '{ai}'
    when 'api' then '{integrations}' when 'webhooks' then '{integrations}' else '{}' end::text[])
  from public.org_plan(p_org) p, public.organizations o where o.id = p_org;
$$;
create or replace function public.org_limit(p_org uuid, p_key text) returns bigint
language sql stable security definer set search_path = '' as $$
  select case p_key
    when 'seats' then coalesce((p.limits->>'seats')::bigint, (select seats from public.subscriptions where org_id = p_org))
    when 'ai_actions' then case when public.module_on(p_org, 'ai')
      then least(public.ai_included(p_org), (select ai_cap from public.subscriptions where org_id = p_org)) else 0 end
    else (p.limits->>p_key)::bigint end
  from public.org_plan(p_org) p;
$$;
-- SLA rules go on (automation_fire): a missed deadline is part of the tickets.
create or replace function public.automation_paused(p_org uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select not public.module_on(p_org, 'automations')
    or coalesce(public.usage_used(p_org, 'automation_runs') >= public.org_limit(p_org, 'automation_runs'), false);
$$;
-- New requests by email stop. An answer on an existing ticket (ticket_id) still arrives: the customer was invited to reply.
create function public.mail_inbound_module() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.organizations where id = new.org_id and (suspended_at is not null or (new.ticket_id is null and 'email' = any (modules_off)))) then return null; end if;
  return new;
end $$;
revoke execute on function public.mail_inbound_module() from public, anon, authenticated;
create trigger module before insert on public.mail_inbound for each row execute function public.mail_inbound_module();
-- Same as before, plus the module. reports: every report starts here.
create or replace function public.report_window(p_org uuid, p_from date, p_to date)
 RETURNS TABLE(tz text, t0 timestamp with time zone, t1 timestamp with time zone, p0 timestamp with time zone, unit text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if 'reports' = any ((select modules_off from public.organizations where id = p_org)::text[]) then raise exception 'this module is switched off for your workspace'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 731 then
    raise exception 'invalid date range';
  end if;
  return query
    select o.timezone, p_from::timestamp at time zone o.timezone, (p_to + 1)::timestamp at time zone o.timezone,
           (p_from - (p_to - p_from + 1))::timestamp at time zone o.timezone,
           case when p_to - p_from > 62 then 'week' else 'day' end
    from public.organizations o where o.id = p_org;
end $function$;

-- kb: public articles leave the portal with the knowledge base.
create or replace function public.portal_search(p_slug text, p_query text, p_lang text)
 RETURNS TABLE(slug text, title text, summary text, snippet text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_org uuid := (public.portal_by_slug(p_slug)).org_id;
  v_terms text[] := public.kb_terms(left(p_query, 500));
  v_q tsquery;
begin
  if not public.module_on(v_org, 'kb') then return; end if;
  if cardinality(v_terms) = 0 then
    return query select b.slug, b.title, b.summary, ''::text from (
      select distinct on (a.group_id) a.* from public.kb_articles a
      where a.org_id = v_org and a.is_public and a.status = 'published' and a.audience = 'everyone' order by a.group_id, (a.lang = p_lang) desc) b
      order by b.view_count desc, b.updated_at desc limit 6;
    return;
  end if;
  v_q := to_tsquery('simple'::regconfig, array_to_string(array(select x || ':*' from unnest(v_terms[1:24]) x), ' | '));
  return query
    select b.slug, b.title, b.summary, ts_headline('simple'::regconfig, public.kb_plain(b.body), v_q,
      'StartSel="", StopSel="", MaxWords=26, MinWords=10, MaxFragments=1')
    from (
      select distinct on (a.group_id) a.*, ts_rank(a.search, v_q) as score from public.kb_articles a
      where a.org_id = v_org and a.is_public and a.status = 'published' and a.audience = 'everyone' and a.search @@ v_q
      order by a.group_id, (a.lang = p_lang) desc, ts_rank(a.search, v_q) desc) b
    order by b.score desc, b.updated_at desc limit 6;
end $function$;

create or replace function public.portal_article(p_slug text, p_article text, p_lang text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a public.kb_articles; b public.kb_articles;
begin
  select x.* into a from public.kb_articles x where x.org_id = (public.portal_by_slug(p_slug)).org_id and x.slug = p_article
    and x.is_public and x.status = 'published' and x.audience = 'everyone';
  if a.id is null or not public.module_on(a.org_id, 'kb') then return null; end if;
  -- the reader's language when that version is public too
  select x.* into b from public.kb_articles x where x.org_id = a.org_id and x.group_id = a.group_id and x.lang = p_lang
    and x.is_public and x.status = 'published' and x.audience = 'everyone';
  if b.id is not null then a := b; end if;
  update public.kb_articles set view_count = view_count + 1 where id = a.id;
  return jsonb_build_object('title', a.title, 'body', a.body, 'updated_at', a.updated_at, 'lang', a.lang);
end $function$;

create or replace function public.portal_info(p_slug text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('org_id', s.org_id, 'name', o.name, 'accent', s.accent, 'logo', s.logo, 'welcome', s.welcome, 'welcome_fr', s.welcome_fr,
    'domains', to_jsonb(s.widget_domains), 'branding', public.org_has(s.org_id, 'branding'),
    'articles', public.module_on(s.org_id, 'kb') and exists (select 1 from public.kb_articles a where a.org_id = s.org_id and a.is_public and a.status = 'published' and a.audience = 'everyone'),
    'fields', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'label', d.label, 'label_fr', d.label_fr, 'help', d.help, 'type', d.type,
        'options', d.options, 'required', d.required) order by d.position, d.created_at)
      from public.field_defs d where d.id = any (s.field_ids) and d.org_id = s.org_id and d.is_active and d.type <> 'user'), '[]'))
  from public.portal_settings s join public.organizations o on o.id = s.org_id
  where s.slug = p_slug and s.enabled and public.org_has(s.org_id, 'portal');
$function$;

-- ═════════════════════════════════════════════ suspension
-- A suspended company is closed to its own people, API keys and jobs. Its data stays, and Stripe can still settle its invoices.
create or replace function public.session_allows(p_org uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare s text;
begin
  if auth.uid() is not null and exists (select 1 from public.organizations where id = p_org and suspended_at is not null) then return false; end if;
  s := public.session_state();
  return s in ('open', 'strong')
    or (s = 'single' and not exists (select 1 from public.security_settings where org_id = p_org and mfa_required_from <= now()));
end $$;
create or replace function public.session_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_org uuid := case when tg_op = 'DELETE' then old.org_id else new.org_id end;
begin
  -- depth: what a trigger writes follows from a change that already passed. pf.platform: a super admin's own functions, below.
  if pg_trigger_depth() = 1 and coalesce(current_setting('pf.platform', true), '') <> 'on' and not public.session_allows(v_org) then
    if exists (select 1 from public.organizations where id = v_org and suspended_at is not null) then raise exception 'this workspace is suspended: contact ProjectFlow'; end if;
    raise exception 'finish two-step verification to continue in this workspace';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create or replace function public.workspace_frozen()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o record; v jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end); v_org uuid;
begin
  if 'on' in (current_setting('pf.lifecycle', true), current_setting('pf.platform', true)) then return case when tg_op = 'DELETE' then old else new end; end if;
  v_org := case when tg_table_name = 'organizations' then v->>'id' else v->>'org_id' end;
  if v_org is null and v ? 'ticket_id' then select org_id into v_org from public.tickets where id = (v->>'ticket_id')::uuid; end if;
  if v_org is null and v ? 'task_id' then select org_id into v_org from public.tasks where id = (v->>'task_id')::uuid; end if;
  select delete_after, suspended_at into o from public.organizations where id = v_org;
  if o.delete_after is not null or o.suspended_at is not null then
    if auth.uid() is not null or (auth.role() = 'service_role' and tg_op = 'INSERT' and tg_table_name in ('tickets', 'ticket_comments')) then
      if o.suspended_at is not null then raise exception 'this workspace is suspended: contact ProjectFlow'; end if;
      raise exception 'this workspace is being deleted and is read-only: an admin can restore it in the settings';
    end if;
    return null;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $function$;

-- What a super admin changes shows in the company's own log as done by the system: they are not one of its people.
create or replace function public.audit_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_keys text[] := string_to_array(tg_argv[0], ',');
  v_skip text[] := coalesce(tg_argv[1:], '{}');
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - v_skip end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - v_skip end;
  v_row jsonb := coalesce(v_new, v_old);
  v_org uuid := coalesce(v_row->>'org_id', v_row->>'id')::uuid;
  v_id text;
begin
  if tg_op = 'UPDATE' and v_old = v_new then return null; end if;
  if not exists (select 1 from public.organizations where id = v_org) then return null; end if; -- org being deleted
  select string_agg(v_row->>k, ':') into v_id from unnest(v_keys) k;
  insert into public.audit_log (org_id, actor_id, action, entity, entity_id, before, after)
  values (v_org, (select id from public.profiles where id = auth.uid() and coalesce(current_setting('pf.platform', true), '') <> 'on'), lower(tg_op), tg_table_name, v_id, v_old, v_new);
  return null;
end $function$;

-- So the app can say why a workspace is gone from my list.
create function public.my_suspended_workspaces() returns table (name text, reason text) language sql stable security definer set search_path = '' as $$
  select o.name, o.suspended_reason from public.memberships m join public.organizations o on o.id = m.org_id
  where m.user_id = auth.uid() and o.suspended_at is not null order by o.name;
$$;
revoke execute on function public.my_suspended_workspaces() from public, anon;
grant execute on function public.my_suspended_workspaces() to authenticated;

-- ═════════════════════════════════════════════ a trial is for 11 people: its admin and 10 others, requesters included
create or replace function public.subscription_start() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.subscriptions (org_id, trial_ends_at, people_cap) values (new.id, now() + interval '14 days', 11) on conflict do nothing;
  return null;
end $$;
create function public.people_limit(p_org uuid) returns integer language sql stable security definer set search_path = '' as $$
  select people_cap from public.subscriptions where org_id = p_org and status = 'trialing' and trial_ends_at > now();
$$;
create function public.plan_people() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_limit integer;
begin
  perform 1 from public.subscriptions where org_id = new.org_id for update; -- two people joining at once take turns
  v_limit := public.people_limit(new.org_id);
  if v_limit is null then return new; end if;
  if tg_table_name = 'memberships' then
    if exists (select 1 from public.memberships where org_id = new.org_id and user_id = new.user_id)
       or (select count(*) from public.memberships where org_id = new.org_id) < v_limit then return new; end if;
    if public.acting_user() is null and auth.uid() = new.user_id then
      raise exception 'this workspace is on a trial and is full: ask its admin to choose a plan, then open this link again';
    end if;
  -- say it when inviting, not when the person accepts: open invitations count
  elsif (select count(*) from public.memberships where org_id = new.org_id) + (select count(*) from public.invitations
      where org_id = new.org_id and accepted_at is null and revoked_at is null and expires_at > now()) < v_limit then return new;
  end if;
  raise exception 'a trial is limited to % people, open invitations included: choose a plan in Settings › Plan & usage to add more', v_limit;
end $$;
revoke execute on function public.people_limit(uuid), public.plan_people() from public, anon, authenticated;
create trigger plan_people before insert on public.memberships for each row execute function public.plan_people();
create trigger plan_people before insert on public.invitations for each row execute function public.plan_people();

-- ═════════════════════════════════════════════ super admins
-- Two-step verification in this very session, always: 'open' (an API key acting as its creator) is refused too.
create function public.platform_check() returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists (select 1 from public.platform_admins where user_id = auth.uid()) then raise exception 'not allowed'; end if;
  if public.session_state() <> 'strong' then raise exception 'finish two-step verification to continue'; end if;
end $$;
-- null: not a super admin. 'setup': turn on two-step verification first.
create function public.platform_me() returns text language sql stable security definer set search_path = '' as $$
  select case public.session_state() when 'strong' then 'ok' else 'setup' end from public.platform_admins where user_id = auth.uid();
$$;

-- Accounts, never content. Newest first; the caller pages with limit/offset.
create function public.platform_companies(p_query text default '')
returns table (id uuid, name text, created_at timestamptz, plan text, chosen_plan text, status text, seats integer, trial_ends_at timestamptz,
  period_end timestamptz, paid_by_card boolean, people bigint, staff bigint, people_cap integer, modules_off text[],
  suspended_at timestamptz, suspended_reason text, delete_after timestamptz, admins jsonb)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare v_q text := lower(btrim(coalesce(p_query, '')));
begin
  perform public.platform_check();
  return query
  select o.id, o.name, o.created_at, (public.org_plan(o.id)).key, s.plan, s.status, s.seats, s.trial_ends_at,
    case when s.cancel_at_period_end or s.provider is not null then s.period_end end, s.provider is not null,
    (select count(*) from public.memberships m where m.org_id = o.id), public.staff_count(o.id), s.people_cap, o.modules_off,
    o.suspended_at, o.suspended_reason, o.delete_after,
    coalesce((select jsonb_agg(jsonb_build_object('name', p.full_name, 'email', u.email) order by p.full_name) from public.memberships m
      join public.profiles p on p.id = m.user_id join auth.users u on u.id = m.user_id where m.org_id = o.id and m.role = 'admin'), '[]')
  from public.organizations o join public.subscriptions s on s.org_id = o.id
  where v_q = '' or strpos(lower(o.name), v_q) > 0 or exists (select 1 from public.memberships m join auth.users u on u.id = m.user_id
    where m.org_id = o.id and m.role = 'admin' and strpos(lower(u.email), v_q) > 0)
  order by o.created_at desc, o.id;
end $$;

create function public.platform_company(p_org uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.platform_check();
  return (select jsonb_build_object(
    'usage', jsonb_build_object(
      'seats', jsonb_build_object('used', public.staff_count(o.id), 'limit', public.org_limit(o.id, 'seats')),
      'ai_actions', jsonb_build_object('used', public.usage_used(o.id, 'ai_actions'), 'limit', public.org_limit(o.id, 'ai_actions')),
      'automation_runs', jsonb_build_object('used', public.usage_used(o.id, 'automation_runs'), 'limit', public.org_limit(o.id, 'automation_runs')),
      'storage_bytes', jsonb_build_object('used', public.storage_used(o.id), 'limit', public.org_limit(o.id, 'storage_bytes'))),
    'log', coalesce((select jsonb_agg(to_jsonb(l) order by l.at desc, l.id desc) from (
      select g.id, g.at, g.action, g.detail, p.full_name as actor from public.platform_log g left join public.profiles p on p.id = g.actor_id
      where g.company_id = o.id order by g.at desc, g.id desc limit 30) l), '[]'))
    from public.organizations o where o.id = p_org);
end $$;

-- Every change goes through these two: check and lock the company first, write it down last.
create function public.platform_begin(p_org uuid) returns public.subscriptions language plpgsql security definer set search_path = '' as $$
declare s public.subscriptions;
begin
  perform public.platform_check();
  select * into s from public.subscriptions where org_id = p_org for update;
  if not found then raise exception 'unknown company'; end if;
  perform set_config('pf.platform', 'on', true);
  perform set_config('pf.system', 'on', true); -- the rules for a workspace's own people don't apply
  return s;
end $$;
create function public.platform_done(p_org uuid, p_action text, p_detail jsonb) returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.platform_log (actor_id, company_id, company_name, action, detail)
  select auth.uid(), id, name, p_action, jsonb_strip_nulls(p_detail) from public.organizations where id = p_org;
  perform set_config('pf.platform', '', true);
  perform set_config('pf.system', '', true);
end $$;

-- p_until null: no end date. Free ignores seats and date.
create function public.platform_set_plan(p_org uuid, p_plan text, p_seats integer default null, p_until timestamptz default null)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.subscriptions := public.platform_begin(p_org); v_paid boolean := p_plan <> 'free';
begin
  if s.provider is not null then raise exception 'this company pays by card: change its plan in Stripe'; end if;
  if p_plan is null or not exists (select 1 from public.plans where key = p_plan) then raise exception 'unknown plan'; end if;
  if v_paid and coalesce(p_seats, 0) not between 1 and 10000 then raise exception 'choose a number of seats'; end if;
  if v_paid and p_until <= now() then raise exception 'choose a date in the future'; end if;
  perform public.apply_subscription(p_org, p_plan, p_seats => p_seats, p_period_end => p_until, p_cancel_at_period_end => p_until is not null);
  perform public.platform_done(p_org, 'plan', jsonb_build_object('plan', p_plan, 'seats', case when v_paid then p_seats end, 'until', case when v_paid then p_until end));
end $$;

-- Starts, extends or restarts a Business trial. p_people null: no limit on people.
create function public.platform_set_trial(p_org uuid, p_until timestamptz, p_people integer)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.subscriptions := public.platform_begin(p_org);
begin
  if s.provider is not null then raise exception 'this company pays by card: change its plan in Stripe'; end if;
  if p_until is null or p_until <= now() or p_until > now() + interval '1 year' then raise exception 'a trial ends within a year from now'; end if;
  if p_people not between 1 and 10000 then raise exception 'choose a number of people'; end if;
  update public.subscriptions set plan = 'business', status = 'trialing', trial_ends_at = p_until, people_cap = p_people, seats = null, period = null,
    period_end = null, cancel_at_period_end = false, past_due_at = null, synced_at = clock_timestamp() where org_id = p_org;
  perform public.platform_done(p_org, 'trial', jsonb_build_object('until', p_until, 'people', p_people));
end $$;

create function public.platform_set_modules(p_org uuid, p_off text[]) returns void language plpgsql security definer set search_path = '' as $$
declare v_off text[] := array(select distinct x from unnest(coalesce(p_off, '{}')) x order by x);
begin
  perform public.platform_begin(p_org);
  update public.organizations set modules_off = v_off where id = p_org; -- the table refuses a name it doesn't know
  perform public.platform_done(p_org, 'modules', jsonb_build_object('off', v_off));
end $$;

create function public.platform_suspend(p_org uuid, p_on boolean, p_reason text default null) returns void language plpgsql security definer set search_path = '' as $$
declare v_reason text := nullif(btrim(p_reason), '');
begin
  perform public.platform_begin(p_org);
  if p_on is null then raise exception 'not allowed'; end if;
  update public.organizations set suspended_at = case when p_on then coalesce(suspended_at, now()) end, suspended_reason = case when p_on then v_reason end where id = p_org;
  perform public.platform_done(p_org, case when p_on then 'suspended' else 'reopened' end, jsonb_build_object('reason', case when p_on then v_reason end));
end $$;

revoke execute on function public.platform_check(), public.platform_begin(uuid), public.platform_done(uuid, text, jsonb) from public, anon, authenticated;
revoke execute on function public.platform_me(), public.platform_companies(text), public.platform_company(uuid), public.platform_set_plan(uuid, text, integer, timestamptz),
  public.platform_set_trial(uuid, timestamptz, integer), public.platform_set_modules(uuid, text[]), public.platform_suspend(uuid, boolean, text) from public, anon;
grant execute on function public.platform_me(), public.platform_companies(text), public.platform_company(uuid), public.platform_set_plan(uuid, text, integer, timestamptz),
  public.platform_set_trial(uuid, timestamptz, integer), public.platform_set_modules(uuid, text[]), public.platform_suspend(uuid, boolean, text) to authenticated;
