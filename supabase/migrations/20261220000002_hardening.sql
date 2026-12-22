-- Hardening after code review round 1.

-- ───────────── column-level privileges: clients may only write the fields a person can legitimately set.
-- (Triggers run as the function owner and the API's service role keeps full access.)
revoke insert, update on public.tickets from anon, authenticated;
grant insert (org_id, requester_id, title, description, priority, application_id, intervention_type_id) on public.tickets to authenticated;
grant update (status, title, description, priority, application_id, intervention_type_id, assignee_id, rating, rating_comment) on public.tickets to authenticated;

revoke insert, update on public.projects from anon, authenticated;
grant insert (org_id, owner_id, title, description, domain) on public.projects to authenticated;
grant update (title, description, domain, status, decision_comment) on public.projects to authenticated;

-- ───────────── status timestamp for "pending user" auto-close (updated_at moves on any write)
alter table public.tickets add column status_changed_at timestamptz not null default now();
-- the agent who last handed a ticket back: never offered it again automatically (a manager can still assign it)
alter table public.tickets add column released_by uuid references public.profiles (id);
create index tickets_speed_idx on public.tickets (org_id, intervention_type_id) where resolved_at is not null;

-- ───────────── profiles for every new auth user
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(nullif(new.raw_user_meta_data->>'full_name', ''), nullif(split_part(coalesce(new.email, ''), '@', 1), ''), 'New user'))
  on conflict (id) do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- ───────────── catalogue references must belong to the ticket's org
