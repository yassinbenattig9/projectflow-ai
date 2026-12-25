-- Plans, trials, limits and usage. Everything a plan allows is decided and enforced here, at read time: no job has to
-- run for a trial to end. Going over a limit stops growth; it never deletes, hides or locks what is already there.
-- @exposes: billing_overview, plan_features, storage_has_room, audit_orgs

-- ═════════════════════════════════════════════ the plans (apps/web/src/features/billing/plans.ts is the same table; a test compares them)
-- Prices in euro cents, excluding VAT, per agent: monthly_cents per month, annual_cents per year. Null: not sold that way.
-- limits: a missing key = unlimited. Paid plans have the seats that were bought. ai_actions_per_seat is pooled per workspace.
create table public.plans (
  key text primary key,
  monthly_cents integer check (monthly_cents >= 0),
  annual_cents integer not null check (annual_cents >= 0),
  limits jsonb not null check (jsonb_typeof(limits) = 'object'),
  features jsonb not null check (jsonb_typeof(features) = 'array')
);
insert into public.plans (key, monthly_cents, annual_cents, limits, features) values
  ('free', 0, 0, '{"seats": 3, "projects": 2, "automation_runs": 500, "ai_actions": 100, "storage_bytes": 2147483648}', '["portal"]'),
  ('team', 1500, 14400, '{"automation_runs": 5000, "ai_actions_per_seat": 200, "storage_bytes": 21474836480}',
    '["portal", "sla", "import", "autopilot", "branding"]'),
  ('business', 2900, 28800, '{"automation_runs": 25000, "ai_actions_per_seat": 600, "storage_bytes": 107374182400}',
    '["portal", "sla", "import", "autopilot", "branding", "audit_log", "api", "webhooks", "sso", "custom_roles"]'),
  ('enterprise', null, 46800, '{"automation_runs": 100000, "ai_actions_per_seat": 1500, "storage_bytes": 1099511627776}',
    '["portal", "sla", "import", "autopilot", "branding", "audit_log", "api", "webhooks", "sso", "custom_roles"]');
alter table public.plans enable row level security;
revoke all on public.plans from public, anon, authenticated;
grant select on public.plans to service_role;

-- ═════════════════════════════════════════════ one subscription per workspace
create table public.subscriptions (
  org_id uuid primary key references public.organizations on delete cascade,
  plan text not null default 'business' references public.plans (key),
  -- past_due: a payment failed, 14 days of grace. paused: Stripe gave up or paused it, counts as Free.
  status text not null default 'trialing' check (status in ('trialing', 'active', 'past_due', 'paused')),
  period text check (period in ('month', 'year')),
  seats integer check (seats > 0), -- bought; null = not counted (trial, workspaces from before plans)
  trial_ends_at timestamptz,
  period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  past_due_at timestamptz,
  audit_until timestamptz, -- after a downgrade, audit entries up to this moment stay readable
  ai_cap integer check (ai_cap >= 0), -- set by the admins, below what the plan includes; 0 switches AI off
  provider text check (provider = 'stripe'),
  provider_customer_id text unique,
  provider_subscription_id text unique,
  checkout_session_id text, -- the last Checkout page opened, so a second one can close it
  synced_at timestamptz not null default now(), -- when the provider's state was read; older reads are ignored
  created_at timestamptz not null default now(),
  check (status <> 'trialing' or trial_ends_at is not null),
  check (not cancel_at_period_end or period_end is not null)
);
create index on public.subscriptions (plan);

-- Workspaces that exist today keep everything, with no end date.
insert into public.subscriptions (org_id, plan, status) select id, 'business', 'active' from public.organizations;

-- New ones start with 14 days of Business, no card.
create function public.subscription_start() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.subscriptions (org_id, trial_ends_at) values (new.id, now() + interval '14 days') on conflict do nothing;
  return null;
end $$;
create trigger subscription_start after insert on public.organizations for each row execute function public.subscription_start();
alter table public.organizations enable always trigger subscription_start; -- also for loads that switch triggers off (seed.sql)

-- ═════════════════════════════════════════════ what a workspace is entitled to, right now
create function public.plan_ends_at(s public.subscriptions) returns timestamptz language sql immutable set search_path = '' as $$
  select case s.status
    when 'trialing' then s.trial_ends_at
    when 'past_due' then s.past_due_at + interval '14 days'
    when 'paused' then '-infinity'
    else case when s.cancel_at_period_end then s.period_end end
  end;
$$;
create function public.org_plan(p_org uuid) returns public.plans language sql stable security definer set search_path = '' as $$
  select p from public.plans p where p.key = coalesce((
    select s.plan from public.subscriptions s where s.org_id = p_org and coalesce(public.plan_ends_at(s), 'infinity') > now()), 'free');
$$;
create function public.staff_count(p_org uuid) returns bigint language sql stable security definer set search_path = '' as $$
  select count(*) from public.memberships where org_id = p_org and role <> 'requester';
