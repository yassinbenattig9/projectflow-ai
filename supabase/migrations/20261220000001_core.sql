-- ProjectFlow AI — core schema (MVP slice of spec v2: service desk, kanban, projects, notifications)
-- Business rules (state machine, assignment, SLA) live in Postgres so every client gets them for free.

create type public.app_role as enum ('requester', 'agent', 'manager', 'admin');
create type public.availability as enum ('available', 'busy', 'away', 'on_leave', 'offline');
create type public.priority as enum ('low', 'normal', 'high', 'critical');
create type public.ticket_status as enum ('new', 'queued', 'assigned', 'in_progress', 'pending_user', 'resolved', 'closed', 'cancelled');
create type public.task_status as enum ('todo', 'in_progress', 'blocked', 'done');
create type public.project_status as enum ('draft', 'in_review', 'changes_requested', 'approved', 'rejected', 'in_progress', 'done');

-- ───────────────────────────────────────────── organisation & identity
create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  ticket_seq integer not null default 0,
  created_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null,
  title text,
  avatar_color text not null default '#ff6a1a',
  created_at timestamptz not null default now()
);

create table public.memberships (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role public.app_role not null default 'requester',
  availability public.availability not null default 'available',
  capacity_points integer not null default 20 check (capacity_points between 1 and 200),
  manager_id uuid references public.profiles (id),
  last_assigned_at timestamptz,
  primary key (org_id, user_id)
);
create index on public.memberships (user_id);

-- ───────────────────────────────────────────── service desk catalogue
create table public.applications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null,
  color text not null default '#9a9a9a',
  is_active boolean not null default true,
  unique (org_id, name)
);

create table public.intervention_types (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  application_id uuid references public.applications (id) on delete set null,
  name text not null,
  default_minutes integer not null default 60 check (default_minutes between 5 and 2400),
  required_level smallint not null default 1 check (required_level between 1 and 5)
);
create index on public.intervention_types (org_id, application_id);

create table public.user_skills (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  intervention_type_id uuid not null references public.intervention_types (id) on delete cascade,
  level smallint not null check (level between 1 and 5),
  primary key (user_id, intervention_type_id)
);
create index on public.user_skills (intervention_type_id);

-- shortcut: SLA counted in wall-clock minutes; upgrade to business-hours calendars (spec §9.4) when needed.
create table public.sla_policies (
  org_id uuid not null references public.organizations (id) on delete cascade,
  priority public.priority not null,
  first_response_minutes integer not null,
  resolution_minutes integer not null,
  primary key (org_id, priority)
);

-- ───────────────────────────────────────────── tickets
create table public.tickets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  number integer not null,
  title text not null check (char_length(title) between 3 and 200),
  description text not null default '' check (char_length(description) <= 20000),
  status public.ticket_status not null default 'new',
  priority public.priority not null default 'normal',
  application_id uuid references public.applications (id) on delete set null,
  intervention_type_id uuid references public.intervention_types (id) on delete set null,
  requester_id uuid not null references public.profiles (id),
  assignee_id uuid references public.profiles (id),
  estimated_minutes integer,
  ai_confidence real check (ai_confidence between 0 and 1),
  ai_reasoning text,
  ai_summary text,
  first_response_due timestamptz,
  resolution_due timestamptz,
  first_response_at timestamptz,
  resolved_at timestamptz,
  closed_at timestamptz,
  escalated_at timestamptz,
  reopen_count integer not null default 0,
  rating smallint check (rating between 1 and 5),
  rating_comment text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, number)
);
create index on public.tickets (org_id, status, priority);
create index on public.tickets (assignee_id, status);
create index on public.tickets (requester_id);
create index on public.tickets (org_id, created_at desc);

create table public.ticket_events (
  id bigint generated always as identity primary key,
  ticket_id uuid not null references public.tickets (id) on delete cascade,
  actor_id uuid references public.profiles (id),
  type text not null,
  from_value text,
  to_value text,
  created_at timestamptz not null default now()
);
create index on public.ticket_events (ticket_id, created_at);

create table public.ticket_comments (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.tickets (id) on delete cascade,
  author_id uuid not null references public.profiles (id),
  body text not null check (char_length(body) between 1 and 20000),
  is_internal boolean not null default false,
  created_at timestamptz not null default now()
);
create index on public.ticket_comments (ticket_id, created_at);

