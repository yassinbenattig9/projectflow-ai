-- Workflow automations: no-code "When … if … then …" rules on tickets, tasks and projects.
-- Rules are validated JSON (a check constraint refuses anything malformed), run as the system (pf.system) through the
-- same triggers and transition rules as everyone else, are loop-safe, and leave a run log.
-- Event triggers run inside the writing transaction; time-based ones (SLA, idle, overdue, project health) from a
-- pg_cron sweep every 5 minutes.
-- @exposes: automation_test

-- ═════════════════════════════════════════════ vocabulary and validation (pure JSON: usable in a check constraint)
create or replace function public.automation_family(p_trigger text)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_trigger in ('ticket_created', 'ticket_status_changed', 'ticket_priority_changed', 'ticket_assigned', 'ticket_unassigned',
                       'ticket_sla_at_risk', 'ticket_sla_breached', 'ticket_idle', 'comment_added') then 'ticket'
    when p_trigger in ('task_created', 'task_status_changed', 'task_overdue') then 'task'
    when p_trigger = 'project_health_changed' then 'project'
  end;
$$;

-- Any JSON value as a text[]: arrays element-wise, null as empty, scalars as one element.
create or replace function public.automation_values(j jsonb)
returns text[] language sql immutable set search_path = '' as $$
  select case when j is null or jsonb_typeof(j) = 'null' then '{}'::text[]
              when jsonb_typeof(j) = 'array' then array(select jsonb_array_elements_text(j))
              else array[j #>> '{}'] end;
$$;

create or replace function public.automation_keys_ok(j jsonb, p_allowed text[])
returns boolean language sql immutable set search_path = '' as $$
  select jsonb_typeof(j) = 'object' and not exists (select 1 from jsonb_object_keys(j) k where k <> all (p_allowed));
$$;

create or replace function public.automation_int_ok(j jsonb, p_lo integer, p_hi integer, p_nullable boolean default false)
returns boolean language sql immutable set search_path = '' as $$
  select case when j is null or jsonb_typeof(j) = 'null' then p_nullable
              when jsonb_typeof(j) = 'number' then (j::text)::numeric % 1 = 0 and (j::text)::numeric between p_lo and p_hi
              else false end;
$$;

create or replace function public.automation_text_ok(j jsonb, p_max integer, p_nullable boolean default false)
returns boolean language sql immutable set search_path = '' as $$
  select case when j is null or jsonb_typeof(j) = 'null' then p_nullable
              when jsonb_typeof(j) = 'string' then char_length(btrim(j #>> '{}')) between 1 and p_max
              else false end;
$$;

create or replace function public.automation_valid(p_trigger jsonb, p_match text, p_conditions jsonb, p_actions jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  v_type text := p_trigger->>'type';
  v_fam text := public.automation_family(p_trigger->>'type');
  uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  prios constant text[] := '{low,normal,high,critical}';
  statuses text[] := case v_fam when 'task' then '{todo,in_progress,blocked,done}'::text[]
                                else '{new,queued,assigned,in_progress,pending_user,resolved,closed,cancelled}'::text[] end;
  fields text[] := case v_fam
    when 'ticket' then '{priority,status,application,intervention_type,requester,assignee,team,title,description,business_hours}'::text[]
    when 'task' then '{priority,status,assignee,team,title,description,project,label,business_hours}'::text[]
    else '{project,title,description,business_hours}'::text[] end;
  c jsonb; a jsonb; v text; fld text; op text; k text;
begin
  if v_fam is null or p_match is null or p_match not in ('all', 'any') then return false; end if;

  -- trigger and its parameters
  if not (case
    when v_type in ('ticket_created', 'ticket_assigned', 'ticket_unassigned', 'ticket_sla_breached', 'task_created', 'task_overdue')
      then public.automation_keys_ok(p_trigger, '{type}')
    when v_type in ('ticket_status_changed', 'task_status_changed')
      then public.automation_keys_ok(p_trigger, '{type,from,to}')
        and coalesce(p_trigger->>'from' = any (statuses), jsonb_typeof(coalesce(p_trigger->'from', 'null')) = 'null')
        and coalesce(p_trigger->>'to' = any (statuses), jsonb_typeof(coalesce(p_trigger->'to', 'null')) = 'null')
    when v_type = 'ticket_priority_changed'
      then public.automation_keys_ok(p_trigger, '{type,to}')
        and coalesce(p_trigger->>'to' = any (prios), jsonb_typeof(coalesce(p_trigger->'to', 'null')) = 'null')
    when v_type = 'ticket_sla_at_risk' then public.automation_keys_ok(p_trigger, '{type,percent}') and public.automation_int_ok(p_trigger->'percent', 10, 95)
    when v_type = 'ticket_idle' then public.automation_keys_ok(p_trigger, '{type,hours}') and public.automation_int_ok(p_trigger->'hours', 1, 720)
    when v_type = 'comment_added' then public.automation_keys_ok(p_trigger, '{type,by}') and coalesce(p_trigger->>'by', 'anyone') in ('anyone', 'requester', 'staff')
    when v_type = 'project_health_changed'
      then public.automation_keys_ok(p_trigger, '{type,to}')
        and coalesce(p_trigger->>'to' in ('on_track', 'at_risk', 'off_track'), jsonb_typeof(coalesce(p_trigger->'to', 'null')) = 'null')
    else false end) then
    return false;
  end if;

  -- conditions: [{field, op, value}]
  if jsonb_typeof(p_conditions) <> 'array' or jsonb_array_length(p_conditions) > 20 then return false; end if;
  for c in select x from jsonb_array_elements(p_conditions) x loop
    fld := c->>'field'; op := c->>'op';
    if fld is null or not (fld = any (fields)) then return false; end if;
    if fld in ('title', 'description') then
      if not (public.automation_keys_ok(c, '{field,op,value}') and op in ('contains', 'not_contains') and public.automation_text_ok(c->'value', 200)) then return false; end if;
    elsif fld = 'business_hours' then
      if not (public.automation_keys_ok(c, '{field,op,value}') and op = 'is' and c->>'value' in ('inside', 'outside')) then return false; end if;
    elsif op in ('is_empty', 'is_set') then
      if not (public.automation_keys_ok(c, '{field,op}') and fld in ('application', 'intervention_type', 'assignee', 'project')) then return false; end if;
    elsif op in ('is', 'is_not') then
      if not (public.automation_keys_ok(c, '{field,op,value}') and jsonb_typeof(c->'value') = 'array'
              and jsonb_array_length(c->'value') between 1 and 50) then return false; end if;
      foreach v in array public.automation_values(c->'value') loop
        if jsonb_typeof(c->'value') <> 'array' or v is null or not (case fld
          when 'priority' then v = any (prios)
          when 'status' then v = any (statuses)
          else v ~ uuid_re end) then return false; end if;
      end loop;
      if exists (select 1 from jsonb_array_elements(c->'value') e where jsonb_typeof(e) <> 'string') then return false; end if;
    else
      return false;
    end if;
  end loop;

  -- actions: ordered [{type, ...}]
  if jsonb_typeof(p_actions) <> 'array' or jsonb_array_length(p_actions) not between 1 and 10 then return false; end if;
  for a in select x from jsonb_array_elements(p_actions) x loop
    k := a->>'type';
    if k is null or not (k = any (case v_fam
        when 'ticket' then '{set_priority,set_status,assign_person,assign_team,unassign,add_note,reply,notify,create_task,escalate}'::text[]
        when 'task' then '{set_priority,set_status,assign_person,assign_team,add_note,notify,create_task,add_label}'::text[]
        else '{notify,create_task}'::text[] end)) then
      return false;
    end if;
    if not (case k
      when 'set_priority' then public.automation_keys_ok(a, '{type,value}') and a->>'value' = any (prios)
      when 'set_status' then public.automation_keys_ok(a, '{type,value}') and a->>'value' = any (statuses)
      when 'assign_person' then public.automation_keys_ok(a, '{type,user}') and coalesce(a->>'user' ~ uuid_re, false)
      when 'assign_team' then public.automation_keys_ok(a, '{type,team}') and coalesce(a->>'team' ~ uuid_re, false)
      when 'add_label' then public.automation_keys_ok(a, '{type,label}') and coalesce(a->>'label' ~ uuid_re, false)
      when 'unassign' then public.automation_keys_ok(a, '{type}')
      when 'escalate' then public.automation_keys_ok(a, '{type}')
      when 'add_note' then public.automation_keys_ok(a, '{type,body}') and public.automation_text_ok(a->'body', 2000)
      when 'reply' then public.automation_keys_ok(a, '{type,body}') and public.automation_text_ok(a->'body', 5000)
      when 'notify' then public.automation_keys_ok(a, '{type,to,message}') and public.automation_text_ok(a->'message', 500, true)
        and jsonb_typeof(a->'to') = 'array' and jsonb_array_length(a->'to') between 1 and 20
        and not exists (select 1 from jsonb_array_elements(a->'to') e where jsonb_typeof(e) <> 'string' or not (
          e #>> '{}' ~ uuid_re or e #>> '{}' in ('managers', 'agents')
          or (e #>> '{}' = 'requester' and v_fam = 'ticket')
          or (e #>> '{}' = 'assignee' and v_fam in ('ticket', 'task'))
          or (e #>> '{}' = 'project_owner' and v_fam in ('task', 'project'))))
      when 'create_task' then public.automation_keys_ok(a, '{type,title,project,assignee,due_days}')
        and public.automation_text_ok(a->'title', 200) and public.automation_int_ok(a->'due_days', 0, 365, true)
        and (jsonb_typeof(coalesce(a->'project', 'null')) = 'null' or coalesce(a->>'project' ~ uuid_re, false)
             or (a->>'project' = 'this' and v_fam in ('task', 'project')))
        and (jsonb_typeof(coalesce(a->'assignee', 'null')) = 'null' or coalesce(a->>'assignee' ~ uuid_re, false)
             or (a->>'assignee' = 'assignee' and v_fam in ('ticket', 'task')) or (a->>'assignee' = 'project_owner' and v_fam in ('task', 'project')))
      else false end) then
      return false;
    end if;
  end loop;
  return true;
exception when others then
  return false;
end $$;

-- ═════════════════════════════════════════════ tables
create table public.automation_rules (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 80),
  enabled boolean not null default true,
  trigger jsonb not null,
  match text not null default 'all',
  conditions jsonb not null default '[]',
  actions jsonb not null,
  run_count integer not null default 0,
  last_run_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint automation_rules_valid check (public.automation_valid(trigger, match, conditions, actions))
);
create index on public.automation_rules (org_id, created_at);
create index automation_rules_dispatch on public.automation_rules (org_id, (trigger->>'type')) where enabled;
create index on public.automation_rules (created_by);

create table public.automation_runs (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  rule_id uuid references public.automation_rules (id) on delete set null,
  rule_name text not null,
  entity_type text not null check (entity_type in ('ticket', 'task', 'project')),
  entity_id uuid not null,
  trigger text not null,
  matched boolean not null,
  actions jsonb not null default '[]',
  error text,
  created_at timestamptz not null default now()
);
create index on public.automation_runs (org_id, created_at desc);
create index on public.automation_runs (rule_id, created_at desc);
create index on public.automation_runs (org_id, entity_id);

-- Time-based triggers fire once per rule, entity and occurrence (the mark names the occurrence, e.g. a deadline).
create table public.automation_marks (
  rule_id uuid not null references public.automation_rules (id) on delete cascade,
  org_id uuid not null references public.organizations (id) on delete cascade,
  entity_id uuid not null,
  mark text not null,
  created_at timestamptz not null default now(),
  primary key (rule_id, entity_id, mark)
);
create index on public.automation_marks (org_id);

-- Last health seen per project, so the sweep can tell when it changes.
create table public.automation_project_health (
  project_id uuid primary key references public.projects (id) on delete cascade,
  org_id uuid not null references public.organizations (id) on delete cascade,
  health text not null,
  seen_at timestamptz not null default now()
);
create index on public.automation_project_health (org_id);

-- Ticket history and comments written by an automation carry its name ("Automation: <name>").
alter table public.ticket_events add column automation text;
alter table public.ticket_comments add column automation text;

-- ═════════════════════════════════════════════ RLS: staff read, leads write; the log and bookkeeping are server-only
alter table public.automation_rules enable row level security;
alter table public.automation_runs enable row level security;
alter table public.automation_marks enable row level security;
alter table public.automation_project_health enable row level security;

create policy automation_rules_read on public.automation_rules for select to authenticated using (public.is_staff(org_id));
create policy automation_rules_insert on public.automation_rules for insert to authenticated with check (public.is_lead(org_id));
create policy automation_rules_update on public.automation_rules for update to authenticated
  using (public.is_lead(org_id)) with check (public.is_lead(org_id));
create policy automation_rules_delete on public.automation_rules for delete to authenticated using (public.is_lead(org_id));
revoke insert, update on public.automation_rules from anon, authenticated;
grant insert (org_id, name, enabled, trigger, match, conditions, actions) on public.automation_rules to authenticated;
grant update (name, enabled, trigger, match, conditions, actions) on public.automation_rules to authenticated;

create policy automation_runs_read on public.automation_runs for select to authenticated using (public.is_staff(org_id));
revoke insert, update, delete on public.automation_runs from anon, authenticated;
revoke all on public.automation_marks, public.automation_project_health from anon, authenticated;

-- ═════════════════════════════════════════════ references stay inside the org
create or replace function public.automation_check_refs(p_org uuid, p_conditions jsonb, p_actions jsonb)
returns void language plpgsql stable security definer set search_path = '' as $$
declare c jsonb; a jsonb; v text;
begin
  for c in select x from jsonb_array_elements(p_conditions) x where x->>'field' in ('application', 'intervention_type', 'requester', 'assignee', 'team', 'project', 'label') and x ? 'value' loop
    foreach v in array public.automation_values(c->'value') loop
      if not (case c->>'field'
        when 'application' then exists (select 1 from public.applications where id = v::uuid and org_id = p_org)
        when 'intervention_type' then exists (select 1 from public.intervention_types where id = v::uuid and org_id = p_org)
        when 'team' then exists (select 1 from public.teams where id = v::uuid and org_id = p_org)
        when 'project' then exists (select 1 from public.projects where id = v::uuid and org_id = p_org)
        when 'label' then exists (select 1 from public.labels where id = v::uuid and org_id = p_org)
        else exists (select 1 from public.memberships where user_id = v::uuid and org_id = p_org) end) then
        raise exception 'unknown % in a condition', replace(c->>'field', '_', ' ');
      end if;
    end loop;
  end loop;
  for a in select x from jsonb_array_elements(p_actions) x loop
    if (a->>'type' = 'assign_person' and not exists (select 1 from public.memberships where user_id = (a->>'user')::uuid and org_id = p_org and role <> 'requester'))
       or (a->>'type' = 'assign_team' and not exists (select 1 from public.teams where id = (a->>'team')::uuid and org_id = p_org))
       or (a->>'type' = 'add_label' and not exists (select 1 from public.labels where id = (a->>'label')::uuid and org_id = p_org))
       or (a->>'type' = 'create_task' and a->>'project' ~ '^[0-9a-f-]{36}$'
           and not exists (select 1 from public.projects where id = (a->>'project')::uuid and org_id = p_org))
       or (a->>'type' = 'create_task' and a->>'assignee' ~ '^[0-9a-f-]{36}$'
           and not exists (select 1 from public.memberships where user_id = (a->>'assignee')::uuid and org_id = p_org))
       or (a->>'type' = 'notify' and exists (select 1 from jsonb_array_elements_text(a->'to') x
           where x ~ '^[0-9a-f-]{36}$' and not exists (select 1 from public.memberships where user_id = x::uuid and org_id = p_org))) then
      raise exception 'an action points to someone or something outside this organization';
    end if;
  end loop;
end $$;

create or replace function public.automation_rules_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.name := btrim(new.name);
  if tg_op = 'INSERT' then
    new.run_count := case when public.acting_user() is null then new.run_count else 0 end;
    new.last_run_at := case when public.acting_user() is null then new.last_run_at end;
    new.created_by := coalesce(public.acting_user(), new.created_by);
    new.created_at := now(); new.updated_at := now();
  else
    if new.org_id <> old.org_id then raise exception 'an automation cannot move to another organization'; end if;
    if (new.name, new.enabled, new.trigger, new.match, new.conditions, new.actions)
       is not distinct from (old.name, old.enabled, old.trigger, old.match, old.conditions, old.actions) then
      return new; -- bookkeeping only (run count)
    end if;
    new.updated_at := now();
  end if;
  -- malformed JSON is left to the check constraint, which names the problem
  if public.automation_valid(new.trigger, new.match, new.conditions, new.actions) then
    perform public.automation_check_refs(new.org_id, new.conditions, new.actions);
  end if;
  return new;
end $$;
create trigger automation_rules_guard before insert or update on public.automation_rules
  for each row execute function public.automation_rules_guard();

create trigger audit after insert or update or delete on public.automation_rules
  for each row execute function public.audit_row('id', 'run_count', 'last_run_at', 'updated_at');

-- ═════════════════════════════════════════════ evaluation
-- Org working hours and days in its time zone, holidays excluded.
create or replace function public.automation_in_hours(p_org uuid, p_at timestamptz)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.organizations o
    where o.id = p_org
      and extract(isodow from p_at at time zone o.timezone)::smallint = any (o.work_days)
      and (p_at at time zone o.timezone)::time >= o.work_start
      and (p_at at time zone o.timezone)::time < o.work_end
      and not exists (select 1 from public.holidays h where h.org_id = o.id and h.day = (p_at at time zone o.timezone)::date));
$$;

-- What conditions and placeholders can see about an entity.
create or replace function public.automation_facts(p_kind text, p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case p_kind
  when 'ticket' then (
    select jsonb_build_object('org', t.org_id, 'priority', t.priority, 'status', t.status, 'application', t.application_id,
      'intervention_type', t.intervention_type_id, 'requester', t.requester_id, 'assignee', t.assignee_id,
      'team', (select coalesce(jsonb_agg(tm.team_id), '[]') from public.team_members tm where tm.org_id = t.org_id and tm.user_id = t.assignee_id),
      'title', t.title, 'description', t.description, 'number', t.number, 'ref', 'TCK-' || lpad(t.number::text, 4, '0'))
    from public.tickets t where t.id = p_id)
  when 'task' then (
    select jsonb_build_object('org', k.org_id, 'priority', k.priority, 'status', k.status, 'project', k.project_id,
      'assignee', (select coalesce(jsonb_agg(a.user_id), '[]') from public.task_assignees a where a.task_id = k.id),
      'team', (select coalesce(jsonb_agg(distinct tm.team_id), '[]') from public.task_assignees a
               join public.team_members tm on tm.user_id = a.user_id and tm.org_id = k.org_id where a.task_id = k.id),
      'label', (select coalesce(jsonb_agg(l.label_id), '[]') from public.task_labels l where l.task_id = k.id),
      'project_owner', (select p.owner_id from public.projects p where p.id = k.project_id),
      'title', k.title, 'description', k.description, 'ref', k.title)
    from public.tasks k where k.id = p_id)
  when 'project' then (
    select jsonb_build_object('org', p.org_id, 'project', p.id, 'project_owner', p.owner_id, 'title', p.title,
      'description', p.description, 'ref', p.title)
    from public.projects p where p.id = p_id)
  end;
$$;

create or replace function public.automation_check(c jsonb, f jsonb)
returns boolean language sql stable security definer set search_path = '' as $$
  select case c->>'op'
    when 'is' then case when c->>'field' = 'business_hours'
                        then public.automation_in_hours((f->>'org')::uuid, now()) = (c->>'value' = 'inside')
                        else public.automation_values(f->(c->>'field')) && public.automation_values(c->'value') end
    when 'is_not' then not (public.automation_values(f->(c->>'field')) && public.automation_values(c->'value'))
    when 'is_empty' then cardinality(public.automation_values(f->(c->>'field'))) = 0
    when 'is_set' then cardinality(public.automation_values(f->(c->>'field'))) > 0
    when 'contains' then strpos(lower(coalesce(f->>(c->>'field'), '')), lower(btrim(c->>'value'))) > 0
    when 'not_contains' then strpos(lower(coalesce(f->>(c->>'field'), '')), lower(btrim(c->>'value'))) = 0
    else false end;
$$;

-- {ref} {title} {requester} {assignee} {priority} {status} {project} {rule}
create or replace function public.automation_render(p_text text, f jsonb, p_rule text)
returns text language sql stable security definer set search_path = '' as $$
  select replace(replace(replace(replace(replace(replace(replace(replace(coalesce(p_text, ''),
    '{ref}', coalesce(f->>'ref', '')),
    '{title}', coalesce(f->>'title', '')),
    '{requester}', coalesce((select full_name from public.profiles where id = (f->>'requester')::uuid), '')),
    '{assignee}', coalesce((select string_agg(p.full_name, ', ' order by p.full_name) from public.profiles p
                            where p.id::text = any (public.automation_values(f->'assignee'))), '')),
    '{priority}', coalesce(f->>'priority', '')),
    '{status}', replace(coalesce(f->>'status', ''), '_', ' ')),
    '{project}', coalesce((select title from public.projects where id = (f->>'project')::uuid), '')),
    '{rule}', coalesce(p_rule, ''));
$$;

create or replace function public.automation_recipients(p_to jsonb, f jsonb)
returns uuid[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct u.id), '{}') from (
    select (f->>'requester')::uuid id from jsonb_array_elements_text(p_to) x where x = 'requester'
    union all select (f->>'project_owner')::uuid from jsonb_array_elements_text(p_to) x where x = 'project_owner'
    union all select a::uuid from jsonb_array_elements_text(p_to) x, unnest(public.automation_values(f->'assignee')) a where x = 'assignee'
    union all select m.user_id from jsonb_array_elements_text(p_to) x
      join public.memberships m on m.org_id = (f->>'org')::uuid
        and ((x = 'managers' and m.role in ('manager', 'admin')) or (x = 'agents' and m.role = 'agent') or m.user_id::text = x)
  ) u
  where u.id is not null and exists (select 1 from public.memberships m where m.org_id = (f->>'org')::uuid and m.user_id = u.id);
$$;

-- Least loaded available member of a team (open ticket points over capacity), oldest assignment first on a tie.
create or replace function public.automation_pick(p_org uuid, p_team uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select tm.user_id
  from public.team_members tm
  join public.memberships m on m.org_id = tm.org_id and m.user_id = tm.user_id
  left join lateral (
    select coalesce(sum(public.priority_weight(x.priority)), 0) pts from public.tickets x
    where x.org_id = tm.org_id and x.assignee_id = tm.user_id and x.status in ('assigned', 'in_progress', 'pending_user')) l on true
  where tm.team_id = p_team and tm.org_id = p_org and m.role <> 'requester' and m.availability = 'available'
  order by l.pts::numeric / m.capacity_points, m.last_assigned_at asc nulls first, tm.user_id
  limit 1;
$$;

-- One action: decide what it would do and, unless p_dry, do it. Returns {ok, reason?, ...details, facts?}.
-- Ticket status moves use the system's legal transitions (public.ticket_transition_allowed), never more.
create or replace function public.automation_action(p_org uuid, p_rule text, p_author uuid, a jsonb, p_kind text, p_id uuid, f jsonb, p_dry boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_type text := a->>'type';
  v_user uuid; v_users uuid[]; v_text text; v_project uuid; v_task uuid; v_due date; v_label uuid;
  v_closed boolean := p_kind = 'ticket' and f->>'status' in ('resolved', 'closed', 'cancelled');
begin
  if v_type = 'set_priority' then
    if v_closed then return jsonb_build_object('ok', false, 'reason', 'closed'); end if;
    if f->>'priority' = a->>'value' then return jsonb_build_object('ok', false, 'reason', 'unchanged'); end if;
    if not p_dry then
      if p_kind = 'ticket' then update public.tickets set priority = (a->>'value')::public.priority where id = p_id;
      else update public.tasks set priority = (a->>'value')::public.priority where id = p_id; end if;
    end if;
    return jsonb_build_object('ok', true, 'from', f->'priority', 'to', a->'value', 'facts', jsonb_build_object('priority', a->'value'));

  elsif v_type = 'set_status' then
    if f->>'status' = a->>'value' then return jsonb_build_object('ok', false, 'reason', 'unchanged'); end if;
    if p_kind = 'ticket' and not public.ticket_transition_allowed((f->>'status')::public.ticket_status, (a->>'value')::public.ticket_status, 'system') then
      return jsonb_build_object('ok', false, 'reason', 'transition', 'from', f->'status', 'to', a->'value');
    end if;
    if not p_dry then
      if p_kind = 'ticket' then update public.tickets set status = (a->>'value')::public.ticket_status where id = p_id;
      else update public.tasks set status = (a->>'value')::public.task_status where id = p_id; end if;
    end if;
    return jsonb_build_object('ok', true, 'from', f->'status', 'to', a->'value', 'facts', jsonb_build_object('status', a->'value'));

  elsif v_type in ('assign_person', 'assign_team') then
    if v_closed then return jsonb_build_object('ok', false, 'reason', 'closed'); end if;
    if v_type = 'assign_team' then
      v_user := public.automation_pick(p_org, (a->>'team')::uuid);
      if v_user is null then return jsonb_build_object('ok', false, 'reason', 'nobody_available'); end if;
    else
      v_user := (a->>'user')::uuid;
      if not exists (select 1 from public.memberships where org_id = p_org and user_id = v_user and role <> 'requester') then
        return jsonb_build_object('ok', false, 'reason', 'not_member');
      end if;
    end if;
    if v_user::text = any (public.automation_values(f->'assignee')) then
      return jsonb_build_object('ok', false, 'reason', 'unchanged', 'user', v_user);
    end if;
    if not p_dry then
      if p_kind = 'ticket' then
        update public.tickets set assignee_id = v_user where id = p_id;
        update public.memberships set last_assigned_at = now() where org_id = p_org and user_id = v_user;
      else
        insert into public.task_assignees (task_id, user_id) values (p_id, v_user) on conflict do nothing;
      end if;
    end if;
    return jsonb_build_object('ok', true, 'user', v_user, 'facts', jsonb_build_object('assignee',
      case when p_kind = 'ticket' then to_jsonb(v_user) else coalesce(f->'assignee', '[]') || to_jsonb(v_user) end));

  elsif v_type = 'unassign' then
    if f->>'status' = 'queued' then return jsonb_build_object('ok', false, 'reason', 'unchanged'); end if;
    if not public.ticket_transition_allowed((f->>'status')::public.ticket_status, 'queued', 'system') then
      return jsonb_build_object('ok', false, 'reason', 'transition', 'from', f->'status', 'to', 'queued');
    end if;
    if not p_dry then update public.tickets set status = 'queued' where id = p_id; end if;
    return jsonb_build_object('ok', true, 'facts', jsonb_build_object('status', 'queued', 'assignee', null));

  elsif v_type in ('add_note', 'reply') then
    if p_author is null then return jsonb_build_object('ok', false, 'reason', 'no_author'); end if;
    v_text := left(public.automation_render(a->>'body', f, p_rule), 5000);
    if not p_dry then
      if p_kind = 'ticket' then
        insert into public.ticket_comments (ticket_id, author_id, body, is_internal) values (p_id, p_author, v_text, v_type = 'add_note');
      else
        insert into public.task_comments (org_id, task_id, author_id, body) values (p_org, p_id, p_author, v_text);
      end if;
    end if;
    return jsonb_build_object('ok', true, 'body', v_text);

  elsif v_type = 'notify' then
    v_users := public.automation_recipients(a->'to', f);
    if cardinality(v_users) = 0 then return jsonb_build_object('ok', false, 'reason', 'no_recipients'); end if;
    v_text := coalesce(nullif(btrim(public.automation_render(a->>'message', f, p_rule)), ''), f->>'ref' || ' · ' || (f->>'title'));
    if f->>'ref' = f->>'title' then v_text := coalesce(nullif(btrim(public.automation_render(a->>'message', f, p_rule)), ''), f->>'title'); end if;
    if not p_dry then
      perform public.notify(p_org, u, 'automation', 'Automation: ' || p_rule, v_text, p_kind, p_id) from unnest(v_users) u;
    end if;
    return jsonb_build_object('ok', true, 'users', to_jsonb(v_users), 'body', v_text);

  elsif v_type = 'create_task' then
    if p_author is null then return jsonb_build_object('ok', false, 'reason', 'no_author'); end if;
    v_project := case when a->>'project' = 'this' then (f->>'project')::uuid
                      when a->>'project' ~ '^[0-9a-f-]{36}$' then (a->>'project')::uuid end;
    if v_project is not null and not exists (select 1 from public.projects where id = v_project and org_id = p_org) then v_project := null; end if;
    v_user := case when a->>'assignee' = 'assignee' then (public.automation_values(f->'assignee'))[1]::uuid
                   when a->>'assignee' = 'project_owner' then (f->>'project_owner')::uuid
                   when a->>'assignee' ~ '^[0-9a-f-]{36}$' then (a->>'assignee')::uuid end;
    if v_user is not null and not exists (select 1 from public.memberships where org_id = p_org and user_id = v_user) then v_user := null; end if;
    v_due := case when a ? 'due_days' and jsonb_typeof(a->'due_days') = 'number' then current_date + (a->>'due_days')::integer end;
    v_text := left(btrim(public.automation_render(a->>'title', f, p_rule)), 200);
    if not p_dry then
      insert into public.tasks (org_id, project_id, title, description, due_date, created_by)
      values (p_org, v_project, v_text, 'Created by the automation “' || p_rule || '” from ' || coalesce(f->>'ref', ''), v_due, p_author)
      returning id into v_task;
      if v_user is not null then insert into public.task_assignees (task_id, user_id) values (v_task, v_user); end if;
    end if;
    return jsonb_build_object('ok', true, 'title', v_text, 'project', v_project, 'user', v_user, 'due', v_due, 'task', v_task);

  elsif v_type = 'add_label' then
    v_label := (a->>'label')::uuid;
    if not exists (select 1 from public.labels where id = v_label and org_id = p_org) then return jsonb_build_object('ok', false, 'reason', 'missing'); end if;
    if v_label::text = any (public.automation_values(f->'label')) then return jsonb_build_object('ok', false, 'reason', 'unchanged'); end if;
    if not p_dry then insert into public.task_labels (task_id, label_id, org_id) values (p_id, v_label, p_org) on conflict do nothing; end if;
    return jsonb_build_object('ok', true, 'label', v_label, 'facts', jsonb_build_object('label', coalesce(f->'label', '[]') || to_jsonb(v_label)));

  elsif v_type = 'escalate' then
    if v_closed then return jsonb_build_object('ok', false, 'reason', 'closed'); end if;
    -- the assignee's manager when there is one, otherwise every manager and admin
    select coalesce(array_agg(m.manager_id), '{}') into v_users from public.memberships m
    where m.org_id = p_org and m.user_id = (f->>'assignee')::uuid and m.manager_id is not null;
    if cardinality(v_users) = 0 then
      select coalesce(array_agg(m.user_id), '{}') into v_users from public.memberships m where m.org_id = p_org and m.role in ('manager', 'admin');
    end if;
    if not p_dry then
      update public.tickets set escalated_at = now() where id = p_id;
      perform public.notify(p_org, u, 'ticket_escalated', 'Escalation: TCK-' || (f->>'number'), 'Automation: ' || p_rule, 'ticket', p_id)
      from unnest(v_users) u;
    end if;
    return jsonb_build_object('ok', true, 'users', to_jsonb(v_users));
  end if;
  return jsonb_build_object('ok', false, 'reason', 'unknown');
end $$;

-- Evaluate a rule against one entity; run its actions in order unless p_dry. Each action is isolated: one that
-- fails is reported and undone without undoing the others.
create or replace function public.automation_execute(p_org uuid, p_rule text, p_author uuid, p_match text, p_conditions jsonb,
  p_actions jsonb, p_kind text, p_id uuid, p_dry boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  f jsonb := public.automation_facts(p_kind, p_id);
  v_checks jsonb := '[]'; v_out jsonb := '[]'; v_res jsonb; v_matched boolean; c jsonb; a jsonb;
  v_author uuid;
begin
  if f is null or (f->>'org')::uuid is distinct from p_org then raise exception 'this item was not found'; end if;
  for c in select x from jsonb_array_elements(p_conditions) x loop
    v_checks := v_checks || jsonb_build_array(jsonb_build_object('ok', public.automation_check(c, f),
      'actual', case when c->>'field' = 'business_hours' then to_jsonb(public.automation_in_hours(p_org, now())) else f->(c->>'field') end));
  end loop;
  v_matched := case when jsonb_array_length(v_checks) = 0 then true
                    when p_match = 'any' then exists (select 1 from jsonb_array_elements(v_checks) x where (x->>'ok')::boolean)
                    else not exists (select 1 from jsonb_array_elements(v_checks) x where not (x->>'ok')::boolean) end;
  if v_matched then
    -- comments and tasks are written in the name of the rule's author, or an admin if they have left
    select coalesce(
      (select m.user_id from public.memberships m where m.org_id = p_org and m.user_id = p_author and m.role <> 'requester'),
      (select m.user_id from public.memberships m where m.org_id = p_org and m.role = 'admin' order by m.user_id limit 1)) into v_author;
    for a in select x from jsonb_array_elements(p_actions) x loop
      begin
        v_res := public.automation_action(p_org, p_rule, v_author, a, p_kind, p_id, f, p_dry);
      exception when others then
        v_res := jsonb_build_object('ok', false, 'reason', 'error', 'error', sqlerrm);
      end;
      if v_res ? 'facts' then f := f || (v_res->'facts'); end if;
      if not p_dry then f := coalesce(public.automation_facts(p_kind, p_id), f); end if;
      v_out := v_out || jsonb_build_array(jsonb_build_object('type', a->>'type') || (v_res - 'facts'));
    end loop;
  end if;
  return jsonb_build_object('matched', v_matched, 'conditions', v_checks, 'actions', v_out);
end $$;

-- ═════════════════════════════════════════════ running rules
-- Loop safety: a rule never re-fires on its own changes (it is on the chain), chains stop at depth 3,
-- and one transaction runs at most 50 rules.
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
  end if;
end $$;

create or replace function public.automation_dispatch(p_org uuid, p_trigger text, p_kind text, p_id uuid, p_ctx jsonb default '{}')
returns void language plpgsql security definer set search_path = '' as $$
declare r public.automation_rules;
begin
  for r in
    select * from public.automation_rules x
    where x.org_id = p_org and x.enabled and x.trigger->>'type' = p_trigger
      and (x.trigger->>'from' is null or x.trigger->>'from' = p_ctx->>'from')
      and (x.trigger->>'to' is null or x.trigger->>'to' = p_ctx->>'to')
      and (coalesce(x.trigger->>'by', 'anyone') = 'anyone' or x.trigger->>'by' = p_ctx->>'by')
    order by x.created_at, x.id
  loop
    perform public.automation_fire(r, p_kind, p_id, p_trigger);
  end loop;
end $$;

-- Event triggers (named to fire after the core triggers of the same table, so routing has already happened).
create or replace function public.automation_on_ticket()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform public.automation_dispatch(new.org_id, 'ticket_created', 'ticket', new.id);
    return null;
  end if;
  if new.status is distinct from old.status then
    perform public.automation_dispatch(new.org_id, 'ticket_status_changed', 'ticket', new.id, jsonb_build_object('from', old.status, 'to', new.status));
  end if;
  if new.priority is distinct from old.priority then
    perform public.automation_dispatch(new.org_id, 'ticket_priority_changed', 'ticket', new.id, jsonb_build_object('from', old.priority, 'to', new.priority));
  end if;
  if new.assignee_id is distinct from old.assignee_id then
    perform public.automation_dispatch(new.org_id, case when new.assignee_id is null then 'ticket_unassigned' else 'ticket_assigned' end, 'ticket', new.id);
  end if;
  return null;
end $$;
create trigger tickets_zz_automations after insert or update on public.tickets
  for each row execute function public.automation_on_ticket();

create or replace function public.automation_on_comment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare t public.tickets;
begin
  if new.is_internal then return null; end if;
  select * into t from public.tickets where id = new.ticket_id;
  perform public.automation_dispatch(t.org_id, 'comment_added', 'ticket', t.id, jsonb_build_object('by',
    case when new.author_id = t.requester_id then 'requester'
         when exists (select 1 from public.memberships where org_id = t.org_id and user_id = new.author_id and role <> 'requester') then 'staff'
         else 'other' end));
  return null;
end $$;
create trigger comments_zz_automations after insert on public.ticket_comments
  for each row execute function public.automation_on_comment();

create or replace function public.automation_on_task()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform public.automation_dispatch(new.org_id, 'task_created', 'task', new.id);
  elsif new.status is distinct from old.status then
    perform public.automation_dispatch(new.org_id, 'task_status_changed', 'task', new.id, jsonb_build_object('from', old.status, 'to', new.status));
  end if;
  return null;
end $$;
create trigger tasks_zz_automations after insert or update of status on public.tasks
  for each row execute function public.automation_on_task();

-- History rows and comments written while a rule runs carry its name; the person whose action started it is not the actor.
create or replace function public.automation_tag()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.automation := nullif(current_setting('pf.automation', true), '');
  if tg_table_name = 'ticket_events' and new.automation is not null then new.actor_id := null; end if;
  return new;
end $$;
create trigger automation_tag before insert on public.ticket_events for each row execute function public.automation_tag();
create trigger automation_tag before insert on public.ticket_comments for each row execute function public.automation_tag();

-- ═════════════════════════════════════════════ sweep (pg_cron, every 5 minutes): SLA, idle, overdue, project health
create or replace function public.run_automations()
returns integer language plpgsql security definer set search_path = '' as $$
declare r public.automation_rules; x record; n integer := 0; v_org uuid;
begin
  delete from public.automation_runs where created_at < now() - interval '90 days';
  for r in
    select * from public.automation_rules
    where enabled and trigger->>'type' in ('ticket_sla_at_risk', 'ticket_sla_breached', 'ticket_idle', 'task_overdue')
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

  for v_org in select distinct org_id from public.automation_rules where enabled and trigger->>'type' = 'project_health_changed' loop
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

-- ═════════════════════════════════════════════ dry run for the builder: which conditions match, what would happen
create or replace function public.automation_test(p_org uuid, p_rule jsonb, p_entity uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_kind text := public.automation_family(p_rule->'trigger'->>'type');
begin
  if not public.is_lead(p_org) then raise exception 'only managers and admins can test automations'; end if;
  if not public.automation_valid(p_rule->'trigger', coalesce(p_rule->>'match', 'all'), coalesce(p_rule->'conditions', '[]'), p_rule->'actions') then
    raise exception 'this automation is incomplete';
  end if;
  perform public.automation_check_refs(p_org, coalesce(p_rule->'conditions', '[]'), p_rule->'actions');
  return jsonb_build_object('kind', v_kind) || public.automation_execute(p_org, coalesce(nullif(btrim(p_rule->>'name'), ''), 'Untitled'),
    (select auth.uid()), coalesce(p_rule->>'match', 'all'), coalesce(p_rule->'conditions', '[]'), p_rule->'actions', v_kind, p_entity, true);
end $$;

-- ═════════════════════════════════════════════ privileges
revoke execute on function
  public.automation_rules_guard(), public.automation_on_ticket(), public.automation_on_comment(), public.automation_on_task(), public.automation_tag()
  from public, anon, authenticated;
revoke execute on function
  public.automation_check_refs(uuid, jsonb, jsonb), public.automation_in_hours(uuid, timestamptz), public.automation_facts(text, uuid),
  public.automation_check(jsonb, jsonb), public.automation_render(text, jsonb, text), public.automation_recipients(jsonb, jsonb),
  public.automation_pick(uuid, uuid), public.automation_action(uuid, text, uuid, jsonb, text, uuid, jsonb, boolean),
  public.automation_execute(uuid, text, uuid, text, jsonb, jsonb, text, uuid, boolean),
  public.automation_fire(public.automation_rules, text, uuid, text), public.automation_dispatch(uuid, text, text, uuid, jsonb),
  public.run_automations()
  from public, anon, authenticated;
revoke execute on function public.automation_test(uuid, jsonb, uuid) from public, anon;
grant execute on function public.automation_test(uuid, jsonb, uuid) to authenticated, service_role;
-- pure helpers (no data access): the check constraint needs them for every writer
revoke execute on function public.automation_family(text), public.automation_values(jsonb), public.automation_keys_ok(jsonb, text[]),
  public.automation_int_ok(jsonb, integer, integer, boolean), public.automation_text_ok(jsonb, integer, boolean),
  public.automation_valid(jsonb, text, jsonb, jsonb) from public, anon;
grant execute on function public.automation_family(text), public.automation_values(jsonb), public.automation_keys_ok(jsonb, text[]),
  public.automation_int_ok(jsonb, integer, integer, boolean), public.automation_text_ok(jsonb, integer, boolean),
  public.automation_valid(jsonb, text, jsonb, jsonb) to authenticated, service_role;

-- ═════════════════════════════════════════════ realtime and schedule
alter publication supabase_realtime add table public.automation_rules, public.automation_runs;
select cron.schedule('pf-automations', '*/5 * * * *', 'select public.run_automations()');