$$;
-- AI actions the plan includes this month, before the admins' own cap.
create function public.ai_included(p_org uuid) returns bigint language sql stable security definer set search_path = '' as $$
  select coalesce((p.limits->>'ai_actions')::bigint,
    (p.limits->>'ai_actions_per_seat')::bigint * coalesce((select seats from public.subscriptions where org_id = p_org), public.staff_count(p_org)))
  from public.org_plan(p_org) p;
$$;
create or replace function public.org_limit(p_org uuid, p_key text) returns bigint
language sql stable security definer set search_path = '' as $$
  select case p_key
    when 'seats' then coalesce((p.limits->>'seats')::bigint, (select seats from public.subscriptions where org_id = p_org))
    when 'ai_actions' then least(public.ai_included(p_org), (select ai_cap from public.subscriptions where org_id = p_org))
    else (p.limits->>p_key)::bigint end
  from public.org_plan(p_org) p;
$$;
create or replace function public.org_has(p_org uuid, p_feature text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p.features ? p_feature from public.org_plan(p_org) p;
$$;
-- What the plan includes, for screens to explain a locked setting. Nothing about price or usage; staff only.
create function public.plan_features(p_org uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select p.features from public.org_plan(p_org) p where public.is_staff(p_org);
$$;

-- ═════════════════════════════════════════════ monthly usage (calendar month, UTC)
-- AI: one row per person (nil uuid = the app itself, e.g. email triage), so admins see who uses it.
-- Automations: `subject` is only a counter slot, see usage_add.
create table public.org_usage (
  org_id uuid not null references public.organizations on delete cascade,
  key text not null check (key in ('ai_actions', 'automation_runs')),
  month date not null,
  subject uuid not null,
  used integer not null default 0 check (used >= 0),
  primary key (org_id, key, month, subject)
);
create table public.usage_notices (
  org_id uuid not null references public.organizations on delete cascade,
  key text not null,
  month date not null,
  level smallint not null check (level in (80, 100)),
  primary key (org_id, key, month, level)
);
create function public.usage_month() returns date language sql stable set search_path = '' as $$
  select date_trunc('month', now() at time zone 'utc')::date;
$$;
create function public.usage_used(p_org uuid, p_key text) returns bigint language sql stable security definer set search_path = '' as $$
  select coalesce(sum(used), 0)::bigint from public.org_usage where org_id = p_org and key = p_key and month = public.usage_month();
$$;

-- Tell the admins once a month at 80% and once at 100%. If someone else is sending it right now, leave it to them.
create function public.usage_warn(p_org uuid, p_key text) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_limit bigint := public.org_limit(p_org, p_key);
  v_used bigint := public.usage_used(p_org, p_key);
  v_level smallint := case when v_used >= v_limit then 100 when v_used * 5 >= v_limit * 4 then 80 end;
begin
  if v_level is null or v_limit = 0 -- 0: the admins switched AI off themselves
     or exists (select 1 from public.usage_notices where org_id = p_org and key = p_key and month = public.usage_month() and level >= v_level)
     or not pg_try_advisory_xact_lock(hashtextextended('usage_warn:' || p_org || p_key, 0)) then return; end if;
  insert into public.usage_notices (org_id, key, month, level) values (p_org, p_key, public.usage_month(), v_level) on conflict do nothing;
  if not found then return; end if;
  perform public.notify(p_org, m.user_id, 'billing',
    case p_key when 'ai_actions' then 'AI actions' else 'Automation runs' end || case v_level when 100 then ' used up for this month' else ': 80% used this month' end,
    case when p_key = 'ai_actions' and v_level = 100 then 'AI is paused until next month. Everything still works by hand.'
         when p_key = 'ai_actions' then v_used || ' of ' || v_limit || ' used. AI pauses at the limit; there is never an extra charge.'
         when v_level = 100 then 'Rules are paused until next month, except SLA rules. Core notifications are not affected.'
         else v_used || ' of ' || v_limit || ' used. At the limit rules pause, except SLA rules.' end,
    'billing', p_org)
  from public.memberships m where m.org_id = p_org and m.role = 'admin';
end $$;

-- Count one automation run. A counter row that another transaction holds is skipped and a new one started, so saving a
-- ticket never waits for (or deadlocks with) someone else's counter. The total is the sum of the rows.
create function public.usage_add(p_org uuid, p_key text) returns void language plpgsql security definer set search_path = '' as $$
declare v_subject uuid;
begin
  select subject into v_subject from public.org_usage where org_id = p_org and key = p_key and month = public.usage_month() limit 1 for update skip locked;
  if found then
    update public.org_usage set used = used + 1 where org_id = p_org and key = p_key and month = public.usage_month() and subject = v_subject;
  else
    insert into public.org_usage (org_id, key, month, subject, used) values (p_org, p_key, public.usage_month(), gen_random_uuid(), 1);
  end if;
  perform public.usage_warn(p_org, p_key);
end $$;

-- ═════════════════════════════════════════════ seats: agents, managers and admins; requesters are free
create function public.plan_seats() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_limit bigint;
begin
  if new.role = 'requester' or (tg_op = 'UPDATE' and old.role <> 'requester') then return new; end if;
  perform 1 from public.subscriptions where org_id = new.org_id for update; -- two people joining at once take turns
  v_limit := public.org_limit(new.org_id, 'seats');
  if public.staff_count(new.org_id) >= v_limit then
    if public.acting_user() is null and auth.uid() = new.user_id then
      raise exception 'this workspace has no free seat: ask its admin to add one, then open this link again';
    end if;
    raise exception 'all % seats are in use: add a seat in Settings › Plan & usage, or give someone the requester role', v_limit;
  end if;
  return new;
end $$;
create trigger plan_seats before insert or update of role on public.memberships for each row execute function public.plan_seats();

-- Say it when inviting, not when the person accepts. Open invitations count as taken.
create function public.plan_invites() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_limit bigint := public.org_limit(new.org_id, 'seats');
begin
  if new.role <> 'requester' and public.staff_count(new.org_id) + (select count(*) from public.invitations i
      where i.org_id = new.org_id and i.role <> 'requester' and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()) >= v_limit then
    raise exception 'all % seats are in use or held by open invitations: add a seat in Settings › Plan & usage, or revoke an invitation', v_limit;
  end if;
  return new;
end $$;
create trigger plan_invites before insert on public.invitations for each row execute function public.plan_invites();

-- ═════════════════════════════════════════════ projects: the ones still open
create function public.plan_projects() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_limit bigint;
begin
  if new.status in ('done', 'rejected', 'cancelled') or (tg_op = 'UPDATE' and old.status not in ('done', 'rejected', 'cancelled')) then return new; end if;
  perform 1 from public.subscriptions where org_id = new.org_id for update;
  v_limit := public.org_limit(new.org_id, 'projects');
  if (select count(*) from public.projects where org_id = new.org_id and status not in ('done', 'rejected', 'cancelled')) >= v_limit then
    raise exception 'this workspace already has % open projects, the most its plan allows: finish or cancel one, or ask an admin to upgrade', v_limit;
  end if;
  return new;
end $$;
create trigger plan_projects before insert or update of status on public.projects for each row execute function public.plan_projects();

-- ═════════════════════════════════════════════ file storage
-- shortcut: adds up the workspace's files on each upload; keep a running total when a workspace passes ~100,000 files
create function public.storage_used(p_org uuid) returns bigint language plpgsql stable security definer set search_path = '' as $$
begin -- plpgsql: the prefix is known when the query is planned, so Storage's index on the name is used
  return (select coalesce(sum((o.metadata->>'size')::bigint), 0) from storage.objects o where o.bucket_id = 'attachments' and o.name like p_org::text || '/%');
end $$;
-- Used by the upload policy. Raises so the person learns why, instead of "row-level security".
create function public.storage_has_room(p_org uuid) returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_member(p_org) then return false; end if;
  if public.storage_used(p_org) >= public.org_limit(p_org, 'storage_bytes') then
    raise exception 'this workspace has used all its file storage: delete files you no longer need, or ask an admin to upgrade';
  end if;
  return true;
end $$;
create or replace function public.files_object_ok(p_name text, p_write boolean)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(case
    when array_length(f, 1) = 3
     and f[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and f[3] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then case when p_write then public.files_can_write(f[1]::uuid, f[2], f[3]::uuid) and public.storage_has_room(f[1]::uuid)
              else public.files_can_read(f[1]::uuid, f[2], f[3]::uuid) end
  end, false)
  from (select storage.foldername(p_name) f) x;
$$;
-- The policy can't know the size of the file that is arriving, nor see uploads running at the same time: this can.
create function public.plan_storage() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.subscriptions where org_id = new.org_id for update;
  if public.storage_used(new.org_id) > public.org_limit(new.org_id, 'storage_bytes') then
    raise exception 'this workspace has used all its file storage: delete files you no longer need, or ask an admin to upgrade';
  end if;
  return new;
end $$;
create trigger plan_storage before insert on public.attachments for each row execute function public.plan_storage();

-- ═════════════════════════════════════════════ automations: paused when the month's runs are used up, except SLA rules
create function public.automation_paused(p_org uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(public.usage_used(p_org, 'automation_runs') >= public.org_limit(p_org, 'automation_runs'), false);
$$;

create or replace function public.automation_fire(r public.automation_rules, p_kind text, p_id uuid, p_trigger text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_chain text := coalesce(current_setting('pf.automation_chain', true), '');
  v_runs integer := coalesce(nullif(current_setting('pf.automation_runs', true), '')::integer, 0);
  v_sys text := coalesce(current_setting('pf.system', true), '');
  v_name text := coalesce(current_setting('pf.automation', true), '');
  v_res jsonb; v_err text;
begin
  if strpos(v_chain, r.id::text) > 0 then return; end if;
  if cardinality(string_to_array(nullif(v_chain, ''), ',')) - 1 >= 3 or v_runs >= 50 then
    insert into public.automation_runs (org_id, rule_id, rule_name, entity_type, entity_id, trigger, matched, error)
    values (r.org_id, r.id, r.name, p_kind, p_id, p_trigger, false, 'loop_guard');
    return;
  end if;
  if p_trigger not like 'ticket_sla_%' and public.automation_paused(r.org_id) then
    perform public.usage_warn(r.org_id, 'automation_runs'); -- a downgrade can put a workspace over without a last run
    return;
  end if;
  perform set_config('pf.automation_runs', (v_runs + 1)::text, true);
  perform set_config('pf.automation_chain', v_chain || ',' || r.id::text, true);
  perform set_config('pf.automation', r.name, true);
  perform set_config('pf.system', 'on', true);
  begin
    v_res := public.automation_execute(r.org_id, r.name, r.created_by, r.match, r.conditions, r.actions, p_kind, p_id, false);
  exception when others then
    v_err := sqlerrm;
  end;
  perform set_config('pf.system', v_sys, true);
  perform set_config('pf.automation', v_name, true);
  perform set_config('pf.automation_chain', v_chain, true);
  insert into public.automation_runs (org_id, rule_id, rule_name, entity_type, entity_id, trigger, matched, actions, error)
  values (r.org_id, r.id, r.name, p_kind, p_id, p_trigger, coalesce((v_res->>'matched')::boolean, false), coalesce(v_res->'actions', '[]'),
    coalesce(v_err, (select x->>'error' from jsonb_array_elements(v_res->'actions') x where x ? 'error' limit 1)));
  if (v_res->>'matched')::boolean then
    update public.automation_rules set run_count = run_count + 1, last_run_at = now() where id = r.id;
    perform public.usage_add(r.org_id, 'automation_runs'); -- only runs that did something count
  end if;
end $$;

-- The sweep leaves paused workspaces alone: what waits is picked up when they resume.
create or replace function public.run_automations()
returns integer language plpgsql security definer set search_path = '' as $$
declare r public.automation_rules; x record; n integer := 0; v_org uuid;
begin
  delete from public.automation_runs where created_at < now() - interval '90 days';
  for r in
    select * from public.automation_rules
    where enabled and trigger->>'type' in ('ticket_sla_at_risk', 'ticket_sla_breached', 'ticket_idle', 'task_overdue')
      and (trigger->>'type' like 'ticket_sla_%' or not public.automation_paused(org_id))
    order by created_at, id
  loop
    for x in
      select k.kind, k.id, k.mark from (
        select 'ticket'::text kind, t.id, 'risk:' || t.resolution_due::text mark from public.tickets t
        where r.trigger->>'type' = 'ticket_sla_at_risk' and t.org_id = r.org_id
          and t.status in ('new', 'queued', 'assigned', 'in_progress') and t.resolution_due > now()
          and now() >= t.created_at + (t.resolution_due - t.created_at) * ((r.trigger->>'percent')::float8 / 100)
        union all
        select 'ticket', t.id, 'breach:' || t.resolution_due::text from public.tickets t
        where r.trigger->>'type' = 'ticket_sla_breached' and t.org_id = r.org_id
          and t.status in ('new', 'queued', 'assigned', 'in_progress') and t.resolution_due <= now()
        union all
        select 'ticket', t.id, 'idle:' || extract(epoch from la.at)::bigint::text from public.tickets t
        cross join lateral (select greatest(t.created_at, (select max(c.created_at) from public.ticket_comments c where c.ticket_id = t.id)) at) la
        where r.trigger->>'type' = 'ticket_idle' and t.org_id = r.org_id
          and t.status in ('new', 'queued', 'assigned', 'in_progress', 'pending_user')
          and la.at < now() - make_interval(hours => (r.trigger->>'hours')::integer)
        union all
        select 'task', k.id, 'overdue:' || k.due_date::text from public.tasks k join public.organizations o on o.id = k.org_id
        where r.trigger->>'type' = 'task_overdue' and k.org_id = r.org_id
          and k.status <> 'done' and k.due_date < (now() at time zone o.timezone)::date
      ) k
      where not exists (select 1 from public.automation_marks m where m.rule_id = r.id and m.entity_id = k.id and m.mark = k.mark)
      limit 200
    loop
      insert into public.automation_marks (rule_id, org_id, entity_id, mark) values (r.id, r.org_id, x.id, x.mark);
      perform set_config('pf.automation_runs', '0', true);
      perform public.automation_fire(r, x.kind, x.id, r.trigger->>'type');
      n := n + 1;
    end loop;
  end loop;

  for v_org in select distinct org_id from public.automation_rules
    where enabled and trigger->>'type' = 'project_health_changed' and not public.automation_paused(org_id)
  loop
    for x in
      select o.project_id, o.health, s.health as before from public.project_overview(v_org) o
      left join public.automation_project_health s on s.project_id = o.project_id
      where o.health is not null and o.health is distinct from s.health
    loop
      insert into public.automation_project_health (project_id, org_id, health) values (x.project_id, v_org, x.health)
      on conflict (project_id) do update set health = excluded.health, seen_at = now();
      if x.before is not null then -- the first sighting is only a baseline
        perform set_config('pf.automation_runs', '0', true);
        perform public.automation_dispatch(v_org, 'project_health_changed', 'project', x.project_id, jsonb_build_object('from', x.before, 'to', x.health));
        n := n + 1;
      end if;
    end loop;
  end loop;
  return n;
end $$;

-- ═════════════════════════════════════════════ features that already exist: changing them needs the plan, what is set keeps working
create function public.plan_sla() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if public.acting_user() is not null and not public.org_has(new.org_id, 'sla') then
    raise exception 'changing SLA targets is part of the Team plan: the current targets keep working';
  end if;
  return new;
end $$;
create trigger plan_sla before insert or update on public.sla_policies for each row execute function public.plan_sla();

create function public.plan_autopilot() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if public.acting_user() is not null and new.mode <> 'off' and not public.org_has(new.org_id, 'autopilot') then
    raise exception 'Autopilot is part of the Team plan: ask an admin to upgrade';
  end if;
  return new;
end $$;
create trigger plan_autopilot before insert or update on public.autopilot_settings for each row execute function public.plan_autopilot();

-- Audit log: recording never stops. Without the feature, entries from before it lapsed stay readable, later ones wait for an upgrade.
create function public.audit_until(p_org uuid) returns timestamptz language sql stable security definer set search_path = '' as $$
  select case when public.org_has(p_org, 'audit_log') then 'infinity'
    else greatest(s.audit_until, case when p.features ? 'audit_log' then public.plan_ends_at(s) end) end
  from public.subscriptions s join public.plans p on p.key = s.plan where s.org_id = p_org;
$$;
create function public.audit_orgs() returns table (org_id uuid, until timestamptz) language sql stable security definer set search_path = '' as $$
  select m.org_id, public.audit_until(m.org_id) from public.memberships m where m.user_id = auth.uid() and m.role = 'admin';
$$;
drop policy audit_read on public.audit_log;
create policy audit_read on public.audit_log for select to authenticated
  using (exists (select 1 from public.audit_orgs() a where a.org_id = audit_log.org_id and audit_log.created_at <= a.until));

-- ═════════════════════════════════════════════ AI quota: per person, per workspace, then the platform's own safety limit
alter table public.quota_limits add column org_per_day integer check (org_per_day > 0); -- one workspace per UTC day; set = an AI kind
update public.quota_limits set org_per_day = case kind when 'ai' then 2000 when 'copilot' then 500 end where kind in ('ai', 'copilot');

-- As before, plus p_org: AI counts against the workspace's day and month too. p_user null = the app itself (email triage, autopilot).
-- Returns {allowed, reason ('org' | 'window' | 'day' | 'org_day' | 'org_month' | 'global' when refused), retry_after_s, remaining_day}.
drop function public.consume_quota(uuid, text, int);
create function public.consume_quota(p_user uuid, p_kind text, p_cost int default 1, p_org uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  l public.quota_limits;
  win timestamptz;
  today timestamptz := date_trunc('day', now(), 'UTC');
  nil constant uuid := '00000000-0000-0000-0000-000000000000';
  n bigint;
  why text;
begin
  if coalesce(p_user, p_org) is null or coalesce(p_cost, 0) < 1 then raise exception 'Invalid quota request'; end if;
  select * into l from public.quota_limits where kind = p_kind;
  if not found then raise exception 'Unknown quota kind %', p_kind; end if;
  -- never let one workspace's member spend another's allowance
  if p_user is not null and p_org is not null and not exists (select 1 from public.memberships where org_id = p_org and user_id = p_user) then
    return jsonb_build_object('allowed', false, 'reason', 'org', 'retry_after_s', 0, 'remaining_day', null);
  end if;
  win := to_timestamp(floor(extract(epoch from now()) / l.window_s) * l.window_s);

  begin
    if p_user is not null then
      insert into public.quota_usage as u (kind, subject, scope, bucket, used) values (p_kind, p_user, 'window', win, p_cost)
        on conflict (kind, subject, scope, bucket) do update set used = u.used + excluded.used returning used into n;
      if n > l.per_window then why := 'window'; raise exception using errcode = 'PFQ01'; end if;

      if l.per_day is not null then
        insert into public.quota_usage as u (kind, subject, scope, bucket, used) values (p_kind, p_user, 'day', today, p_cost)
          on conflict (kind, subject, scope, bucket) do update set used = u.used + excluded.used returning used into n;
        if n > l.per_day then why := 'day'; raise exception using errcode = 'PFQ01'; end if;
      end if;
    end if;

    if p_org is not null and l.org_per_day is not null then
      insert into public.quota_usage as u (kind, subject, scope, bucket, used) values (p_kind, p_org, 'day', today, p_cost)
        on conflict (kind, subject, scope, bucket) do update set used = u.used + excluded.used returning used into n;
      if n > l.org_per_day then why := 'org_day'; raise exception using errcode = 'PFQ01'; end if;

      perform 1 from public.subscriptions where org_id = p_org for update; -- requests of one workspace take turns: the month is exact
      if public.usage_used(p_org, 'ai_actions') + p_cost > public.org_limit(p_org, 'ai_actions') then
        why := 'org_month'; raise exception using errcode = 'PFQ01';
      end if;
      insert into public.org_usage as u (org_id, key, month, subject, used) values (p_org, 'ai_actions', public.usage_month(), coalesce(p_user, nil), p_cost)
        on conflict (org_id, key, month, subject) do update set used = u.used + excluded.used;
    end if;

    if l.global_per_day is not null then
      insert into public.quota_usage as u (kind, subject, scope, bucket, used) values (p_kind, nil, 'day', today, p_cost)
        on conflict (kind, subject, scope, bucket) do update set used = u.used + excluded.used returning used into n;
      if n > l.global_per_day then why := 'global'; raise exception using errcode = 'PFQ01'; end if;
    end if;
  exception when sqlstate 'PFQ01' then
    -- the block's increments are rolled back: a refused request costs nothing
    if why = 'org_month' then perform public.usage_warn(p_org, 'ai_actions'); end if;
    return jsonb_build_object('allowed', false, 'reason', why,
      'retry_after_s', greatest(1, ceil(extract(epoch from
        case why when 'window' then win + make_interval(secs => l.window_s)
                 when 'org_month' then date_trunc('month', now(), 'UTC') + interval '1 month'
                 else today + interval '1 day' end - now())))::int,
      'remaining_day', case when l.per_day is null then null else greatest(0, l.per_day - coalesce((select used from public.quota_usage
        where kind = p_kind and subject = p_user and scope = 'day' and bucket = today), 0)) end);
  end;
  if p_org is not null and l.org_per_day is not null then perform public.usage_warn(p_org, 'ai_actions'); end if;

  -- garbage collection on write, about once per 100 calls: only today's and yesterday's rows are ever read
  if random() < 0.01 then delete from public.quota_usage where bucket < now() - interval '2 days'; end if;

  return jsonb_build_object('allowed', true, 'reason', null, 'retry_after_s', 0,
    'remaining_day', case when l.per_day is null then null else greatest(0, l.per_day - coalesce((select used from public.quota_usage
      where kind = p_kind and subject = p_user and scope = 'day' and bucket = today), 0)) end);
end $$;
revoke execute on function public.consume_quota(uuid, text, int, uuid) from public, anon, authenticated;
grant execute on function public.consume_quota(uuid, text, int, uuid) to service_role;

-- ═════════════════════════════════════════════ asking for a plan (when Stripe isn't connected, and always for Enterprise)
create table public.billing_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations on delete cascade,
  plan text not null references public.plans (key) check (plan <> 'free'),
  seats integer not null check (seats between 1 and 1000),
  period text not null check (period in ('month', 'year')),
  quoted_cents integer not null, -- what the person was shown: excluding VAT, per month or per year
  status text not null default 'open' check (status in ('open', 'cancelled', 'applied')),
  created_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create unique index billing_requests_open on public.billing_requests (org_id) where status = 'open';
create index on public.billing_requests (org_id, created_at desc);
create index on public.billing_requests (created_by);

create function public.billing_requests_guard() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if public.acting_user() is not null and (old.status <> 'open' or new.status <> 'cancelled') then
      raise exception 'only an open request can be cancelled';
    end if;
    new.closed_at := case when new.status <> 'open' then now() end;
    return new;
  end if;
  select new.seats * case new.period when 'month' then monthly_cents else annual_cents end into new.quoted_cents from public.plans where key = new.plan;
  if new.quoted_cents is null then raise exception 'this plan is billed once a year'; end if;
  if new.seats < public.staff_count(new.org_id) then
    raise exception '% people hold a seat: choose at least that many, or give someone the requester role first', public.staff_count(new.org_id);
  end if;
  new.created_by := coalesce(auth.uid(), new.created_by);
  new.created_at := now();
  return new;
end $$;
create trigger billing_requests_guard before insert or update on public.billing_requests for each row execute function public.billing_requests_guard();

-- What a person may change on the subscription itself: the AI cap, and cancelling or keeping a plan that is not paid through Stripe.
create function public.subscriptions_guard() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if public.acting_user() is not null and new.cancel_at_period_end is distinct from old.cancel_at_period_end then
    if old.provider is not null then raise exception 'this plan is paid through Stripe: cancel it from Settings › Plan & usage'; end if;
    if old.status <> 'active' or old.period_end is null or old.period_end < now() then raise exception 'there is no running plan to cancel'; end if;
  end if;
  return new;
end $$;
create trigger subscriptions_guard before update on public.subscriptions for each row execute function public.subscriptions_guard();

-- ═════════════════════════════════════════════ the one place a plan changes (service role: the Stripe webhook, or the operator by hand)
-- By hand: select apply_subscription('<org id>', 'team', p_seats => 5, p_period => 'year', p_period_end => '2027-12-31');
-- Returns 'applied', 'stale' (a newer state is already stored) or 'duplicate' (the workspace pays with another subscription).
create function public.apply_subscription(p_org uuid, p_plan text, p_seats integer default null, p_period text default null,
  p_status text default 'active', p_period_end timestamptz default null, p_cancel_at_period_end boolean default false,
  p_customer text default null, p_subscription text default null, p_as_of timestamptz default clock_timestamp())
returns text language plpgsql security definer set search_path = '' as $$
declare
  s public.subscriptions;
  v_plan text;
  v_before text; v_after text;
begin
  select * into s from public.subscriptions where org_id = p_org for update;
  if not found then raise exception 'Unknown workspace %', p_org; end if;
  if p_plan is null and s.provider_subscription_id is null then raise exception 'A new subscription needs a plan'; end if;
  v_plan := coalesce(p_plan, s.plan); -- null: a price we can't name, on a subscription we know
  if s.provider_subscription_id is distinct from p_subscription and (s.provider_subscription_id is not null or v_plan = 'free') then return 'duplicate'; end if;
  if s.synced_at > p_as_of then return 'stale'; end if;
  if v_plan <> 'free' and p_seats is null then raise exception 'A paid plan needs a number of seats'; end if;
  v_before := (public.org_plan(p_org)).key;

  update public.subscriptions set
    plan = v_plan, status = p_status,
    seats = case when v_plan <> 'free' then p_seats end,
    period = case when v_plan <> 'free' then p_period end,
    period_end = case when v_plan <> 'free' then p_period_end end,
    cancel_at_period_end = v_plan <> 'free' and p_cancel_at_period_end,
    past_due_at = case when p_status = 'past_due' then coalesce(s.past_due_at, now()) end,
    audit_until = least(public.audit_until(p_org), now()),
    provider = case when v_plan <> 'free' and p_subscription is not null then 'stripe' end,
    provider_customer_id = coalesce(p_customer, s.provider_customer_id),
    provider_subscription_id = case when v_plan <> 'free' then p_subscription end,
    synced_at = p_as_of
  where org_id = p_org;
  if v_plan <> 'free' then update public.billing_requests set status = 'applied' where org_id = p_org and status = 'open'; end if;

  v_after := (public.org_plan(p_org)).key;
  if p_status = 'past_due' and s.status <> 'past_due' then
    perform public.notify(p_org, m.user_id, 'billing', 'Payment failed: update your card', 'Your plan keeps working for 14 days while you fix it.', 'billing', p_org)
    from public.memberships m where m.org_id = p_org and m.role = 'admin';
  elsif v_after <> v_before or (s.status <> 'active' and p_status = 'active') then
    perform public.notify(p_org, m.user_id, 'billing', 'Your workspace is on the ' || initcap(v_after) || ' plan',
      case when v_after = 'free' then 'Nothing was deleted. Limits apply to what you add from now on.' else 'Seats: ' || p_seats end, 'billing', p_org)
    from public.memberships m where m.org_id = p_org and m.role = 'admin';
  end if;
  return 'applied';
end $$;

-- Provider events, each handled once. begin() returns the moment to read the provider's state at, or null when it was already handled.
create table public.billing_events (
  id text primary key,
  type text not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);
create function public.billing_event_begin(p_id text default null, p_type text default null) returns timestamptz
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.billing_events where received_at < now() - interval '90 days';
  if p_id is not null then
    insert into public.billing_events (id, type) values (p_id, p_type) on conflict do nothing;
    if exists (select 1 from public.billing_events where id = p_id and processed_at is not null) then return null; end if;
  end if;
  return clock_timestamp();
end $$;

-- ═════════════════════════════════════════════ the Plan & usage screen, in one call (admins)
create function public.billing_overview(p_org uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if public.my_role(p_org) is distinct from 'admin' then raise exception 'only admins can see the plan and its usage'; end if;
  return (select jsonb_build_object(
    'plan', (public.org_plan(p_org)).key, 'chosen_plan', s.plan, 'status', s.status, 'period', s.period, 'seats', s.seats,
    'trial_ends_at', s.trial_ends_at, 'period_end', s.period_end, 'cancel_at_period_end', s.cancel_at_period_end,
    'ends_at', nullif(public.plan_ends_at(s), '-infinity'), 'provider', s.provider, 'has_customer', s.provider_customer_id is not null,
    'ai_cap', s.ai_cap, 'ai_included', public.ai_included(p_org),
    'resets_at', date_trunc('month', now(), 'UTC') + interval '1 month',
    'usage', jsonb_build_object(
      'seats', jsonb_build_object('used', public.staff_count(p_org), 'limit', public.org_limit(p_org, 'seats')),
      'projects', jsonb_build_object('used', (select count(*) from public.projects where org_id = p_org and status not in ('done', 'rejected', 'cancelled')),
        'limit', public.org_limit(p_org, 'projects')),
      'automation_runs', jsonb_build_object('used', public.usage_used(p_org, 'automation_runs'), 'limit', public.org_limit(p_org, 'automation_runs')),
      'ai_actions', jsonb_build_object('used', public.usage_used(p_org, 'ai_actions'), 'limit', public.org_limit(p_org, 'ai_actions')),
      'storage_bytes', jsonb_build_object('used', public.storage_used(p_org), 'limit', public.org_limit(p_org, 'storage_bytes'))),
    'request', (select to_jsonb(q) from (select r.id, r.plan, r.seats, r.period, r.quoted_cents, r.created_at, p.full_name as created_by
      from public.billing_requests r left join public.profiles p on p.id = r.created_by where r.org_id = p_org and r.status = 'open') q))
    from public.subscriptions s where s.org_id = p_org);
end $$;

-- ═════════════════════════════════════════════ access
alter table public.subscriptions enable row level security;
alter table public.org_usage enable row level security;
alter table public.usage_notices enable row level security;
alter table public.billing_requests enable row level security;
alter table public.billing_events enable row level security;
revoke all on public.subscriptions, public.org_usage, public.usage_notices, public.billing_requests, public.billing_events from public, anon, authenticated;
grant select, insert, update, delete on public.subscriptions, public.org_usage, public.usage_notices, public.billing_requests, public.billing_events to service_role;

-- the provider's ids stay on the server
grant select (org_id, plan, status, period, seats, trial_ends_at, period_end, cancel_at_period_end, past_due_at, ai_cap, provider) on public.subscriptions to authenticated;
grant update (ai_cap, cancel_at_period_end) on public.subscriptions to authenticated;
create policy subscriptions_read on public.subscriptions for select to authenticated using (public.my_role(org_id) = 'admin');
create policy subscriptions_update on public.subscriptions for update to authenticated
  using (public.my_role(org_id) = 'admin') with check (public.my_role(org_id) = 'admin');

grant select on public.org_usage to authenticated;
create policy org_usage_read on public.org_usage for select to authenticated using (public.my_role(org_id) = 'admin');

grant select on public.billing_requests to authenticated;
grant insert (org_id, plan, seats, period), update (status) on public.billing_requests to authenticated;
create policy billing_requests_read on public.billing_requests for select to authenticated using (public.my_role(org_id) = 'admin');
create policy billing_requests_insert on public.billing_requests for insert to authenticated with check (public.my_role(org_id) = 'admin');
create policy billing_requests_update on public.billing_requests for update to authenticated
  using (public.my_role(org_id) = 'admin') with check (public.my_role(org_id) = 'admin');

create trigger audit after update on public.subscriptions for each row
  execute function public.audit_row('org_id', 'provider_customer_id', 'provider_subscription_id', 'checkout_session_id', 'synced_at', 'audit_until', 'created_at');
create trigger audit after insert or update on public.billing_requests for each row execute function public.audit_row('id');

revoke execute on function public.subscription_start(), public.plan_seats(), public.plan_invites(), public.plan_projects(), public.plan_storage(),
  public.plan_sla(), public.plan_autopilot(), public.billing_requests_guard(), public.subscriptions_guard() from public, anon, authenticated;
revoke execute on function public.plan_ends_at(public.subscriptions), public.org_plan(uuid), public.staff_count(uuid), public.ai_included(uuid),
  public.usage_month(), public.usage_used(uuid, text), public.usage_warn(uuid, text), public.usage_add(uuid, text), public.storage_used(uuid),
  public.automation_paused(uuid), public.audit_until(uuid), public.billing_event_begin(text, text),
  public.apply_subscription(uuid, text, integer, text, text, timestamptz, boolean, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.staff_count(uuid), public.org_plan(uuid), public.billing_event_begin(text, text),
  public.apply_subscription(uuid, text, integer, text, text, timestamptz, boolean, text, text, timestamptz) to service_role;
revoke execute on function public.billing_overview(uuid), public.plan_features(uuid), public.storage_has_room(uuid), public.audit_orgs() from public, anon;
grant execute on function public.billing_overview(uuid), public.plan_features(uuid), public.storage_has_room(uuid), public.audit_orgs() to authenticated, service_role;