-- ───────────────────────────────────────────── projects & tasks
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  title text not null check (char_length(title) between 3 and 200),
  description text not null default '',
  domain text,
  status public.project_status not null default 'draft',
  owner_id uuid not null references public.profiles (id),
  approver_id uuid references public.profiles (id),
  ai_analysis jsonb,
  estimated_days integer,
  decision_comment text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.projects (org_id, status);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid references public.projects (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  description text not null default '',
  status public.task_status not null default 'todo',
  priority public.priority not null default 'normal',
  estimate_hours real check (estimate_hours >= 0),
  due_date date,
  rank double precision not null default 0,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.tasks (org_id, status, rank);

create table public.task_assignees (
  task_id uuid not null references public.tasks (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  primary key (task_id, user_id)
);
create index on public.task_assignees (user_id);

-- ───────────────────────────────────────────── notifications
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  type text not null,
  title text not null,
  body text,
  entity_type text,
  entity_id uuid,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.notifications (user_id, created_at desc);

-- ═════════════════════════════════════════════ helpers
create or replace function public.my_role(p_org uuid)
returns public.app_role language sql stable security definer set search_path = '' as $$
  select role from public.memberships where org_id = p_org and user_id = auth.uid();
$$;

create or replace function public.is_member(p_org uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships where org_id = p_org and user_id = auth.uid());
$$;

create or replace function public.is_staff(p_org uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_role(p_org) in ('agent', 'manager', 'admin'), false);
$$;

create or replace function public.is_lead(p_org uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_role(p_org) in ('manager', 'admin'), false);
$$;

create or replace function public.shares_org(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.memberships a join public.memberships b on a.org_id = b.org_id
    where a.user_id = auth.uid() and b.user_id = p_user
  );
$$;

-- trusted server-side context: our own triggers (pf.system) or the API's service role
create or replace function public.is_system()
returns boolean language sql stable set search_path = '' as $$
  select coalesce(current_setting('pf.system', true), '') = 'on' or coalesce(auth.role(), '') = 'service_role';
$$;

create or replace function public.priority_weight(p public.priority)
returns integer language sql immutable as $$
  select case p when 'low' then 1 when 'normal' then 2 when 'high' then 3 else 5 end;
$$;

create or replace function public.notify(p_org uuid, p_user uuid, p_type text, p_title text, p_body text, p_entity text, p_entity_id uuid)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications (org_id, user_id, type, title, body, entity_type, entity_id)
  select p_org, p_user, p_type, p_title, p_body, p_entity, p_entity_id where p_user is not null;
$$;

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

create trigger tickets_touch before update on public.tickets for each row execute function public.touch_updated_at();
create trigger projects_touch before update on public.projects for each row execute function public.touch_updated_at();
create trigger tasks_touch before update on public.tasks for each row execute function public.touch_updated_at();

-- ═════════════════════════════════════════════ assignment (spec §9.3)
-- Eligible: agent with the skill at the required level, available, under capacity (critical may use +20 %).
-- Score = .40·level/5 + .35·(1 − load/capacity) + .15·speed on this type + .10·idle time.
create or replace function public.assign_ticket(p_ticket uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_prev text := coalesce(current_setting('pf.system', true), '');
  t public.tickets;
  v_required smallint := 1;
  v_agent uuid;
begin
  select * into t from public.tickets where id = p_ticket for update;
  if t.id is null or t.status not in ('new', 'queued') then return null; end if;
  select coalesce(required_level, 1) into v_required from public.intervention_types where id = t.intervention_type_id;

  with load as (
    select assignee_id as user_id, sum(public.priority_weight(priority)) as pts
    from public.tickets
    where org_id = t.org_id and status in ('assigned', 'in_progress', 'pending_user') and assignee_id is not null
    group by assignee_id
  ), speed as (
    select assignee_id as user_id, avg(extract(epoch from resolved_at - created_at)) as secs
    from public.tickets
    where org_id = t.org_id and intervention_type_id is not distinct from t.intervention_type_id and resolved_at is not null
    group by assignee_id
  ), overall as (
    select avg(secs) as secs from speed
  )
  select m.user_id into v_agent
  from public.memberships m
  left join public.user_skills s on s.user_id = m.user_id and s.intervention_type_id = t.intervention_type_id
  left join load l on l.user_id = m.user_id
  left join speed sp on sp.user_id = m.user_id
  cross join overall o
  where m.org_id = t.org_id
    and m.role = 'agent'
    and m.availability = 'available'
    and (t.intervention_type_id is null or s.level >= v_required)
    and coalesce(l.pts, 0) + public.priority_weight(t.priority)
        <= m.capacity_points * (case when t.priority = 'critical' then 1.2 else 1 end)
  order by
    0.40 * coalesce(s.level, 3) / 5.0
    + 0.35 * greatest(0, 1 - coalesce(l.pts, 0)::numeric / m.capacity_points)
    + 0.15 * least(1, greatest(0, coalesce(o.secs / nullif(sp.secs, 0) / 2, 0.5)))
    + 0.10 * (extract(epoch from now() - coalesce(m.last_assigned_at, now() - interval '1 day')) / 60.0)
             / (extract(epoch from now() - coalesce(m.last_assigned_at, now() - interval '1 day')) / 60.0 + 60)
    desc,
    m.last_assigned_at asc nulls first
  limit 1;

  perform set_config('pf.system', 'on', true);
  if v_agent is not null then
    update public.tickets set assignee_id = v_agent, status = 'assigned' where id = t.id;
    update public.memberships set last_assigned_at = now() where org_id = t.org_id and user_id = v_agent;
  elsif t.status = 'new' then
    update public.tickets set status = 'queued' where id = t.id;
  end if;
  perform set_config('pf.system', v_prev, true);
  return v_agent;
end $$;

-- Drain the queue (highest priority, then oldest) until nobody can take the next ticket.
create or replace function public.drain_queue(p_org uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  for r in
    select id from public.tickets where org_id = p_org and status = 'queued'
    order by public.priority_weight(priority) desc, created_at limit 25
  loop
    exit when public.assign_ticket(r.id) is null;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ═════════════════════════════════════════════ ticket lifecycle
create or replace function public.tickets_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare sla public.sla_policies;
begin
  if not public.is_system() then
    if new.requester_id is distinct from auth.uid() then raise exception 'requester must be the current user'; end if;
    new.status := 'new'; new.assignee_id := null; new.rating := null;
    new.resolved_at := null; new.closed_at := null; new.first_response_at := null;
  end if;
  update public.organizations set ticket_seq = ticket_seq + 1 where id = new.org_id returning ticket_seq into new.number;
  select * into sla from public.sla_policies where org_id = new.org_id and priority = new.priority;
  new.first_response_due := coalesce(new.first_response_due, new.created_at + make_interval(mins => sla.first_response_minutes));
  new.resolution_due := coalesce(new.resolution_due, new.created_at + make_interval(mins => sla.resolution_minutes));
  if new.estimated_minutes is null then
    select default_minutes into new.estimated_minutes from public.intervention_types where id = new.intervention_type_id;
    new.estimated_minutes := coalesce(new.estimated_minutes, 60);
  end if;
  return new;
end $$;

create or replace function public.tickets_after_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.ticket_events (ticket_id, actor_id, type, to_value) values (new.id, new.requester_id, 'created', new.status::text);
  perform public.notify(new.org_id, new.requester_id, 'ticket_created', 'Ticket TCK-' || new.number || ' received', new.title, 'ticket', new.id);
  if new.status = 'new' then perform public.assign_ticket(new.id); end if;
  return null;
end $$;

-- Allowed transitions by actor (spec §9.1). System moves come from assignment and the scheduler.
create or replace function public.ticket_transition_allowed(p_from public.ticket_status, p_to public.ticket_status, p_actor text)
returns boolean language sql immutable as $$
  select case p_actor
    when 'system' then (p_from, p_to) in (
      ('new','assigned'), ('new','queued'), ('queued','assigned'), ('pending_user','closed'), ('resolved','closed'))
    when 'staff' then (p_from, p_to) in (
      ('new','assigned'), ('queued','assigned'), ('assigned','in_progress'), ('in_progress','pending_user'),
      ('pending_user','in_progress'), ('in_progress','resolved'), ('assigned','queued'), ('in_progress','queued'))
    when 'requester' then (p_from, p_to) in (
      ('pending_user','in_progress'), ('resolved','closed'), ('resolved','in_progress'), ('closed','in_progress'),
      ('new','cancelled'), ('queued','cancelled'), ('assigned','cancelled'))
    else false end;
$$;

create or replace function public.tickets_before_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_actor text;
  v_staff boolean := public.is_staff(old.org_id);
  v_lead boolean := public.is_lead(old.org_id);
  v_requester boolean := old.requester_id = auth.uid();
begin
  if old.org_id <> new.org_id or old.requester_id <> new.requester_id or old.number <> new.number then
    raise exception 'immutable ticket fields';
  end if;

  if not public.is_system() then
    -- requesters may only move status and leave a rating
    if not v_staff and (new.title, new.description, new.priority, new.application_id, new.intervention_type_id,
        new.assignee_id, new.estimated_minutes, new.ai_summary) is distinct from
        (old.title, old.description, old.priority, old.application_id, old.intervention_type_id,
        old.assignee_id, old.estimated_minutes, old.ai_summary) then
      raise exception 'only staff can edit ticket details';
    end if;
    -- agents work their own tickets; managers can reassign anything
    if v_staff and not v_lead and new.assignee_id is distinct from old.assignee_id
       and not (old.assignee_id is null and new.assignee_id = auth.uid()) then
      raise exception 'only managers can reassign tickets';
    end if;
    if (new.rating is distinct from old.rating) and not (v_requester and new.status = 'closed') then
      raise exception 'only the requester can rate a closed ticket';
    end if;
  end if;

  if new.status is distinct from old.status then
    v_actor := case
      when public.is_system() then 'system'
      when v_requester and public.ticket_transition_allowed(old.status, new.status, 'requester') then 'requester'
      when v_staff and (v_lead or old.assignee_id = auth.uid() or new.assignee_id = auth.uid()) then 'staff'
      else 'none' end;
    if not (public.ticket_transition_allowed(old.status, new.status, v_actor)
            or (v_lead and public.ticket_transition_allowed(old.status, new.status, 'requester'))) then
      raise exception 'transition % → % not allowed', old.status, new.status using errcode = 'P0001';
    end if;
    if old.status = 'closed' and v_actor <> 'system' and old.closed_at < now() - interval '14 days' then
      raise exception 'closed more than 14 days ago: open a new ticket instead';
    end if;
    if new.status = 'resolved' then new.resolved_at := now(); end if;
    if new.status = 'closed' then new.closed_at := now(); end if;
    if old.status in ('resolved', 'closed') and new.status = 'in_progress' then
      new.reopen_count := old.reopen_count + 1; new.resolved_at := null; new.closed_at := null;
    end if;
    if new.status = 'queued' then new.assignee_id := null; end if;
  end if;

  if new.assignee_id is not null and new.assignee_id is distinct from old.assignee_id and new.status in ('new', 'queued') then
    new.status := 'assigned';
  end if;
  return new;
end $$;

create or replace function public.tickets_after_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_who uuid := auth.uid();
begin
  if new.status is distinct from old.status then
    insert into public.ticket_events (ticket_id, actor_id, type, from_value, to_value)
    values (new.id, v_who, 'status', old.status::text, new.status::text);
    if new.requester_id is distinct from v_who then
      perform public.notify(new.org_id, new.requester_id, 'ticket_status',
        'TCK-' || new.number || ' is now ' || replace(new.status::text, '_', ' '), new.title, 'ticket', new.id);
    end if;
    if new.assignee_id is not null and new.assignee_id is distinct from v_who and new.status in ('in_progress', 'closed', 'cancelled') then
      perform public.notify(new.org_id, new.assignee_id, 'ticket_status',
        'TCK-' || new.number || ' is now ' || replace(new.status::text, '_', ' '), new.title, 'ticket', new.id);
    end if;
  end if;
  if new.assignee_id is distinct from old.assignee_id and new.assignee_id is not null then
    insert into public.ticket_events (ticket_id, actor_id, type, from_value, to_value)
    values (new.id, v_who, 'assigned', old.assignee_id::text, new.assignee_id::text);
    perform public.notify(new.org_id, new.assignee_id, 'ticket_assigned',
      'New ticket TCK-' || new.number, new.title, 'ticket', new.id);
  end if;
  if new.priority is distinct from old.priority then
    insert into public.ticket_events (ticket_id, actor_id, type, from_value, to_value)
    values (new.id, v_who, 'priority', old.priority::text, new.priority::text);
  end if;
  -- capacity freed: hand queued work to whoever can take it
  if old.status in ('assigned', 'in_progress', 'pending_user') and new.status in ('resolved', 'closed', 'cancelled', 'queued') then
    perform public.drain_queue(new.org_id);
  end if;
  return null;
end $$;

create trigger tickets_bi before insert on public.tickets for each row execute function public.tickets_before_insert();
create trigger tickets_ai after insert on public.tickets for each row execute function public.tickets_after_insert();
create trigger tickets_bu before update on public.tickets for each row execute function public.tickets_before_update();
create trigger tickets_au after update on public.tickets for each row execute function public.tickets_after_update();

create or replace function public.comments_after_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare t public.tickets; v_prev text := coalesce(current_setting('pf.system', true), '');
begin
  select * into t from public.tickets where id = new.ticket_id;
  insert into public.ticket_events (ticket_id, actor_id, type, to_value)
  values (new.ticket_id, new.author_id, case when new.is_internal then 'note' else 'comment' end, null);
  if not new.is_internal and new.author_id <> t.requester_id and t.first_response_at is null then
    perform set_config('pf.system', 'on', true);
    update public.tickets set first_response_at = now() where id = t.id;
    perform set_config('pf.system', v_prev, true);
  end if;
  if not new.is_internal and new.author_id <> t.requester_id then
    perform public.notify(t.org_id, t.requester_id, 'ticket_comment', 'New reply on TCK-' || t.number, left(new.body, 140), 'ticket', t.id);
  elsif new.author_id = t.requester_id then
    perform public.notify(t.org_id, t.assignee_id, 'ticket_comment', 'Requester replied on TCK-' || t.number, left(new.body, 140), 'ticket', t.id);
  end if;
  return null;
end $$;
create trigger comments_ai after insert on public.ticket_comments for each row execute function public.comments_after_insert();

-- Availability back to "available" frees capacity too.
create or replace function public.set_availability(p_org uuid, p_value public.availability)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.memberships set availability = p_value where org_id = p_org and user_id = auth.uid();
  if not found then raise exception 'not a member'; end if;
  if p_value = 'available' then perform public.drain_queue(p_org); end if;
end $$;

-- ═════════════════════════════════════════════ scheduler: escalation + auto-close (spec §4.1.2, §9.1)
create or replace function public.run_sla_monitor()
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0; v_prev text := coalesce(current_setting('pf.system', true), '');
begin
  perform set_config('pf.system', 'on', true);
  for r in
    select t.*, m.user_id as lead_id from public.tickets t
    join public.memberships m on m.org_id = t.org_id and m.role = 'manager'
    where t.escalated_at is null and (
      (t.status in ('new', 'queued') and t.priority in ('high', 'critical') and t.created_at < now() - interval '15 minutes')
      or (t.status in ('assigned', 'in_progress') and t.resolution_due < now()))
  loop
    perform public.notify(r.org_id, r.lead_id, 'ticket_escalated', 'Escalation: TCK-' || r.number,
      case when r.status in ('new', 'queued') then 'Urgent ticket still unassigned' else 'Resolution SLA breached' end, 'ticket', r.id);
    update public.tickets set escalated_at = now() where id = r.id;
    n := n + 1;
  end loop;
  update public.tickets set status = 'closed' where status = 'resolved' and resolved_at < now() - interval '72 hours';
  update public.tickets set status = 'closed' where status = 'pending_user' and updated_at < now() - interval '7 days';
  perform set_config('pf.system', v_prev, true);
  return n;
end $$;

-- ═════════════════════════════════════════════ projects
create or replace function public.projects_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if public.is_system() then return new; end if;
  if new.status is distinct from old.status then
    if new.status in ('approved', 'rejected', 'changes_requested', 'in_progress', 'done') and not public.is_lead(old.org_id) then
      raise exception 'only managers decide on projects';
    end if;
    if new.status = 'in_review' and old.owner_id <> auth.uid() then raise exception 'only the owner submits'; end if;
    if new.status in ('approved', 'rejected', 'changes_requested') then new.approver_id := auth.uid(); end if;
  elsif old.owner_id <> auth.uid() and not public.is_lead(old.org_id) then
    raise exception 'not allowed';
  end if;
  return new;
end $$;
create trigger projects_bu before update on public.projects for each row execute function public.projects_guard();

-- Approve + start: AI task breakdown becomes real tasks on the board (spec §4.4.2).
create or replace function public.start_project(p_project uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare p public.projects; n integer;
begin
  select * into p from public.projects where id = p_project for update;
  if p.id is null or not public.is_lead(p.org_id) then raise exception 'not allowed'; end if;
  if p.status not in ('in_review', 'approved') then raise exception 'project must be in review or approved'; end if;
  insert into public.tasks (org_id, project_id, title, description, priority, estimate_hours, rank, created_by)
  select p.org_id, p.id, left(x->>'title', 200), coalesce(x->>'description', ''),
         coalesce(nullif(x->>'priority', '')::public.priority, 'normal'),
         nullif(x->>'estimate_hours', '')::real, ord * 1000, auth.uid()
  from jsonb_array_elements(coalesce(p.ai_analysis->'tasks', '[]'::jsonb)) with ordinality as e(x, ord)
  where coalesce(x->>'title', '') <> '';
  get diagnostics n = row_count;
  update public.projects set status = 'in_progress', approver_id = auth.uid() where id = p.id;
  perform public.notify(p.org_id, p.owner_id, 'project_approved', 'Project approved: ' || p.title, n || ' tasks created', 'project', p.id);
  return n;
end $$;

create or replace function public.projects_after_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if new.status = 'in_review' and old.status is distinct from 'in_review' then
    for r in select user_id from public.memberships where org_id = new.org_id and role = 'manager' loop
      perform public.notify(new.org_id, r.user_id, 'project_review', 'Project to review: ' || new.title, null, 'project', new.id);
    end loop;
  elsif new.status in ('rejected', 'changes_requested') and old.status is distinct from new.status then
    perform public.notify(new.org_id, new.owner_id, 'project_decision',
      'Project ' || replace(new.status::text, '_', ' ') || ': ' || new.title, new.decision_comment, 'project', new.id);
  end if;
  return null;
end $$;
create trigger projects_au after update on public.projects for each row execute function public.projects_after_update();

-- ═════════════════════════════════════════════ dashboard (security invoker: RLS scopes it per role)
create or replace function public.dashboard_stats(p_org uuid)
returns jsonb language sql stable set search_path = '' as $$
  with t as (select * from public.tickets where org_id = p_org),
  days as (select generate_series(current_date - 13, current_date, interval '1 day')::date as d)
  select jsonb_build_object(
    'open', (select count(*) from t where status in ('new','queued','assigned','in_progress','pending_user')),
    'queued', (select count(*) from t where status = 'queued'),
    'resolved_7d', (select count(*) from t where resolved_at > now() - interval '7 days'),
    'breached', (select count(*) from t where status in ('assigned','in_progress','queued','new') and resolution_due < now()),
    'sla_rate', (select round(100.0 * count(*) filter (where resolved_at <= resolution_due) / nullif(count(*), 0))
                 from t where resolved_at > now() - interval '30 days'),
    'avg_resolution_min', (select round(avg(extract(epoch from resolved_at - created_at) / 60))
                 from t where resolved_at > now() - interval '30 days'),
    'csat', (select round(avg(rating)::numeric, 2) from t where rating is not null),
    'estimate_mae_pct', (select round(100 * avg(abs(extract(epoch from resolved_at - created_at) / 60 - estimated_minutes)
                 / nullif(extract(epoch from resolved_at - created_at) / 60, 0)))
                 from t where resolved_at > now() - interval '30 days' and estimated_minutes is not null),
    'by_status', (select coalesce(jsonb_object_agg(status, n), '{}') from (select status, count(*) n from t group by status) s),
    'by_app', (select coalesce(jsonb_agg(jsonb_build_object('name', a.name, 'color', a.color, 'count', s.n) order by s.n desc), '[]')
               from (select application_id, count(*) n from t where created_at > now() - interval '30 days' group by application_id) s
               join public.applications a on a.id = s.application_id),
    'daily', (select jsonb_agg(jsonb_build_object('day', d,
                 'created', (select count(*) from t where created_at::date = d),
                 'resolved', (select count(*) from t where resolved_at::date = d)) order by d) from days),
    'heatmap', (select coalesce(jsonb_agg(jsonb_build_object('dow', dow, 'hour', hr, 'n', n)), '[]') from (
                 select extract(isodow from created_at)::int dow, extract(hour from created_at)::int hr, count(*) n
                 from t where created_at > now() - interval '30 days' group by 1, 2) h),
    'agents', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.full_name, 'color', p.avatar_color,
                 'availability', m.availability, 'capacity', m.capacity_points,
                 'load', coalesce((select sum(public.priority_weight(priority)) from t
                                   where assignee_id = m.user_id and status in ('assigned','in_progress','pending_user')), 0))
                 order by p.full_name), '[]')
               from public.memberships m join public.profiles p on p.id = m.user_id
               where m.org_id = p_org and m.role = 'agent' and public.is_staff(p_org))
  );
$$;

-- ═════════════════════════════════════════════ row-level security
alter table public.organizations enable row level security;
alter table public.profiles enable row level security;
alter table public.memberships enable row level security;
alter table public.applications enable row level security;
alter table public.intervention_types enable row level security;
alter table public.user_skills enable row level security;
alter table public.sla_policies enable row level security;
alter table public.tickets enable row level security;
alter table public.ticket_events enable row level security;
alter table public.ticket_comments enable row level security;
alter table public.projects enable row level security;
alter table public.tasks enable row level security;
alter table public.task_assignees enable row level security;
alter table public.notifications enable row level security;

create policy org_read on public.organizations for select using (public.is_member(id));

create policy profile_read on public.profiles for select using (id = auth.uid() or public.shares_org(id));
create policy profile_update on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());

