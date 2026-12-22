-- One scoring function for both routing and the "why this engineer" panel, so what the app shows is what routing uses.

create or replace function public.routing_scores(p_ticket uuid, p_exclude uuid default null)
returns table (user_id uuid, score numeric, skill_level smallint, load_pts integer, capacity integer, last_assigned_at timestamptz, eligible boolean)
language plpgsql stable security definer set search_path = '' as $$
declare t public.tickets; v_required smallint := 1;
begin
  select * into t from public.tickets where id = p_ticket;
  if t.id is null then return; end if;
  select coalesce(required_level, 1) into v_required from public.intervention_types where id = t.intervention_type_id;
  return query
  with load as (
    select x.assignee_id as uid, sum(public.priority_weight(x.priority))::integer as pts
    from public.tickets x
    where x.org_id = t.org_id and x.status in ('assigned', 'in_progress', 'pending_user') and x.assignee_id is not null
      and x.id <> t.id -- the ticket itself never counts against whoever holds it
    group by x.assignee_id
  ), speed as (
    select x.assignee_id as uid, avg(extract(epoch from x.resolved_at - x.created_at)) as secs
    from public.tickets x
    where x.org_id = t.org_id and x.intervention_type_id is not distinct from t.intervention_type_id and x.resolved_at is not null
    group by x.assignee_id
  ), overall as (
    select avg(secs) as secs from speed
  )
  select m.user_id,
    (0.40 * coalesce(s.level, 3) / 5.0
      + 0.35 * greatest(0, 1 - coalesce(l.pts, 0)::numeric / m.capacity_points)
      + 0.15 * least(1, greatest(0, coalesce(o.secs / nullif(sp.secs, 0) / 2, 0.5)))
      + 0.10 * (extract(epoch from now() - coalesce(m.last_assigned_at, now() - interval '1 day')) / 60.0)
               / (extract(epoch from now() - coalesce(m.last_assigned_at, now() - interval '1 day')) / 60.0 + 60))::numeric,
    s.level, coalesce(l.pts, 0), m.capacity_points, m.last_assigned_at,
    m.availability = 'available'
      and m.user_id is distinct from p_exclude and m.user_id is distinct from t.released_by
      and (t.intervention_type_id is null or coalesce(s.level, 0) >= v_required)
      and coalesce(l.pts, 0) + public.priority_weight(t.priority)
          <= m.capacity_points * (case when t.priority = 'critical' then 1.2 else 1 end)
  from public.memberships m
  left join public.user_skills s on s.user_id = m.user_id and s.intervention_type_id = t.intervention_type_id
  left join load l on l.uid = m.user_id
  left join speed sp on sp.uid = m.user_id
  cross join overall o
  where m.org_id = t.org_id and m.role = 'agent';
end $$;
revoke execute on function public.routing_scores(uuid, uuid) from public, anon, authenticated;

create or replace function public.assign_ticket(p_ticket uuid, p_exclude uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_prev text := coalesce(current_setting('pf.system', true), '');
  t public.tickets;
  v_agent uuid;
begin
  select * into t from public.tickets where id = p_ticket for update;
  if t.id is null or t.status not in ('new', 'queued') then return null; end if;
  select r.user_id into v_agent from public.routing_scores(t.id, p_exclude) r
  where r.eligible order by r.score desc, r.last_assigned_at asc nulls first limit 1;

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

-- Support staff can see how each engineer scores for a ticket right now.
create or replace function public.routing_candidates(p_ticket uuid)
returns table (user_id uuid, score numeric, skill_level smallint, load_pts integer, capacity integer, eligible boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.tickets x where x.id = p_ticket and public.is_staff(x.org_id)) then
    raise exception 'not allowed';
  end if;
  return query select r.user_id, r.score, r.skill_level, r.load_pts, r.capacity, r.eligible
    from public.routing_scores(p_ticket) r order by r.eligible desc, r.score desc;
end $$;
revoke execute on function public.routing_candidates(uuid) from public, anon;
grant execute on function public.routing_candidates(uuid) to authenticated, service_role;
