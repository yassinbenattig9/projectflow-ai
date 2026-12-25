-- Account security: two-step verification enforced in the database, sessions, sign-in history, audit retention, domain auto-join.
-- docs/SECURITY.md explains the rules and the hosted Supabase Auth settings this depends on.
-- @exposes: session_state, security_me, mfa_codes_new, mfa_recover, my_sessions, end_sessions, security_members, mfa_reset_member
-- @exposes: security_require_mfa, security_set_retention, log_export, domain_workspaces, domain_join, session_blocked_orgs

-- ═════════════════════════════════════════════ tables
create table public.security_settings (
  org_id uuid primary key references public.organizations (id) on delete cascade,
  mfa_required_from timestamptz,                                                       -- null = optional
  audit_retention_days integer check (audit_retention_days between 90 and 3650)        -- null = kept for good
);
alter table public.security_settings enable row level security;
revoke all on public.security_settings from anon, authenticated;
grant select on public.security_settings to authenticated; -- written by security_require_mfa() and security_set_retention()
create policy security_settings_read on public.security_settings for select to authenticated using (public.my_role(org_id) = 'admin');
create trigger audit after insert or update on public.security_settings for each row execute function public.audit_row('org_id');

-- Server-only: one row per person. Hashes of random 80-bit codes, so a fast hash is enough; the row dies with the authenticator.
create table public.security_recovery (
  user_id uuid primary key references auth.users (id) on delete cascade,
  hashes text[] not null default '{}',
  tries integer not null default 0,
  tries_from timestamptz not null default now()
);
alter table public.security_recovery enable row level security;
revoke all on public.security_recovery from anon, authenticated;

-- Server-only: where each person has signed in from. An unseen browser or network sends an email.
create table public.security_devices (
  user_id uuid not null references auth.users (id) on delete cascade,
  device text not null,
  network text not null,
  last_seen timestamptz not null default now(),
  primary key (user_id, device, network)
);
alter table public.security_devices enable row level security;
revoke all on public.security_devices from anon, authenticated;