create policy membership_read on public.memberships for select using (public.is_member(org_id));
create policy membership_admin on public.memberships for all using (public.my_role(org_id) = 'admin') with check (public.my_role(org_id) = 'admin');

create policy apps_read on public.applications for select using (public.is_member(org_id));
create policy apps_admin on public.applications for all using (public.my_role(org_id) = 'admin') with check (public.my_role(org_id) = 'admin');
create policy types_read on public.intervention_types for select using (public.is_member(org_id));
create policy types_admin on public.intervention_types for all using (public.my_role(org_id) = 'admin') with check (public.my_role(org_id) = 'admin');
create policy skills_read on public.user_skills for select using (public.is_member(org_id));
create policy skills_admin on public.user_skills for all using (public.is_lead(org_id)) with check (public.is_lead(org_id));
create policy sla_read on public.sla_policies for select using (public.is_member(org_id));
create policy sla_admin on public.sla_policies for all using (public.my_role(org_id) = 'admin') with check (public.my_role(org_id) = 'admin');

create policy tickets_read on public.tickets for select using (requester_id = auth.uid() or public.is_staff(org_id));
create policy tickets_insert on public.tickets for insert with check (public.is_member(org_id) and requester_id = auth.uid());
create policy tickets_update on public.tickets for update using (requester_id = auth.uid() or public.is_staff(org_id));

