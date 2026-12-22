-- Workspace administration: organization settings, members and invitations, teams, catalog / skills / SLA
-- editing by leads (managers and admins), per-type notification preferences and an audit log.
-- @exposes: accept_invitation, invitation_preview

-- "User context" below means a signed-in person acting through the API (not our own triggers, the service
-- role, or a superuser session such as seeds and tests).
create or replace function public.acting_user()
returns uuid language sql stable set search_path = '' as $$
  select case when public.is_system() then null else auth.uid() end;
$$;
revoke execute on function public.acting_user() from public, anon;
grant execute on function public.acting_user() to authenticated, service_role;

-- ═════════════════════════════════════════════ organization settings
-- shortcut: working hours are stored for the future SLA business-hours calendars; SLAs still count wall-clock time.
alter table public.organizations
  add column timezone text not null default 'UTC',
  add column work_start time not null default '09:00',
  add column work_end time not null default '18:00',
  add column work_days smallint[] not null default '{1,2,3,4,5}',
  add column default_capacity integer not null default 20 check (default_capacity between 1 and 200),
  add constraint organizations_hours check (work_end > work_start),
  add constraint organizations_days check (work_days <@ '{1,2,3,4,5,6,7}' and cardinality(work_days) between 1 and 7),
  add constraint organizations_name check (char_length(btrim(name)) between 2 and 80);

create or replace function public.organizations_validate()
returns trigger language plpgsql set search_path = '' as $$
begin
  perform now() at time zone new.timezone; -- raises on an unknown zone
  new.name := btrim(new.name);
  return new;
exception when others then
  raise exception 'unknown time zone %', new.timezone;
end $$;
revoke execute on function public.organizations_validate() from public, anon, authenticated;
create trigger organizations_validate before insert or update of timezone, name on public.organizations
  for each row execute function public.organizations_validate();

revoke update on public.organizations from anon, authenticated;
grant update (name, timezone, work_start, work_end, work_days, default_capacity) on public.organizations to authenticated;
create policy org_update on public.organizations for update to authenticated
  using (public.is_lead(id)) with check (public.is_lead(id));

-- ═════════════════════════════════════════════ profiles: what a person may edit about themselves
alter table public.profiles
  add constraint profiles_avatar_color check (avatar_color ~ '^#[0-9a-fA-F]{6}$'),
  add constraint profiles_name check (char_length(btrim(full_name)) between 1 and 80),
  add constraint profiles_title check (title is null or char_length(title) <= 80);
revoke update on public.profiles from anon, authenticated;
grant update (full_name, title, avatar_color) on public.profiles to authenticated;

-- ═════════════════════════════════════════════ notification preferences
create table public.notification_prefs (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  type text not null check (type ~ '^[a-z_]{2,40}$'),
  in_app boolean not null default true,
  primary key (user_id, org_id, type)
);
create index on public.notification_prefs (org_id);
alter table public.notification_prefs enable row level security;
create policy prefs_own_read on public.notification_prefs for select to authenticated using (user_id = (select auth.uid()));
create policy prefs_own_insert on public.notification_prefs for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_member(org_id));
create policy prefs_own_update on public.notification_prefs for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and public.is_member(org_id));
create policy prefs_own_delete on public.notification_prefs for delete to authenticated using (user_id = (select auth.uid()));

-- notify() now skips people who turned a type off (same signature, same privileges).
create or replace function public.notify(p_org uuid, p_user uuid, p_type text, p_title text, p_body text, p_entity text, p_entity_id uuid)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications (org_id, user_id, type, title, body, entity_type, entity_id)
  select p_org, p_user, p_type, p_title, p_body, p_entity, p_entity_id
  where p_user is not null
    and not exists (select 1 from public.notification_prefs np
                    where np.user_id = p_user and np.org_id = p_org and np.type = p_type and not np.in_app);
$$;
revoke execute on function public.notify(uuid, uuid, text, text, text, text, uuid) from public, anon, authenticated;