create table public.workspace_domains (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  domain text not null check (char_length(domain) <= 253 and domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$'),
  token text not null default encode(extensions.gen_random_bytes(16), 'hex'),
  verified_at timestamptz,
  auto_join boolean not null default false,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (org_id, domain)
);
create index on public.workspace_domains (domain) where auto_join;
create index on public.workspace_domains (created_by);
alter table public.workspace_domains enable row level security;
revoke all on public.workspace_domains from anon, authenticated;
grant select, delete on public.workspace_domains to authenticated;
grant insert (org_id, domain) on public.workspace_domains to authenticated;
grant update (auto_join) on public.workspace_domains to authenticated;
create policy workspace_domains_admin on public.workspace_domains for all to authenticated
  using (public.my_role(org_id) = 'admin') with check (public.my_role(org_id) = 'admin');
create trigger audit after insert or update or delete on public.workspace_domains for each row execute function public.audit_row('id', 'token');

create function public.workspace_domains_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    if new.domain ~ '^(.+\.)?(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|rocketmail|icloud|me|mac|aol|gmx|web|mail|proton|protonmail|pm|zoho|yandex|fastmail|hey|tutanota|tuta|hushmail|mailinator|yopmail|guerrillamail|orange|wanadoo|free|sfr|neuf|laposte|bbox|numericable|t-online|libero|topnet|planet|gnet|qq|163|126|sina|rediffmail|comcast|verizon|att|sbcglobal|btinternet|sky|virginmedia)\.(com|net|org|fr|de|co\.uk|ch|me|it|es|be|ca|eu|tn|cn|in|ru|io|at|app|fm)$' then
      raise exception 'this is a public email provider: anyone can have an address there';
    end if;
    perform 1 from public.organizations where id = new.org_id for update;
    if (select count(*) from public.workspace_domains where org_id = new.org_id) >= 20 then raise exception 'a workspace can have 20 domains at most'; end if;
  end if;
  if new.auto_join and new.verified_at is null then raise exception 'prove that you own this domain first'; end if;
  return new;
end $$;
create trigger guard before insert or update on public.workspace_domains for each row execute function public.workspace_domains_guard();
revoke execute on function public.workspace_domains_guard() from public, anon, authenticated;
insert into public.quota_limits (kind, per_window, window_s) values ('domain_check', 10, 60);

-- ═════════════════════════════════════════════ audit log: who from where, and events that are not a row change
create function public.request_ip() returns inet language plpgsql stable set search_path = '' as $$
declare h jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
begin
  -- Supabase sits behind Cloudflare, which overwrites cf-connecting-ip; x-forwarded-for can be forged and is only a fallback
  return btrim(coalesce(h->>'cf-connecting-ip', split_part(h->>'x-forwarded-for', ',', 1)))::inet;
exception when others then return null; -- an odd header must never undo the change being recorded
end $$;

-- "Chrome · macOS": readable in both languages, and stable when a browser updates itself.
create function public.device_name(p_ua text) returns text language sql immutable set search_path = '' as $$
  select case when coalesce(btrim(p_ua), '') = '' then null else concat_ws(' · ',
    case when p_ua ~ 'Edg(e|A|iOS)?/' then 'Edge' when p_ua ~ 'OPR/|Opera' then 'Opera' when p_ua ~ 'SamsungBrowser/' then 'Samsung Internet'
      when p_ua ~ 'Firefox/|FxiOS/' then 'Firefox' when p_ua ~ 'Chrome/|CriOS/' then 'Chrome' when p_ua ~ 'Safari/' then 'Safari'
      when p_ua ~* '^dart' then 'ProjectFlow mobile' else left(regexp_replace(split_part(btrim(p_ua), '/', 1), '[^A-Za-z0-9 ._-]', '', 'g'), 40) end,
    case when p_ua ~ 'iPhone|iPad|iPod' then 'iOS' when p_ua ~ 'Android' then 'Android' when p_ua ~ 'Windows' then 'Windows'
      when p_ua ~ 'Mac OS X|Macintosh' then 'macOS' when p_ua ~ 'CrOS' then 'ChromeOS' when p_ua ~ 'Linux' then 'Linux' end) end;
$$;
create function public.request_device() returns text language plpgsql stable set search_path = '' as $$
begin
  return public.device_name(nullif(current_setting('request.headers', true), '')::jsonb->>'user-agent');
exception when others then return null;
end $$;
revoke execute on function public.request_ip(), public.device_name(text), public.request_device() from public, anon, authenticated;
grant execute on function public.request_ip(), public.device_name(text), public.request_device() to service_role;

alter table public.audit_log add column ip inet, add column device text;
alter table public.audit_log alter column ip set default public.request_ip(), alter column device set default public.request_device();
alter table public.audit_log drop constraint audit_log_action_check;
alter table public.audit_log add constraint audit_log_action_check check (action in ('insert', 'update', 'delete',
  'signed_in', 'sign_in_failed', 'code_failed', 'password_changed', 'email_changed', 'mfa_on', 'mfa_off', 'mfa_reset', 'recovery_used', 'sessions_ended', 'exported'));

-- One line in the log of every workspace the person belongs to: an account event concerns them all.
create function public.log_account(p_user uuid, p_action text, p_actor uuid, p_after jsonb default null, p_ip inet default null, p_device text default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.audit_log (org_id, actor_id, action, entity, entity_id, after, ip, device)
  select org_id, p_actor, p_action, 'security', p_user, p_after, coalesce(p_ip, public.request_ip()), coalesce(p_device, public.request_device())
  from public.memberships where user_id = p_user;
$$;
-- Sent through the person's oldest workspace. Someone in no workspace yet has nothing to protect and gets none.
create function public.security_mail(p_user uuid, p_to text, p_kind text, p_data jsonb, p_dedupe text)
returns void language sql security definer set search_path = '' as $$
  select public.mail_enqueue(m.org_id, p_to, 'security_alert', null, jsonb_build_object('kind', p_kind, 'at', now()) || coalesce(p_data, '{}'), p_dedupe)
  from public.memberships m join public.organizations o on o.id = m.org_id where m.user_id = p_user order by o.created_at, o.id limit 1;
$$;
revoke execute on function public.log_account(uuid, text, uuid, jsonb, inet, text), public.security_mail(uuid, text, text, jsonb, text) from public, anon, authenticated;

alter table public.mail_outbox drop constraint mail_outbox_template_check;
alter table public.mail_outbox add constraint mail_outbox_template_check check (template in ('invitation', 'ticket_received', 'ticket_reply', 'ticket_resolved',
  'ticket_assigned', 'mention', 'approval_requested', 'sla_at_risk', 'digest', 'notification', 'trial_ending', 'security_alert'));
-- security_alert: kind (new_device | password_changed | email_changed | mfa_off | mfa_required), at, device?, ip?, from?, path

-- ═════════════════════════════════════════════ the session gate
-- 'ended'  signed out elsewhere (the access token itself lives up to an hour more)
-- 'code'   this person has an authenticator and this session has not used it
-- 'single' password or Google/Microsoft only, no authenticator
-- 'strong' two steps done
-- 'open'   no sign-in session: service role, jobs, or an API key acting as its creator. A person's token always carries session_id.
create function public.session_state()
returns text language plpgsql stable security definer set search_path = '' as $$
declare c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
begin
  if c->>'session_id' is null then return 'open'; end if;
  if not exists (select 1 from auth.sessions where id = (c->>'session_id')::uuid) then return 'ended'; end if;
  if c->>'aal' = 'aal2' then return 'strong'; end if;
  if exists (select 1 from auth.mfa_factors where user_id = (c->>'sub')::uuid and status = 'verified') then return 'code'; end if;
  return 'single';
end $$;
create function public.session_allows(p_org uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare s text := public.session_state();
begin
  return s in ('open', 'strong')
    or (s = 'single' and not exists (select 1 from public.security_settings where org_id = p_org and mfa_required_from <= now()));
end $$;
-- My workspaces this session may not touch. Empty for nearly everyone, and evaluated once per statement.
create function public.session_blocked_orgs()
returns setof uuid language sql stable security definer set search_path = '' rows 1 as $$
  select org_id from public.memberships where user_id = (select auth.uid()) and not public.session_allows(org_id);
$$;
revoke execute on function public.session_state(), public.session_allows(uuid), public.session_blocked_orgs() from public, anon, authenticated;
grant execute on function public.session_state(), public.session_blocked_orgs() to authenticated;

-- The helpers every policy and RPC uses: a session that may not enter a workspace is not a member of it.
create or replace function public.my_role(p_org uuid)
returns public.app_role language sql stable security definer set search_path = '' as $$
  select role from public.memberships where org_id = p_org and user_id = auth.uid() and public.session_allows(p_org);
$$;
create or replace function public.is_member(p_org uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships where org_id = p_org and user_id = auth.uid() and public.session_allows(p_org));
$$;
create or replace function public.shares_org(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships a join public.memberships b on a.org_id = b.org_id
    where a.user_id = auth.uid() and b.user_id = p_user and public.session_allows(a.org_id));
$$;
create or replace function public.member_orgs()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select org_id from public.memberships where user_id = (select auth.uid()) and public.session_allows(org_id);
$$;
create or replace function public.staff_orgs()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select org_id from public.memberships where user_id = (select auth.uid()) and role <> 'requester' and public.session_allows(org_id);
$$;

-- Some policies test "my own row" instead of a helper, and some RPCs update as their owner. These two close both ways in,
-- on every table with an org_id. Run again after a migration that adds tables (20261224000990 does).
create function public.session_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- depth: what a trigger writes follows from a change that already passed
  if pg_trigger_depth() = 1 and not public.session_allows(case when tg_op = 'DELETE' then old.org_id else new.org_id end) then
    raise exception 'finish two-step verification to continue in this workspace';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke execute on function public.session_guard() from public, anon, authenticated;

create function public.security_guard_tables()
returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in
    select c.oid, c.relname::text as name from pg_catalog.pg_class c
    join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relrowsecurity
  loop
    if not exists (select 1 from pg_catalog.pg_policy where polrelid = r.oid and polname = 'session_gate') then
      execute format('create policy session_gate on public.%I as restrictive for all to authenticated using (org_id not in (select public.session_blocked_orgs()))', r.name);
    end if;
    -- joining must stay possible before the second step is set up; logs and mail are written on behalf of others
    if r.name not in ('invitations', 'audit_log', 'mail_outbox', 'notifications')
       and not exists (select 1 from pg_catalog.pg_trigger where tgrelid = r.oid and tgname = 'ab_session') then
      execute format('create trigger ab_session before %s on public.%I for each row execute function public.session_guard()',
        case when r.name = 'memberships' then 'update or delete' else 'insert or update or delete' end, r.name);
    end if;
  end loop;
end $$;
revoke execute on function public.security_guard_tables() from public, anon, authenticated;
select public.security_guard_tables();
create policy session_gate on public.profiles as restrictive for all to authenticated
  using (id = (select auth.uid()) or (select public.session_state()) not in ('code', 'ended'));

-- ═════════════════════════════════════════════ what the sign-in server writes (auth schema)
-- A sign-in or a code entered in the last 10 minutes, in this session or (p_session null) in any of this person's.
create function public.security_fresh(p_user uuid, p_session uuid, p_code boolean)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  return exists (select 1 from auth.sessions s join auth.mfa_amr_claims c on c.session_id = s.id
    where s.user_id = p_user and (p_session is null or s.id = p_session) and c.updated_at > now() - interval '10 minutes'
      and (not p_code or c.authentication_method = 'totp'));
end $$;

create function public.security_on_session()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_device text := coalesce(public.device_name(new.user_agent), '?'); v_net text; v_new boolean; v_first boolean;
begin
  v_net := coalesce(network(set_masklen(new.ip, case family(new.ip) when 4 then 16 else 32 end))::text, '?');
  perform public.log_account(new.user_id, 'signed_in', (select id from public.profiles where id = new.user_id), null, new.ip, v_device);
  delete from public.security_devices where user_id = new.user_id and last_seen < now() - interval '180 days';
  v_first := not exists (select 1 from public.security_devices where user_id = new.user_id);
  v_new := not exists (select 1 from public.security_devices where user_id = new.user_id and device = v_device and network = v_net);
  insert into public.security_devices (user_id, device, network) values (new.user_id, v_device, v_net)
  on conflict (user_id, device, network) do update set last_seen = now();
  if v_new and not v_first then
    perform public.security_mail(new.user_id, (select email from auth.users where id = new.user_id), 'new_device',
      jsonb_build_object('device', v_device, 'ip', host(new.ip), 'path', '/app/settings/security'), 'session:' || new.id);
  end if;
  return null;
exception when others then
  raise warning 'sign-in not recorded: %', sqlerrm; -- never lock people out because of a log line
  return null;
end $$;

create function public.security_on_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.email like 'deleted-%@deleted.invalid' then -- the account was erased (routes/account.ts): nothing personal stays here
    if new.email is distinct from old.email then
      perform set_config('pf.system', 'on', true);
      delete from auth.mfa_factors where user_id = new.id;
      delete from auth.sessions where user_id = new.id;
      delete from public.security_devices where user_id = new.id;
      update public.audit_log set ip = null, device = null where actor_id = new.id;
    end if;
    return null;
  end if;
  if new.encrypted_password is distinct from old.encrypted_password then
    perform public.log_account(new.id, 'password_changed', new.id);
    perform public.security_mail(new.id, new.email, 'password_changed', '{"path": "/forgot-password"}', null);
  end if;
  if new.email is distinct from old.email then
    perform public.log_account(new.id, 'email_changed', new.id);
    perform public.security_mail(new.id, old.email, 'email_changed', null, null); -- to the address that lost the account
  end if;
  return null;
exception when others then
  raise warning 'account change not recorded: %', sqlerrm;
  return null;
end $$;

-- Changing the address needs a sign-in or a code from the last 10 minutes; Auth itself then asks both mailboxes to confirm.
create function public.security_email_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.email_change, '') <> '' and new.email_change is distinct from old.email_change and not public.security_fresh(new.id, null, false) then
    raise exception 'sign in again to change your email address';
  end if;
  return new;
end $$;

create function public.security_on_factor()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    -- skipped: unfinished set-ups, our own resets (which log for themselves), and accounts being deleted
    if old.status <> 'verified' or coalesce(current_setting('pf.system', true), '') = 'on'
       or not exists (select 1 from auth.users where id = old.user_id) then return old; end if;
    if not public.security_fresh(old.user_id, null, true) then
      raise exception 'enter a code from your authenticator app to turn off two-step verification';
    end if;
    if exists (select 1 from auth.mfa_factors where user_id = old.user_id and status = 'verified' and id <> old.id) then return old; end if;
    delete from public.security_recovery where user_id = old.user_id;
    perform public.log_account(old.user_id, 'mfa_off', old.user_id);
    perform public.security_mail(old.user_id, (select email from auth.users where id = old.user_id), 'mfa_off', '{"path": "/app/settings/security"}', null);
    return old;
  end if;
  if new.status = 'verified' and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    perform public.log_account(new.user_id, 'mfa_on', new.user_id);
  end if;
  return null;
end $$;

-- Supabase allows triggers, but no functions, in the auth schema. Safe to run again.
create function public.security_attach()
returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if to_regclass('auth.sessions') is null then return; end if; -- the bare Postgres of the unit tests
  for r in select * from (values
    ('sessions', 'pf_session', 'after insert', 'security_on_session'),
    ('users', 'pf_user', 'after update of email, encrypted_password', 'security_on_user'),
    ('users', 'pf_email_guard', 'before update of email_change', 'security_email_guard'),
    ('mfa_factors', 'pf_factor', 'after insert or update of status', 'security_on_factor'),
    ('mfa_factors', 'pf_factor_off', 'before delete', 'security_on_factor')) t(tab, name, event, fn)
  loop
    if not exists (select 1 from pg_catalog.pg_trigger where tgname = r.name and tgrelid = format('auth.%I', r.tab)::regclass) then
      execute format('create trigger %I %s on auth.%I for each row execute function public.%I()', r.name, r.event, r.tab, r.fn);
    end if;
  end loop;
end $$;
revoke execute on function public.security_fresh(uuid, uuid, boolean), public.security_on_session(), public.security_on_user(),
  public.security_email_guard(), public.security_on_factor(), public.security_attach() from public, anon, authenticated;
select public.security_attach();

-- Supabase Auth hook "password verification attempt" and "MFA verification attempt" (hosted: Team plan). It only records;
-- unknown addresses never reach it, and the answer to the browser is the same as without it.
create function public.auth_attempt_hook(event jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare u uuid; v_action text := case when event ? 'factor_id' then 'code_failed' else 'sign_in_failed' end;
begin
  u := (event->>'user_id')::uuid; -- in the body, so the handler below catches a bad value: an error here would stop every sign-in
  if not coalesce((event->>'valid')::boolean, true)
     and (select count(distinct created_at) from public.audit_log where org_id in (select org_id from public.memberships where user_id = u)
          and entity = 'security' and entity_id = u::text and action = v_action and created_at > now() - interval '1 hour') < 20 then -- guessing must not fill the log
    perform public.log_account(u, v_action, null);
  end if;
  return '{"decision": "continue"}';
exception when others then return '{"decision": "continue"}';
end $$;
revoke execute on function public.auth_attempt_hook(jsonb) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    grant usage on schema public to supabase_auth_admin;
    grant execute on function public.auth_attempt_hook(jsonb) to supabase_auth_admin;
  end if;
end $$;

-- ═════════════════════════════════════════════ me
create function public.security_me()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare u uuid := auth.uid(); s text := public.session_state(); v_mfa boolean;
begin
  if u is null then raise exception 'not allowed'; end if;
  v_mfa := exists (select 1 from auth.mfa_factors where user_id = u and status = 'verified');
  return jsonb_build_object('state', s, 'mfa', v_mfa,
    'codes', (select cardinality(hashes) from public.security_recovery where user_id = u),
    -- workspaces that ask for the second step from people who have not set it up: closed already, or closing on a date
    'required', case when v_mfa or s <> 'single' then '[]' else coalesce((
      select jsonb_agg(jsonb_build_object('org_id', o.id, 'name', o.name, 'from', x.mfa_required_from, 'closed', x.mfa_required_from <= now()) order by x.mfa_required_from)
      from public.memberships m join public.security_settings x on x.org_id = m.org_id and x.mfa_required_from is not null
      join public.organizations o on o.id = m.org_id where m.user_id = u), '[]') end);
end $$;

-- Ten new codes; the previous ones stop working. The only time they exist in clear is in this answer.
create function public.mfa_codes_new()
returns text[] language plpgsql security definer set search_path = '' as $$
declare v_codes text[]; c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  abc constant text := '0123456789abcdefghjkmnpqrstvwxyz'; -- Crockford base 32: no i, l, o, u
begin
  if public.session_state() <> 'strong' or not public.security_fresh(auth.uid(), (c->>'session_id')::uuid, true) then
    raise exception 'enter a code from your authenticator app first';
  end if;
  select array_agg(code) into v_codes from (
    select string_agg(substr(abc, get_byte(b, i) % 32 + 1, 1) || case when i in (3, 7, 11) then '-' else '' end, '' order by i) as code
    from (select n, extensions.gen_random_bytes(16) as b from generate_series(1, 10) n) r, generate_series(0, 15) i group by n) x;
  insert into public.security_recovery (user_id, hashes)
  select auth.uid(), array_agg(encode(extensions.digest(replace(k, '-', ''), 'sha256'), 'hex')) from unnest(v_codes) k
  on conflict (user_id) do update set hashes = excluded.hashes, tries = 0;
  return v_codes;
end $$;

-- Lost phone: signed in with the password, one unused code removes the authenticator. False = wrong code (counted, so no exception).
create function public.mfa_recover(p_code text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); r public.security_recovery; c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
begin
  if public.session_state() <> 'code' then raise exception 'not allowed'; end if;
  insert into public.security_recovery (user_id) values (u) on conflict do nothing;
  select * into r from public.security_recovery where user_id = u for update;
  if r.tries_from < now() - interval '15 minutes' then r.tries := 0; r.tries_from := now(); end if;
  if r.tries >= 5 then raise exception 'too many wrong codes: wait 15 minutes, then try again'; end if;
  if not encode(extensions.digest(translate(lower(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')), 'oil', '011'), 'sha256'), 'hex') = any (r.hashes) then
    update public.security_recovery set tries = r.tries + 1, tries_from = r.tries_from where user_id = u;
    return false;
  end if;
  perform public.security_drop_factors(u, (c->>'session_id')::uuid);
  perform public.log_account(u, 'recovery_used', u);
  perform public.security_mail(u, (select email from auth.users where id = u), 'mfa_off', '{"path": "/app/settings/security"}', null);
  return true;
end $$;

-- Removes the authenticator and signs the person out everywhere (but p_keep). Also the support tool for someone who lost both
-- phone and codes, run by the platform owner in the SQL editor once they are sure who is asking.
create function public.security_drop_factors(p_user uuid, p_keep uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_sys text := coalesce(current_setting('pf.system', true), '');
begin
  perform set_config('pf.system', 'on', true);
  delete from auth.mfa_factors where user_id = p_user;
  perform set_config('pf.system', v_sys, true);
  delete from auth.sessions where user_id = p_user and id is distinct from p_keep;
  delete from public.security_recovery where user_id = p_user;
end $$;

create function public.my_sessions()
returns table (id uuid, device text, ip text, created_at timestamptz, last_used_at timestamptz, two_step boolean, current boolean)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare v_now uuid := (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'session_id')::uuid;
begin
  if public.session_state() in ('code', 'ended') then raise exception 'finish two-step verification first'; end if;
  return query select s.id, public.device_name(s.user_agent), host(s.ip), s.created_at,
      greatest(s.created_at, s.refreshed_at at time zone 'utc'), s.aal::text = 'aal2', s.id is not distinct from v_now
    from auth.sessions s where s.user_id = auth.uid() and (s.not_after is null or s.not_after > now())
    order by 7 desc, 5 desc limit 100;
end $$;

-- Signs out one of my sessions, or all the others. Works at once: the session gate refuses the token that is still out there.
create function public.end_sessions(p_id uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_now uuid := (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'session_id')::uuid; n integer;
begin
  if auth.uid() is null or public.session_state() in ('code', 'ended') then raise exception 'finish two-step verification first'; end if;
  delete from auth.sessions where user_id = auth.uid() and case when p_id is null then id is distinct from v_now else id = p_id end;
  get diagnostics n = row_count;
  if n > 0 then perform public.log_account(auth.uid(), 'sessions_ended', auth.uid(), jsonb_build_object('count', n)); end if;
  return n;
end $$;

-- ═════════════════════════════════════════════ workspace admins
create function public.security_members(p_org uuid)
returns table (user_id uuid, mfa boolean) language plpgsql stable security definer set search_path = '' as $$
begin
  if public.my_role(p_org) is distinct from 'admin' then raise exception 'only an admin can do this'; end if;
  return query select m.user_id, exists (select 1 from auth.mfa_factors f where f.user_id = m.user_id and f.status = 'verified')
    from public.memberships m where m.org_id = p_org;
end $$;

-- An authenticator protects the account, not one workspace. An admin may remove it only when every workspace it protects is theirs:
-- the person belongs to this one and no other. Anyone else uses a recovery code or asks platform support.
create function public.mfa_reset_member(p_org uuid, p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
begin
  if public.my_role(p_org) is distinct from 'admin' then raise exception 'only an admin can do this'; end if;
  if p_user = auth.uid() then raise exception 'turn off your own two-step verification from your security page'; end if;
  if public.session_state() <> 'strong' or not public.security_fresh(auth.uid(), (c->>'session_id')::uuid, true) then
    raise exception 'enter a code from your authenticator app first';
  end if;
  perform 1 from public.memberships where user_id = p_user for update;
  if not exists (select 1 from public.memberships where org_id = p_org and user_id = p_user) then raise exception 'not a member'; end if;
  if exists (select 1 from public.memberships where org_id <> p_org and user_id = p_user) then
    raise exception 'this person also belongs to another workspace, so only they can reset it: with a recovery code, or by asking support';
  end if;
  perform public.security_drop_factors(p_user);
  perform public.log_account(p_user, 'mfa_reset', auth.uid());
  perform public.security_mail(p_user, (select email from auth.users where id = p_user), 'mfa_off', '{"path": "/app/settings/security"}', null);
end $$;

-- p_days: grace period before people without it are kept out; null turns the rule off.
create function public.security_require_mfa(p_org uuid, p_days integer)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare v_from timestamptz := now() + make_interval(days => p_days);
begin
  if public.my_role(p_org) is distinct from 'admin' then raise exception 'only an admin can do this'; end if;
  if p_days not between 0 and 90 then raise exception 'choose a delay of 90 days at most'; end if;
  if p_days is not null and public.session_state() <> 'strong' then raise exception 'set up two-step verification for yourself first'; end if;
  insert into public.security_settings (org_id, mfa_required_from) values (p_org, v_from)
  on conflict (org_id) do update set mfa_required_from = excluded.mfa_required_from;
  if p_days is not null then
    perform public.mail_enqueue(p_org, u.email, 'security_alert', null,
      jsonb_build_object('kind', 'mfa_required', 'at', v_from, 'path', '/app/settings/security'), 'mfa:' || v_from::date || ':' || u.id)
    from public.memberships m join auth.users u on u.id = m.user_id
    where m.org_id = p_org and not exists (select 1 from auth.mfa_factors f where f.user_id = u.id and f.status = 'verified');
  end if;
  return v_from;
end $$;

create function public.security_set_retention(p_org uuid, p_days integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.my_role(p_org) is distinct from 'admin' then raise exception 'only an admin can do this'; end if;
  if p_days not between 90 and 3650 then raise exception 'keep the audit log for 90 days at least'; end if;
  insert into public.security_settings (org_id, audit_retention_days) values (p_org, p_days)
  on conflict (org_id) do update set audit_retention_days = excluded.audit_retention_days;
end $$;

-- Removals of members stay: domain_join() needs them to keep a removed person out.
create function public.audit_purge()
returns bigint language plpgsql security definer set search_path = '' as $$
declare n bigint;
begin
  delete from public.audit_log a using public.security_settings s
  where s.org_id = a.org_id and a.created_at < now() - make_interval(days => s.audit_retention_days)
    and not (a.entity = 'memberships' and a.action = 'delete');
  get diagnostics n = row_count;
  return n;
end $$;
select cron.schedule('pf-audit-retention', '40 3 * * *', 'select public.audit_purge()');

-- Called by a screen right before it saves a file of workspace data.
create function public.log_export(p_org uuid, p_what text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_member(p_org) then raise exception 'not a member'; end if;
  insert into public.audit_log (org_id, actor_id, action, entity, entity_id, after)
  values (p_org, auth.uid(), 'exported', 'security', auth.uid(), jsonb_build_object('what', left(p_what, 80)));
end $$;

-- ═════════════════════════════════════════════ joining through a proven domain
-- The caller's address, only when a mailbox check or Google/Microsoft proved it. With "Confirm email" off, Supabase marks every
-- address confirmed without asking: those have no confirmation_sent_at and do not count.
create function public.proven_email_of(p_user uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
begin
  return (select lower(u.email) from auth.users u where u.id = p_user and u.email_confirmed_at is not null
    and (u.confirmation_sent_at is not null or exists (select 1 from auth.identities i where i.user_id = u.id and i.provider in ('google', 'azure')
      and lower(i.identity_data->>'email') = lower(u.email) and i.identity_data->>'email_verified' = 'true')));
end $$;
revoke execute on function public.proven_email_of(uuid) from public, anon, authenticated;
create function public.proven_email()
returns text language sql stable security definer set search_path = '' as $$ select public.proven_email_of(auth.uid()); $$;
create function public.domain_workspaces()
returns table (org_id uuid, name text) language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  if public.session_state() in ('code', 'ended') then return; end if;
  return query select o.id, o.name from public.workspace_domains d join public.organizations o on o.id = d.org_id
    where d.domain = split_part(public.proven_email(), '@', 2) and d.auto_join and d.verified_at is not null and o.delete_after is null
      and not exists (select 1 from public.memberships m where m.org_id = o.id and m.user_id = auth.uid())
      -- someone who left or was removed comes back by invitation only
      and not exists (select 1 from public.audit_log a where a.org_id = o.id and a.entity = 'memberships' and a.action = 'delete' and a.entity_id = auth.uid()::text)
    order by o.name;
end $$;
create function public.domain_join(p_org uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_prev text := coalesce(current_setting('pf.system', true), '');
begin
  if not exists (select 1 from public.domain_workspaces() w where w.org_id = p_org) then
    raise exception 'you can''t join this workspace by yourself: ask an admin for an invitation';
  end if;
  perform set_config('pf.system', 'on', true);
  insert into public.memberships (org_id, user_id, role, capacity_points)
  select id, auth.uid(), 'requester', default_capacity from public.organizations where id = p_org;
  perform set_config('pf.system', v_prev, true);
  perform public.notify_leads(p_org, auth.uid(), 'member_joined',
    (select full_name from public.profiles where id = auth.uid()) || ' joined as requester', public.proven_email(), 'member', auth.uid());
  return p_org;
end $$;

revoke execute on function public.security_me(), public.mfa_codes_new(), public.mfa_recover(text), public.security_drop_factors(uuid, uuid), public.my_sessions(),
  public.end_sessions(uuid), public.security_members(uuid), public.mfa_reset_member(uuid, uuid), public.security_require_mfa(uuid, integer),
  public.security_set_retention(uuid, integer), public.audit_purge(), public.log_export(uuid, text), public.proven_email(), public.domain_workspaces(),
  public.domain_join(uuid) from public, anon, authenticated;
grant execute on function public.security_me(), public.mfa_codes_new(), public.mfa_recover(text), public.my_sessions(), public.end_sessions(uuid),
  public.security_members(uuid), public.mfa_reset_member(uuid, uuid), public.security_require_mfa(uuid, integer), public.security_set_retention(uuid, integer),
  public.log_export(uuid, text), public.domain_workspaces(), public.domain_join(uuid) to authenticated;