create policy events_read on public.ticket_events for select using (exists (select 1 from public.tickets t where t.id = ticket_id));

create policy comments_read on public.ticket_comments for select using (
  exists (select 1 from public.tickets t where t.id = ticket_id and (not is_internal or public.is_staff(t.org_id))));
create policy comments_insert on public.ticket_comments for insert with check (
  author_id = auth.uid()
  and exists (select 1 from public.tickets t where t.id = ticket_id and (not is_internal or public.is_staff(t.org_id))));

create policy projects_read on public.projects for select using (public.is_member(org_id));
create policy projects_insert on public.projects for insert with check (public.is_member(org_id) and owner_id = auth.uid() and status = 'draft');
create policy projects_update on public.projects for update using (owner_id = auth.uid() or public.is_lead(org_id));
create policy projects_delete on public.projects for delete using (owner_id = auth.uid() and status in ('draft', 'changes_requested', 'rejected'));

create policy tasks_rw on public.tasks for all using (public.is_member(org_id)) with check (public.is_member(org_id));
create policy task_assignees_rw on public.task_assignees for all
  using (exists (select 1 from public.tasks t where t.id = task_id))
  with check (exists (select 1 from public.tasks t where t.id = task_id) and public.shares_org(user_id));

create policy notifications_own on public.notifications for select using (user_id = auth.uid());
create policy notifications_mark on public.notifications for update using (user_id = auth.uid()) with check (user_id = auth.uid());

-- internal functions are not part of the public API
revoke execute on function public.assign_ticket(uuid), public.drain_queue(uuid), public.run_sla_monitor(),
  public.notify(uuid, uuid, text, text, text, text, uuid) from public, anon, authenticated;

-- realtime
alter publication supabase_realtime add table public.tickets, public.ticket_comments, public.ticket_events, public.tasks, public.notifications, public.projects;
alter table public.tickets replica identity full;
alter table public.tasks replica identity full;

-- scheduler (pg_cron ships with Supabase)
create extension if not exists pg_cron;
select cron.schedule('pf-sla-monitor', '* * * * *', 'select public.run_sla_monitor()');