-- ═════════════════════════════════════════════ members
-- Leads manage members; only admins grant or take away the admin role; an org always keeps one admin;
-- nobody removes themselves (another lead does it, so an org can't be orphaned by accident).
revoke update on public.memberships from anon, authenticated;
grant update (role, capacity_points, availability, manager_id) on public.memberships to authenticated;
create policy membership_lead_update on public.memberships for update to authenticated
  using (public.is_lead(org_id)) with check (public.is_lead(org_id));
create policy membership_lead_delete on public.memberships for delete to authenticated using (public.is_lead(org_id));

create or replace function public.memberships_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.acting_user();
  v_old public.app_role := case when tg_op <> 'INSERT' then old.role end;
  v_new public.app_role := case when tg_op <> 'DELETE' then new.role end;
  v_org uuid := coalesce(new.org_id, old.org_id);
begin
  if tg_op = 'UPDATE' and (new.org_id, new.user_id) is distinct from (old.org_id, old.user_id) then
    raise exception 'a membership cannot move to another person or organization';
  end if;
  if v_uid is not null then
    if (v_old = 'admin' or v_new = 'admin') and v_old is distinct from v_new and public.my_role(v_org) is distinct from 'admin' then
      raise exception 'only an admin can grant or remove the admin role';
    end if;
    if tg_op = 'DELETE' and old.user_id = v_uid then
      raise exception 'you cannot remove yourself: ask another manager or admin';
    end if;
  end if;
  -- keep one admin; skip when the org or the person is being deleted altogether (cascades)
  if v_old = 'admin' and v_new is distinct from 'admin'
     and exists (select 1 from public.organizations where id = old.org_id)
     and exists (select 1 from public.profiles where id = old.user_id) then
    perform 1 from public.organizations where id = old.org_id for update; -- serialize concurrent demotions
    if not exists (select 1 from public.memberships where org_id = old.org_id and role = 'admin' and user_id <> old.user_id) then
      raise exception 'an organization needs at least one admin';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke execute on function public.memberships_guard() from public, anon, authenticated;
create trigger memberships_guard before insert or update or delete on public.memberships
  for each row execute function public.memberships_guard();

-- Capacity or a new agent frees room in the queue; a removed person loses their skills in that org.
create or replace function public.memberships_after()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    delete from public.user_skills where org_id = old.org_id and user_id = old.user_id;
    return null;
  end if;
  if new.role = 'agent' and (tg_op = 'INSERT' or new.capacity_points > old.capacity_points or old.role <> 'agent') then
    perform public.drain_queue(new.org_id);
  end if;
  return null;
end $$;
revoke execute on function public.memberships_after() from public, anon, authenticated;
create trigger memberships_after after insert or delete or update of role, capacity_points on public.memberships
  for each row execute function public.memberships_after();

-- ═════════════════════════════════════════════ invitations
create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  email text not null check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(email) <= 254),
  role public.app_role not null default 'requester',
  token text not null unique,
  invited_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references public.profiles (id) on delete set null,
  revoked_at timestamptz
);
create index on public.invitations (org_id, created_at desc);
create index on public.invitations (invited_by);
create index on public.invitations (accepted_by);
-- one open invitation per address and org
create unique index invitations_open on public.invitations (org_id, lower(email)) where accepted_at is null and revoked_at is null;

alter table public.invitations enable row level security;
create policy invitations_read on public.invitations for select to authenticated using (public.is_lead(org_id));
create policy invitations_insert on public.invitations for insert to authenticated with check (public.is_lead(org_id));
create policy invitations_update on public.invitations for update to authenticated
  using (public.is_lead(org_id)) with check (public.is_lead(org_id));
revoke insert, update, delete on public.invitations from anon, authenticated;
grant insert (org_id, email, role) on public.invitations to authenticated;
grant update (revoked_at) on public.invitations to authenticated;

create or replace function public.invitations_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := public.acting_user();
begin
  if tg_op = 'INSERT' then
    new.email := lower(btrim(new.email));
    new.token := encode(extensions.gen_random_bytes(24), 'hex');
    new.created_at := now();
    new.expires_at := coalesce(case when v_uid is null then new.expires_at end, now() + interval '7 days');
    new.accepted_at := null; new.accepted_by := null; new.revoked_at := null;
    if v_uid is not null then
      new.invited_by := v_uid;
      if new.role = 'admin' and public.my_role(new.org_id) is distinct from 'admin' then
        raise exception 'only an admin can invite another admin';
      end if;
      if exists (select 1 from public.memberships m join auth.users u on u.id = m.user_id
                 where m.org_id = new.org_id and lower(u.email) = new.email) then
        raise exception '% is already a member', new.email;
      end if;
    end if;
  elsif v_uid is not null then
    if old.accepted_at is not null then raise exception 'this invitation was already accepted'; end if;
    if old.revoked_at is not null then raise exception 'this invitation was already revoked'; end if;
    new.revoked_at := now();
  end if;
  return new;
end $$;
revoke execute on function public.invitations_guard() from public, anon, authenticated;
create trigger invitations_guard before insert or update on public.invitations
  for each row execute function public.invitations_guard();