create or replace function public.check_ticket_refs(p_org uuid, p_app uuid, p_type uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if p_app is not null and not exists (select 1 from public.applications where id = p_app and org_id = p_org) then
    raise exception 'unknown application';
  end if;
  if p_type is not null and not exists (select 1 from public.intervention_types where id = p_type and org_id = p_org) then
    raise exception 'unknown intervention type';
  end if;
end $$;
revoke execute on function public.check_ticket_refs(uuid, uuid, uuid) from public, anon, authenticated;

-- ───────────── assignment: optional exclusion (released tickets must not bounce back)
drop function if exists public.assign_ticket(uuid);
create or replace function public.assign_ticket(p_ticket uuid, p_exclude uuid default null)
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
    and m.user_id is distinct from p_exclude and m.user_id is distinct from t.released_by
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
revoke execute on function public.assign_ticket(uuid, uuid) from public, anon, authenticated;

-- Only tickets someone could take are tried, so unassignable ones can't starve the rest of the queue.
create or replace function public.drain_queue(p_org uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  for r in
    select t.id from public.tickets t
    left join public.intervention_types it on it.id = t.intervention_type_id
    where t.org_id = p_org and t.status = 'queued'
      and exists (  -- same eligibility as assign_ticket, capacity included, so every row tried can land
        select 1 from public.memberships m
        left join public.user_skills s on s.user_id = m.user_id and s.intervention_type_id = t.intervention_type_id
        left join lateral (
          select sum(public.priority_weight(x.priority)) as pts from public.tickets x
          where x.org_id = p_org and x.assignee_id = m.user_id and x.status in ('assigned', 'in_progress', 'pending_user')
        ) l on true
        where m.org_id = t.org_id and m.role = 'agent' and m.availability = 'available'
          and m.user_id is distinct from t.released_by
          and (t.intervention_type_id is null or s.level >= coalesce(it.required_level, 1))
          and coalesce(l.pts, 0) + public.priority_weight(t.priority)
              <= m.capacity_points * (case when t.priority = 'critical' then 1.2 else 1 end))
    order by public.priority_weight(t.priority) desc, t.created_at limit 25
  loop
    if public.assign_ticket(r.id) is not null then n := n + 1; end if;
  end loop;
  return n;
end $$;
revoke execute on function public.drain_queue(uuid) from public, anon, authenticated;

-- ───────────── insert: everything derived server-side
create or replace function public.tickets_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare sla public.sla_policies;
begin
  if not public.is_system() then
    if new.requester_id is distinct from auth.uid() then raise exception 'requester must be the current user'; end if;
    new.status := 'new'; new.assignee_id := null; new.rating := null; new.rating_comment := null;
    new.created_at := now(); new.resolved_at := null; new.closed_at := null; new.first_response_at := null;
    new.first_response_due := null; new.resolution_due := null; new.escalated_at := null; new.reopen_count := 0;
    new.estimated_minutes := null; new.ai_confidence := null; new.ai_reasoning := null; new.ai_summary := null;
  end if;
  perform public.check_ticket_refs(new.org_id, new.application_id, new.intervention_type_id);
  new.status_changed_at := new.created_at;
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
    if not (v_lead or (v_staff and old.assignee_id = auth.uid()))
       and (new.title, new.description, new.priority, new.application_id, new.intervention_type_id)
        is distinct from (old.title, old.description, old.priority, old.application_id, old.intervention_type_id) then
      raise exception 'only the assigned engineer or a manager can edit ticket details';
    end if;
    if not v_lead and public.priority_weight(new.priority) < public.priority_weight(old.priority) then
      raise exception 'only a manager can lower a priority'; -- lowering widens the SLA window
    end if;
    if not v_staff and new.assignee_id is distinct from old.assignee_id then
      raise exception 'only support staff can take a ticket';
    end if;
    if v_staff and not v_lead and new.assignee_id is distinct from old.assignee_id
       and not (old.assignee_id is null and new.assignee_id = auth.uid()) then
      raise exception 'only managers can reassign tickets';
    end if;
    if (new.rating, new.rating_comment) is distinct from (old.rating, old.rating_comment) and not (v_requester and new.status = 'closed') then
      raise exception 'only the requester can rate a closed ticket';
    end if;
  end if;

  if (new.application_id, new.intervention_type_id) is distinct from (old.application_id, old.intervention_type_id) then
    perform public.check_ticket_refs(new.org_id, new.application_id, new.intervention_type_id);
  end if;
  if new.assignee_id is distinct from old.assignee_id and new.assignee_id is not null
     and not exists (select 1 from public.memberships where org_id = new.org_id and user_id = new.assignee_id and role <> 'requester') then
    raise exception 'tickets can only be assigned to support staff of this organization';
  end if;
  if new.priority is distinct from old.priority then
    -- new priority, new SLA window, counted from creation
    select new.created_at + make_interval(mins => first_response_minutes), new.created_at + make_interval(mins => resolution_minutes)
      into new.first_response_due, new.resolution_due
    from public.sla_policies where org_id = new.org_id and priority = new.priority;
    -- a raised priority or a deadline that is no longer missed re-arms escalation
    if public.priority_weight(new.priority) > public.priority_weight(old.priority) or new.resolution_due > now() then
      new.escalated_at := null;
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
    new.status_changed_at := now();
    if new.status = 'resolved' then new.resolved_at := now(); end if;
    if new.status = 'closed' then new.closed_at := now(); end if;
    if old.status in ('resolved', 'closed') and new.status = 'in_progress' then
      new.reopen_count := old.reopen_count + 1; new.resolved_at := null; new.closed_at := null; new.escalated_at := null;
    end if;
    if new.status = 'queued' and old.assignee_id is not null then
      -- only an owner handing it back is kept off it; a manager re-pooling it excludes no one
      new.released_by := case when old.assignee_id = auth.uid() then old.assignee_id end;
      new.assignee_id := null;
    end if;
  end if;

  if new.assignee_id is not null and new.assignee_id is distinct from old.assignee_id and new.status in ('new', 'queued') then
    new.status := 'assigned';
  end if;
  if new.assignee_id is not null then new.released_by := null; end if;
  if new.status = 'assigned' and new.assignee_id is null then
    raise exception 'an assigned ticket needs an owner';
  end if;
  return new;
end $$;

create or replace function public.tickets_after_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_who uuid := auth.uid(); l record;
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
    perform public.notify(new.org_id, new.assignee_id, 'ticket_assigned', 'New ticket TCK-' || new.number, new.title, 'ticket', new.id);
  end if;
  if new.priority is distinct from old.priority then
    insert into public.ticket_events (ticket_id, actor_id, type, from_value, to_value)
    values (new.id, v_who, 'priority', old.priority::text, new.priority::text);
  end if;
  if new.status = 'queued' and old.status in ('assigned', 'in_progress') then
    -- released by its owner (released_by keeps it from bouncing back); the freed capacity may fit other tickets too
    perform public.drain_queue(new.org_id);
    if (select assignee_id from public.tickets where id = new.id) is null then
      for l in select user_id from public.memberships where org_id = new.org_id and role in ('manager', 'admin') loop
        perform public.notify(new.org_id, l.user_id, 'ticket_escalated', 'TCK-' || new.number || ' was handed back',
          'No other qualified engineer is free: assign it by hand', 'ticket', new.id);
      end loop;
    end if;
  elsif old.status in ('assigned', 'in_progress', 'pending_user') and new.status in ('resolved', 'closed', 'cancelled') then
    perform public.drain_queue(new.org_id);
  end if;
  return null;
end $$;

-- ───────────── leads = managers and admins, everywhere notifications go to "the manager"
create or replace function public.run_sla_monitor()
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; l record; n integer := 0; v_prev text := coalesce(current_setting('pf.system', true), '');
begin
  perform set_config('pf.system', 'on', true);
  for r in
    select t.* from public.tickets t
    where t.escalated_at is null and (
      (t.status in ('new', 'queued') and t.priority in ('high', 'critical') and t.created_at < now() - interval '15 minutes')
      or (t.status in ('assigned', 'in_progress') and t.resolution_due < now()))
  loop
    for l in select user_id from public.memberships where org_id = r.org_id and role in ('manager', 'admin') loop
      perform public.notify(r.org_id, l.user_id, 'ticket_escalated', 'Escalation: TCK-' || r.number,
        case when r.status in ('new', 'queued') then 'Urgent ticket still unassigned' else 'Resolution SLA breached' end, 'ticket', r.id);
    end loop;
    update public.tickets set escalated_at = now() where id = r.id;
    n := n + 1;
  end loop;
  update public.tickets set status = 'closed' where status = 'resolved' and resolved_at < now() - interval '72 hours';
  update public.tickets set status = 'closed' where status = 'pending_user' and status_changed_at < now() - interval '7 days';
  perform set_config('pf.system', v_prev, true);
  return n;
end $$;
revoke execute on function public.run_sla_monitor() from public, anon, authenticated;

-- ───────────── projects: no cross-org moves, owner edits only before review, explicit lead transitions
create or replace function public.projects_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_lead boolean := public.is_lead(old.org_id); v_owner boolean := old.owner_id = auth.uid();
begin
  if new.org_id <> old.org_id or new.owner_id <> old.owner_id then raise exception 'immutable project fields'; end if;
  if public.is_system() then return new; end if;
  if new.decision_comment is distinct from old.decision_comment and not v_lead then
    raise exception 'only a manager can write the review comment';
  end if;
  if new.status is distinct from old.status then
    if not (
      (v_owner and old.status in ('draft', 'changes_requested') and new.status = 'in_review')
      or (v_lead and (old.status, new.status) in (
        ('in_review', 'approved'), ('in_review', 'rejected'), ('in_review', 'changes_requested'),
        ('in_review', 'in_progress'), ('approved', 'in_progress'), ('in_progress', 'done')))
    ) then
      raise exception 'project cannot move from % to %', old.status, new.status;
    end if;
    if new.status = 'in_review' and old.ai_analysis is null then raise exception 'draft a plan before submitting'; end if;
    if new.status in ('approved', 'rejected', 'changes_requested', 'in_progress') then new.approver_id := auth.uid(); end if;
  elsif not (v_owner and old.status in ('draft', 'changes_requested')) then
    raise exception 'this project can no longer be edited';
  end if;
  return new;
end $$;

drop policy projects_update on public.projects;
create policy projects_update on public.projects for update
  using (owner_id = auth.uid() or public.is_lead(org_id)) with check (public.is_member(org_id));

create or replace function public.start_project(p_project uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare p public.projects; n integer; v_prev text := coalesce(current_setting('pf.system', true), '');
begin
  select * into p from public.projects where id = p_project for update;
  if p.id is null or not public.is_lead(p.org_id) then raise exception 'not allowed'; end if;
  if p.status not in ('in_review', 'approved') then raise exception 'project must be in review or approved'; end if;
  insert into public.tasks (org_id, project_id, title, description, priority, estimate_hours, rank, created_by)
  select p.org_id, p.id, left(x->>'title', 200), left(coalesce(x->>'description', ''), 2000),
         case when x->>'priority' in ('low', 'normal', 'high', 'critical') then (x->>'priority')::public.priority else 'normal' end,
         case when x->>'estimate_hours' ~ '^\d+(\.\d+)?$' then least((x->>'estimate_hours')::real, 200) end,
         ord * 1000, auth.uid()
  from jsonb_array_elements(coalesce(p.ai_analysis->'tasks', '[]'::jsonb)) with ordinality as e(x, ord)
  where coalesce(x->>'title', '') <> ''
  limit 200;
  get diagnostics n = row_count;
  perform set_config('pf.system', 'on', true);
  update public.projects set status = 'in_progress', approver_id = auth.uid() where id = p.id;
  perform set_config('pf.system', v_prev, true);
  perform public.notify(p.org_id, p.owner_id, 'project_approved', 'Project approved: ' || p.title, n || ' tasks created', 'project', p.id);
  return n;
end $$;

create or replace function public.projects_after_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if new.status = 'in_review' and old.status is distinct from 'in_review' then
    for r in select user_id from public.memberships where org_id = new.org_id and role in ('manager', 'admin') loop
      perform public.notify(new.org_id, r.user_id, 'project_review', 'Project to review: ' || new.title, null, 'project', new.id);
    end loop;
  elsif new.status in ('rejected', 'changes_requested') and old.status is distinct from new.status then
    perform public.notify(new.org_id, new.owner_id, 'project_decision',
      'Project ' || replace(new.status::text, '_', ' ') || ': ' || new.title, new.decision_comment, 'project', new.id);
  end if;
  return null;
end $$;

-- ───────────── tasks: everyone reads, staff and creators write, leads and creators delete
drop policy tasks_rw on public.tasks;
create policy tasks_read on public.tasks for select using (public.is_member(org_id));
create policy tasks_insert on public.tasks for insert with check (
  public.is_member(org_id) and created_by = auth.uid()
  and (project_id is null or exists (select 1 from public.projects p
       where p.id = project_id and p.org_id = tasks.org_id and (p.owner_id = auth.uid() or public.is_lead(p.org_id)))));
create policy tasks_update on public.tasks for update using (public.is_staff(org_id) or created_by = auth.uid()) with check (public.is_member(org_id));
-- a task's org, project and author are fixed once created (the insert policy vets the project)
revoke update on public.tasks from anon, authenticated;
grant update (title, description, status, priority, estimate_hours, due_date, rank) on public.tasks to authenticated;
create policy tasks_delete on public.tasks for delete using (public.is_lead(org_id) or created_by = auth.uid());

drop policy task_assignees_rw on public.task_assignees;
create policy task_assignees_read on public.task_assignees for select using (exists (select 1 from public.tasks t where t.id = task_id));
create policy task_assignees_write on public.task_assignees for insert with check (
  exists (select 1 from public.tasks t join public.memberships m on m.org_id = t.org_id
          where t.id = task_id and m.user_id = task_assignees.user_id)
  and exists (select 1 from public.tasks t where t.id = task_id and (public.is_staff(t.org_id) or t.created_by = auth.uid())));
create policy task_assignees_delete on public.task_assignees for delete using (
  exists (select 1 from public.tasks t where t.id = task_id and (public.is_staff(t.org_id) or t.created_by = auth.uid())));