-- What the invite page shows before the visitor signs in. The token is the secret; nothing else is revealed.
create or replace function public.invitation_preview(p_token text)
returns table (org_name text, email text, role public.app_role, state text, expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select o.name, i.email, i.role,
    case when i.accepted_at is not null then 'accepted' when i.revoked_at is not null then 'revoked'
         when i.expires_at < now() then 'expired' else 'valid' end,
    i.expires_at
  from public.invitations i join public.organizations o on o.id = i.org_id
  where i.token = p_token and char_length(p_token) = 48;
$$;
revoke execute on function public.invitation_preview(text) from public;
grant execute on function public.invitation_preview(text) to anon, authenticated, service_role;

-- The signed-in person joins the inviting org, once, if the invitation is theirs and still open.
create or replace function public.accept_invitation(p_token text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  i public.invitations;
  v_email text;
  v_prev text := coalesce(current_setting('pf.system', true), '');
begin
  if v_uid is null then raise exception 'sign in to accept this invitation'; end if;
  select * into i from public.invitations where token = p_token for update;
  if i.id is null then raise exception 'this invitation link is not valid'; end if;
  if i.revoked_at is not null then raise exception 'this invitation was revoked'; end if;
  if i.accepted_at is not null then raise exception 'this invitation was already used'; end if;
  if i.expires_at < now() then raise exception 'this invitation has expired: ask for a new one'; end if;
  select lower(email) into v_email from auth.users where id = v_uid;
  if v_email is distinct from i.email then
    raise exception 'this invitation was sent to %: sign in with that address', i.email;
  end if;
  if exists (select 1 from public.memberships where org_id = i.org_id and user_id = v_uid) then
    raise exception 'you are already a member of this organization';
  end if;

  perform set_config('pf.system', 'on', true);
  insert into public.memberships (org_id, user_id, role, capacity_points)
  select i.org_id, v_uid, i.role, o.default_capacity from public.organizations o where o.id = i.org_id;
  update public.invitations set accepted_at = now(), accepted_by = v_uid where id = i.id;
  perform set_config('pf.system', v_prev, true);

  perform public.notify(i.org_id, i.invited_by, 'member_joined',
    (select full_name from public.profiles where id = v_uid) || ' joined as ' || i.role::text, i.email, 'member', v_uid);
  return i.org_id;
end $$;
revoke execute on function public.accept_invitation(text) from public, anon;
grant execute on function public.accept_invitation(text) to authenticated, service_role;

-- ═════════════════════════════════════════════ teams
create table public.teams (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 60),
  color text not null default '#dde5f3' check (color ~ '^#[0-9a-fA-F]{6}$'),
  lead_id uuid,
  created_at timestamptz not null default now(),
  unique (org_id, name),
  unique (id, org_id),
  foreign key (org_id, lead_id) references public.memberships (org_id, user_id) on delete set null (lead_id)
);
create index on public.teams (org_id, lead_id);

create table public.team_members (
  org_id uuid not null,
  team_id uuid not null,
  user_id uuid not null,
  primary key (team_id, user_id),
  foreign key (team_id, org_id) references public.teams (id, org_id) on delete cascade,
  foreign key (org_id, user_id) references public.memberships (org_id, user_id) on delete cascade
);
create index on public.team_members (org_id, user_id);
create index on public.team_members (team_id, org_id);

alter table public.teams enable row level security;
alter table public.team_members enable row level security;
create policy teams_read on public.teams for select to authenticated using (public.is_member(org_id));
create policy teams_insert on public.teams for insert to authenticated with check (public.is_lead(org_id));
create policy teams_update on public.teams for update to authenticated using (public.is_lead(org_id)) with check (public.is_lead(org_id));
create policy teams_delete on public.teams for delete to authenticated using (public.is_lead(org_id));
create policy team_members_read on public.team_members for select to authenticated using (public.is_member(org_id));
create policy team_members_insert on public.team_members for insert to authenticated with check (public.is_lead(org_id));
create policy team_members_delete on public.team_members for delete to authenticated using (public.is_lead(org_id));
revoke update on public.teams from anon, authenticated;
grant update (name, color, lead_id) on public.teams to authenticated;
revoke update on public.team_members from anon, authenticated;

-- ═════════════════════════════════════════════ catalog, skills, SLA: leads edit them
alter table public.intervention_types add column is_active boolean not null default true;

create policy apps_lead_insert on public.applications for insert to authenticated with check (public.is_lead(org_id));
create policy apps_lead_update on public.applications for update to authenticated
  using (public.is_lead(org_id)) with check (public.is_lead(org_id));
create policy apps_lead_delete on public.applications for delete to authenticated using (public.is_lead(org_id));
create policy types_lead_insert on public.intervention_types for insert to authenticated with check (public.is_lead(org_id));
create policy types_lead_update on public.intervention_types for update to authenticated
  using (public.is_lead(org_id)) with check (public.is_lead(org_id));
create policy types_lead_delete on public.intervention_types for delete to authenticated using (public.is_lead(org_id));
create policy sla_lead_insert on public.sla_policies for insert to authenticated with check (public.is_lead(org_id));
create policy sla_lead_update on public.sla_policies for update to authenticated
  using (public.is_lead(org_id)) with check (public.is_lead(org_id));

alter table public.applications
  add constraint applications_name check (char_length(btrim(name)) between 2 and 60),
  add constraint applications_color check (color ~ '^#[0-9a-fA-F]{6}$');
alter table public.intervention_types add constraint intervention_types_name check (char_length(btrim(name)) between 2 and 80);
alter table public.sla_policies add constraint sla_policies_order
  check (first_response_minutes between 5 and 43200 and resolution_minutes between first_response_minutes and 129600);

-- References stay inside one org; history is never silently detached (deactivate instead).
create or replace function public.catalog_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if tg_op = 'DELETE' then
    if tg_table_name = 'applications' then
      select count(*) into n from public.tickets where application_id = old.id;
      if n = 0 then select count(*) into n from public.intervention_types where application_id = old.id; end if;
    else
      select count(*) into n from public.tickets where intervention_type_id = old.id;
    end if;
    if n > 0 and exists (select 1 from public.organizations where id = old.org_id) then
      raise exception '“%” is in use: deactivate it instead', old.name;
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and new.org_id <> old.org_id then raise exception 'catalog entries cannot move to another organization'; end if;
  if tg_table_name = 'intervention_types' then -- separate IF: applications rows have no application_id field
    if new.application_id is not null
       and not exists (select 1 from public.applications where id = new.application_id and org_id = new.org_id) then
      raise exception 'unknown application';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.catalog_guard() from public, anon, authenticated;
create trigger applications_guard before insert or update or delete on public.applications
  for each row execute function public.catalog_guard();
create trigger intervention_types_guard before insert or update or delete on public.intervention_types
  for each row execute function public.catalog_guard();

create or replace function public.skills_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.intervention_types where id = new.intervention_type_id and org_id = new.org_id) then
    raise exception 'unknown intervention type';
  end if;
  if not exists (select 1 from public.memberships where org_id = new.org_id and user_id = new.user_id and role <> 'requester') then
    raise exception 'skills belong to support staff of this organization';
  end if;
  return new;
end $$;
revoke execute on function public.skills_guard() from public, anon, authenticated;
create trigger user_skills_guard before insert or update on public.user_skills
  for each row execute function public.skills_guard();

-- A new skill can make a queued ticket routable.
create or replace function public.skills_after()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.drain_queue(new.org_id);
  return null;
end $$;
revoke execute on function public.skills_after() from public, anon, authenticated;
create trigger user_skills_after after insert or update of level on public.user_skills
  for each row execute function public.skills_after();

-- ═════════════════════════════════════════════ audit log
create table public.audit_log (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete set null,
  action text not null check (action in ('insert', 'update', 'delete')),
  entity text not null,
  entity_id text,
  before jsonb,
  after jsonb,
  created_at timestamptz not null default now()
);
create index on public.audit_log (org_id, created_at desc);
create index on public.audit_log (org_id, entity, created_at desc);
create index on public.audit_log (actor_id);
alter table public.audit_log enable row level security;
create policy audit_read on public.audit_log for select to authenticated using (public.my_role(org_id) = 'admin');
revoke insert, update, delete on public.audit_log from anon, authenticated;

-- Trigger arguments: the key column(s) joined with ':' as entity_id, then '-' and columns left out of the record
-- (secrets and bookkeeping that changes on its own, e.g. last_assigned_at on every routing decision).
create or replace function public.audit_row()
returns trigger language plpgsql security definer set search_path = '' as $$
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
  values (v_org, (select id from public.profiles where id = auth.uid()), lower(tg_op), tg_table_name, v_id, v_old, v_new);
  return null;
end $$;
revoke execute on function public.audit_row() from public, anon, authenticated;

create trigger audit after update on public.organizations for each row execute function public.audit_row('id', 'ticket_seq');
create trigger audit after insert or update or delete on public.memberships for each row execute function public.audit_row('user_id', 'last_assigned_at', 'availability');
create trigger audit after insert or update or delete on public.invitations for each row execute function public.audit_row('id', 'token');
create trigger audit after insert or update or delete on public.user_skills for each row execute function public.audit_row('user_id,intervention_type_id');
create trigger audit after insert or update or delete on public.applications for each row execute function public.audit_row('id');
create trigger audit after insert or update or delete on public.intervention_types for each row execute function public.audit_row('id');
create trigger audit after insert or update or delete on public.sla_policies for each row execute function public.audit_row('priority');
create trigger audit after insert or update or delete on public.teams for each row execute function public.audit_row('id');
create trigger audit after insert or delete on public.team_members for each row execute function public.audit_row('team_id,user_id');

-- ═════════════════════════════════════════════ realtime: the settings screens refresh live
alter publication supabase_realtime add table public.memberships, public.invitations, public.teams, public.team_members;
