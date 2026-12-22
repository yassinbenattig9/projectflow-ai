-- Reports and analytics: service desk, projects, time and arrival patterns, plus saved report views
-- pinned to a "Reports overview" grid.
-- Every report function is SECURITY INVOKER: RLS on tickets, time entries, deflections… decides what each role
-- counts, so a report can never show more than the caller could read row by row. Staff only; the agent
-- leaderboard is lead-only. Day boundaries and buckets follow the organization's time zone.

-- ═════════════════════════════════════════════ indexes the reports need
-- tickets: the leaderboard reads "resolved in range". (The desk report scans the org's open and recently
-- ended tickets; at 12k tickets its cost is dominated by the per-row is_staff() call in the core tickets_read policy.)
create index if not exists tickets_org_resolved_idx on public.tickets (org_id, resolved_at) where resolved_at is not null;
-- tasks: throughput by creation week; task_events: status changes (cycle time, done per week)
create index if not exists tasks_org_created_idx on public.tasks (org_id, created_at);
create index if not exists task_events_status_idx on public.task_events (org_id, created_at, task_id)
  where kind = 'updated' and data->>'field' = 'status';
create index if not exists milestones_org_due_idx on public.milestones (org_id, due_date);

-- ═════════════════════════════════════════════ shared window helper
-- [t0, t1) of the requested days in the org's zone, the previous period of equal length [p0, t0),
-- and the bucket unit: days up to ~2 months, weeks beyond.
create or replace function public.report_window(p_org uuid, p_from date, p_to date)
returns table (tz text, t0 timestamptz, t1 timestamptz, p0 timestamptz, unit text)
language plpgsql stable set search_path = '' as $$
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 731 then
    raise exception 'invalid date range';
  end if;
  return query
    select o.timezone, p_from::timestamp at time zone o.timezone, (p_to + 1)::timestamp at time zone o.timezone,
           (p_from - (p_to - p_from + 1))::timestamp at time zone o.timezone,
           case when p_to - p_from > 62 then 'week' else 'day' end
    from public.organizations o where o.id = p_org;
end $$;

-- ═════════════════════════════════════════════ service desk
-- One call returns the whole report: KPIs for the period and the previous one, the time series
-- (created, resolved, backlog, CSAT, deflections), breakdowns, SLA targets, CSAT distribution and breaches.
-- Minutes are wall-clock (like the SLA clocks themselves). Requesters get null.
create or replace function public.report_desk(
  p_org uuid, p_from date, p_to date,
  p_application uuid default null, p_type uuid default null, p_priority public.priority default null, p_team uuid default null)
returns jsonb language plpgsql stable set search_path = '' as $$
declare w record; v jsonb;
begin
  if not public.is_staff(p_org) then return null; end if;
  select * into w from public.report_window(p_org, p_from, p_to);
  if w.tz is null then return null; end if;

  with base as materialized (
    select t.id, t.number, t.title, t.priority, t.status, t.application_id, t.intervention_type_id, t.assignee_id,
           t.created_at, t.first_response_at, t.first_response_due, t.resolved_at, t.resolution_due, t.reopen_count, t.rating,
           coalesce(t.resolved_at, t.closed_at, case when t.status = 'cancelled' then t.status_changed_at end) as ended_at
    from public.tickets t
    where t.org_id = p_org and t.created_at < w.t1
      and (p_application is null or t.application_id = p_application)
      and (p_type is null or t.intervention_type_id = p_type)
      and (p_priority is null or t.priority = p_priority)
      and (p_team is null or t.assignee_id in (select tm.user_id from public.team_members tm where tm.team_id = p_team and tm.org_id = p_org))
      -- still relevant to either period: open, ended or due inside it
      and (coalesce(t.resolved_at, t.closed_at, case when t.status = 'cancelled' then t.status_changed_at end) is null
           or coalesce(t.resolved_at, t.closed_at, case when t.status = 'cancelled' then t.status_changed_at end) >= w.p0
           or t.resolution_due >= w.p0)
  ),
  kpis as (
    select per.k, jsonb_build_object(
      'created', c.n, 'resolved', r.n, 'backlog', bl.n,
      'frt_median', f.med, 'frt_p90', f.p90, 'frt_sla_pct', f.pct,
      'res_median', r.med, 'res_p90', r.p90, 'sla_pct', r.pct, 'sla_total', r.due_n,
      'reopened', c.reopened, 'reopen_rate', case when c.n > 0 then round(100.0 * c.reopened / c.n, 1) end,
      'csat_avg', r.csat, 'csat_n', r.csat_n, 'breaches', br.n,
      'deflections', (select count(*) from public.kb_deflections d where d.org_id = p_org and d.created_at >= per.a and d.created_at < per.b)
    ) as j
    from (values ('current', w.t0, w.t1), ('previous', w.p0, w.t0)) per(k, a, b)
    cross join lateral (
      select count(*)::int n, count(*) filter (where b.reopen_count > 0)::int reopened
      from base b where b.created_at >= per.a and b.created_at < per.b) c
    cross join lateral (
      select round((percentile_cont(0.5) within group (order by m))::numeric) med,
             round((percentile_cont(0.9) within group (order by m))::numeric) p90,
             round(100.0 * count(*) filter (where met) / nullif(count(*) filter (where met is not null), 0), 1) pct
      from (select extract(epoch from b.first_response_at - b.created_at) / 60 m, b.first_response_at <= b.first_response_due met
            from base b where b.created_at >= per.a and b.created_at < per.b and b.first_response_at is not null) x) f
    cross join lateral (
      select count(*)::int n,
             round((percentile_cont(0.5) within group (order by m))::numeric) med,
             round((percentile_cont(0.9) within group (order by m))::numeric) p90,
             count(*) filter (where met is not null)::int due_n,
             round(100.0 * count(*) filter (where met) / nullif(count(*) filter (where met is not null), 0), 1) pct,
             round(avg(rating), 2) csat, count(rating)::int csat_n
      from (select extract(epoch from b.resolved_at - b.created_at) / 60 m, b.resolved_at <= b.resolution_due met, b.rating
            from base b where b.resolved_at >= per.a and b.resolved_at < per.b) x) r
    cross join lateral (
      select count(*)::int n from base b where b.created_at < per.b and (b.ended_at is null or b.ended_at >= per.b)) bl
    cross join lateral (
      select count(*)::int n from base b
      where b.resolution_due >= per.a and b.resolution_due < per.b and b.resolution_due < now()
        and b.status <> 'cancelled' and coalesce(b.resolved_at, b.ended_at, now()) > b.resolution_due) br
  ),
  buckets as (
    select g::date as d
    from generate_series(date_trunc(w.unit, p_from::timestamp), p_to::timestamp, ('1 ' || w.unit)::interval) g
  ),
  opening as (select count(*)::int n from base b where b.created_at < w.t0 and (b.ended_at is null or b.ended_at >= w.t0)),
  ev as ( -- +1 when a ticket arrives, -1 when it ends: the running sum is the backlog
    select date_trunc(w.unit, b.created_at at time zone w.tz)::date d, 1 created, 0 resolved, 1 delta, null::smallint rating
    from base b where b.created_at >= w.t0
    union all
    select date_trunc(w.unit, b.ended_at at time zone w.tz)::date, 0, (b.resolved_at is not null)::int, -1, b.rating
    from base b where b.ended_at >= w.t0 and b.ended_at < w.t1
  ),
  defl as (
    select date_trunc(w.unit, d.created_at at time zone w.tz)::date d, count(*)::int n
    from public.kb_deflections d where d.org_id = p_org and d.created_at >= w.t0 and d.created_at < w.t1 group by 1
  ),
  series as (
    select bk.d, coalesce(sum(e.created), 0)::int created, coalesce(sum(e.resolved), 0)::int resolved,
           coalesce(sum(e.delta), 0)::int delta, round(avg(e.rating), 2) csat, count(e.rating)::int csat_n
    from buckets bk left join ev e on e.d = bk.d group by bk.d
  ),
  series2 as (select s.*, (select n from opening) + sum(s.delta) over (order by s.d) backlog from series s),
  dims as (
    select 'application' dim, b.application_id::text key, b.* from base b
    union all select 'type', b.intervention_type_id::text, b.* from base b
    union all select 'priority', b.priority::text, b.* from base b
    union all select 'team', tm.team_id::text, b.* from base b
      left join public.team_members tm on tm.user_id = b.assignee_id and tm.org_id = p_org
  ),
  breakdown as (
    select d.dim, d.key,
           count(*) filter (where d.created_at >= w.t0)::int created,
           count(*) filter (where d.resolved_at >= w.t0 and d.resolved_at < w.t1)::int resolved,
           round((percentile_cont(0.5) within group (order by extract(epoch from d.first_response_at - d.created_at) / 60)
                  filter (where d.created_at >= w.t0 and d.first_response_at is not null))::numeric) frt_median,
           round((percentile_cont(0.5) within group (order by extract(epoch from d.resolved_at - d.created_at) / 60)
                  filter (where d.resolved_at >= w.t0 and d.resolved_at < w.t1))::numeric) res_median,
           round((percentile_cont(0.9) within group (order by extract(epoch from d.resolved_at - d.created_at) / 60)
                  filter (where d.resolved_at >= w.t0 and d.resolved_at < w.t1))::numeric) res_p90,
           round(100.0 * count(*) filter (where d.resolved_at >= w.t0 and d.resolved_at < w.t1 and d.resolved_at <= d.resolution_due)
                 / nullif(count(*) filter (where d.resolved_at >= w.t0 and d.resolved_at < w.t1 and d.resolution_due is not null), 0), 1) sla_pct
    from dims d group by d.dim, d.key
  )
  select jsonb_build_object(
    'timezone', w.tz, 'unit', w.unit,
    'current', (select j from kpis where k = 'current'),
    'previous', (select j from kpis where k = 'previous'),
    'series', (select coalesce(jsonb_agg(jsonb_build_object(
                 'd', s.d, 'created', s.created, 'resolved', s.resolved,
                 'backlog', s.backlog,
                 'csat', s.csat, 'csat_n', s.csat_n, 'deflections', coalesce(df.n, 0)) order by s.d), '[]')
               from series2 s left join defl df on df.d = s.d),
    'breakdown', (select coalesce(jsonb_agg(jsonb_build_object(
                 'dim', bd.dim, 'key', bd.key,
                 'name', case bd.dim
                   when 'application' then (select a.name from public.applications a where a.id::text = bd.key)
                   when 'type' then (select it.name from public.intervention_types it where it.id::text = bd.key)
                   when 'team' then (select tt.name from public.teams tt where tt.id::text = bd.key)
                   else bd.key end,
                 'created', bd.created, 'resolved', bd.resolved, 'frt_median', bd.frt_median,
                 'res_median', bd.res_median, 'res_p90', bd.res_p90, 'sla_pct', bd.sla_pct) order by bd.dim, bd.created desc), '[]')
               from breakdown bd where bd.created > 0 or bd.resolved > 0),
    'targets', (select coalesce(jsonb_agg(jsonb_build_object('priority', sp.priority, 'frt', sp.first_response_minutes,
                 'res', sp.resolution_minutes) order by sp.priority), '[]')
               from public.sla_policies sp where sp.org_id = p_org),
    'csat_dist', (select jsonb_agg(jsonb_build_object('rating', g, 'n',
                   (select count(*) from base b where b.rating = g and b.resolved_at >= w.t0 and b.resolved_at < w.t1)) order by g)
                 from generate_series(1, 5) g),
    'breaches', (select coalesce(jsonb_agg(x order by x.overdue_min desc), '[]') from (
                 select b.id, b.number, b.title, b.priority, b.status, b.assignee_id, b.resolution_due, b.resolved_at,
                        round(extract(epoch from coalesce(b.resolved_at, b.ended_at, now()) - b.resolution_due) / 60) overdue_min
                 from base b
                 where b.resolution_due >= w.t0 and b.resolution_due < w.t1 and b.resolution_due < now()
                   and b.status <> 'cancelled' and coalesce(b.resolved_at, b.ended_at, now()) > b.resolution_due
                 order by 9 desc limit 100) x)
  ) into v;
  return v;
end $$;

-- Agent leaderboard: managers and admins only.
create or replace function public.report_agents(
  p_org uuid, p_from date, p_to date,
  p_application uuid default null, p_type uuid default null, p_priority public.priority default null, p_team uuid default null)
returns jsonb language plpgsql stable set search_path = '' as $$
declare w record;
begin
  if not public.is_lead(p_org) then raise exception 'not allowed'; end if;
  select * into w from public.report_window(p_org, p_from, p_to);
  return (
    with r as (
      select t.assignee_id, extract(epoch from t.resolved_at - t.created_at) / 60 m, t.resolved_at <= t.resolution_due met, t.rating
      from public.tickets t
      where t.org_id = p_org and t.resolved_at >= w.t0 and t.resolved_at < w.t1 and t.assignee_id is not null
        and (p_application is null or t.application_id = p_application)
        and (p_type is null or t.intervention_type_id = p_type)
        and (p_priority is null or t.priority = p_priority)
        and (p_team is null or t.assignee_id in (select tm.user_id from public.team_members tm where tm.team_id = p_team and tm.org_id = p_org))
    ),
    people as ( -- every agent (zero is a result too), plus anyone else who resolved something
      select m.user_id from public.memberships m
      where m.org_id = p_org and m.role = 'agent'
        and (p_team is null or m.user_id in (select tm.user_id from public.team_members tm where tm.team_id = p_team and tm.org_id = p_org))
      union select assignee_id from r
    )
    select coalesce(jsonb_agg(x order by x.resolved desc, x.res_median nulls last), '[]') from (
      select pp.user_id, count(r.m)::int resolved,
             round((percentile_cont(0.5) within group (order by r.m))::numeric) res_median,
             round(100.0 * count(*) filter (where r.met) / nullif(count(*) filter (where r.met is not null), 0), 1) sla_pct,
             round(avg(r.rating), 2) csat, count(r.rating)::int csat_n
      from people pp left join r on r.assignee_id = pp.user_id
      group by pp.user_id) x
  );
end $$;

-- Ticket arrivals by ISO weekday (1 = Monday) × hour, in the org's zone, with the org's working hours.
create or replace function public.report_heatmap(
  p_org uuid, p_from date, p_to date,
  p_application uuid default null, p_type uuid default null, p_priority public.priority default null, p_team uuid default null)
returns jsonb language plpgsql stable set search_path = '' as $$
declare w record;
begin
  if not public.is_staff(p_org) then return null; end if;
  select * into w from public.report_window(p_org, p_from, p_to);
  return (
    select jsonb_build_object('timezone', w.tz, 'total', coalesce(sum(n), 0),
             -- the working day, so the grid can open on it (hours as decimals: 9.5 = 09:30)
             'work_start', (select extract(epoch from o.work_start) / 3600 from public.organizations o where o.id = p_org),
             'work_end', (select extract(epoch from o.work_end) / 3600 from public.organizations o where o.id = p_org),
             'cells', coalesce(jsonb_agg(jsonb_build_object('dow', dow, 'hour', hr, 'n', n) order by dow, hr), '[]'))
    from (
      select extract(isodow from t.created_at at time zone w.tz)::int dow, extract(hour from t.created_at at time zone w.tz)::int hr, count(*)::int n
      from public.tickets t
      where t.org_id = p_org and t.created_at >= w.t0 and t.created_at < w.t1
        and (p_application is null or t.application_id = p_application)
        and (p_type is null or t.intervention_type_id = p_type)
        and (p_priority is null or t.priority = p_priority)
        and (p_team is null or t.assignee_id in (select tm.user_id from public.team_members tm where tm.team_id = p_team and tm.org_id = p_org))
      group by 1, 2) h
  );
end $$;

-- ═════════════════════════════════════════════ projects
-- Portfolio status and health, planned vs logged hours, milestone slip, weekly task throughput and
-- cycle time (first move to in_progress → the move to done, from the task history).
create or replace function public.report_projects(p_org uuid, p_from date, p_to date, p_project uuid default null)
returns jsonb language plpgsql stable set search_path = '' as $$
declare w record; v_today date := public.org_today(p_org);
begin
  if not public.is_staff(p_org) then return null; end if;
  select * into w from public.report_window(p_org, p_from, p_to);
  return (
    with done_ev as ( -- each task's last move to done within either period
      select distinct on (e.task_id) e.task_id, e.created_at done_at, t.project_id, t.title
      from public.task_events e join public.tasks t on t.id = e.task_id
      where e.org_id = p_org and e.kind = 'updated' and e.data->>'field' = 'status' and e.data->>'to' = 'done'
        and e.created_at >= w.p0 and e.created_at < w.t1
        and (p_project is null or t.project_id = p_project)
      order by e.task_id, e.created_at desc
    ),
    cycle as (
      select d.*, (select min(s.created_at) from public.task_events s
                   where s.task_id = d.task_id and s.org_id = p_org and s.kind = 'updated' and s.data->>'field' = 'status'
                     and s.data->>'to' = 'in_progress' and s.created_at <= d.done_at) started_at
      from done_ev d
    ),
    cyc as (select c.*, extract(epoch from c.done_at - c.started_at) / 86400 days from cycle c where c.started_at is not null),
    tk as (
      select t.id, t.created_at from public.tasks t
      where t.org_id = p_org and t.created_at >= w.p0 and t.created_at < w.t1 and (p_project is null or t.project_id = p_project)
    ),
    weeks as (select g::date wk from generate_series(date_trunc('week', p_from::timestamp), p_to::timestamp, interval '1 week') g),
    ov as (select o.*, p.title, p.status from public.project_overview(p_org) o join public.projects p on p.id = o.project_id
           where p_project is null or p.id = p_project),
    logged as (select * from public.project_logged_minutes(p_org))
    select jsonb_build_object(
      'timezone', w.tz,
      'current', (select jsonb_build_object(
          'created', (select count(*) from tk where tk.created_at >= w.t0),
          'done', (select count(*) from done_ev where done_at >= w.t0),
          'cycle_median', (select round((percentile_cont(0.5) within group (order by days))::numeric, 1) from cyc where done_at >= w.t0),
          'cycle_p90', (select round((percentile_cont(0.9) within group (order by days))::numeric, 1) from cyc where done_at >= w.t0),
          'cycle_n', (select count(*) from cyc where done_at >= w.t0))),
      'previous', (select jsonb_build_object(
          'created', (select count(*) from tk where tk.created_at < w.t0),
          'done', (select count(*) from done_ev where done_at < w.t0),
          'cycle_median', (select round((percentile_cont(0.5) within group (order by days))::numeric, 1) from cyc where done_at < w.t0),
          'cycle_p90', (select round((percentile_cont(0.9) within group (order by days))::numeric, 1) from cyc where done_at < w.t0),
          'cycle_n', (select count(*) from cyc where done_at < w.t0))),
      'status', (select coalesce(jsonb_agg(jsonb_build_object('status', status, 'n', n) order by n desc), '[]')
                 from (select ov.status::text status, count(*)::int n from ov group by 1) s),
      'health', (select coalesce(jsonb_agg(jsonb_build_object('health', health, 'n', n)), '[]')
                 from (select ov.health, count(*)::int n from ov where ov.health is not null group by 1) s),
      'projects', (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', ov.project_id, 'title', ov.title, 'status', ov.status, 'health', ov.health,
                     'planned_hours', ov.planned_hours, 'logged_hours', round(coalesce(l.minutes, 0) / 60.0, 1),
                     'total_tasks', ov.total_tasks, 'done_tasks', ov.done_tasks)
                   order by coalesce(l.minutes, 0) desc, ov.planned_hours desc), '[]')
                   from ov left join logged l on l.project_id = ov.project_id
                   where ov.status::text not in ('draft', 'rejected', 'cancelled') or l.minutes > 0),
      'milestones', (select coalesce(jsonb_agg(jsonb_build_object(
                       'id', m.id, 'project_id', m.project_id, 'project', p.title, 'name', m.name, 'due_date', m.due_date,
                       'done', m.done, 'done_on', (m.done_at at time zone w.tz)::date,
                       'slip_days', case when m.done then (m.done_at at time zone w.tz)::date - m.due_date
                                         when m.due_date < v_today then v_today - m.due_date end)
                     order by m.due_date), '[]')
                     from public.milestones m join public.projects p on p.id = m.project_id
                     where m.org_id = p_org and m.due_date between p_from and p_to and (p_project is null or m.project_id = p_project)),
      'throughput', (select coalesce(jsonb_agg(jsonb_build_object(
                       'd', wk.wk,
                       'created', (select count(*) from tk where tk.created_at >= w.t0 and date_trunc('week', tk.created_at at time zone w.tz)::date = wk.wk),
                       'done', (select count(*) from done_ev d where d.done_at >= w.t0 and date_trunc('week', d.done_at at time zone w.tz)::date = wk.wk),
                       'cycle_median', (select round((percentile_cont(0.5) within group (order by days))::numeric, 1) from cyc
                                        where cyc.done_at >= w.t0 and date_trunc('week', cyc.done_at at time zone w.tz)::date = wk.wk))
                     order by wk.wk), '[]') from weeks wk),
      'slowest', (select coalesce(jsonb_agg(x order by x.days desc), '[]') from (
                    select c.task_id, c.title, c.project_id, (select p.title from public.projects p where p.id = c.project_id) project,
                           round(c.days::numeric, 1) days, c.done_at
                    from cyc c where c.done_at >= w.t0 order by c.days desc limit 20) x)
    )
  );
end $$;

-- ═════════════════════════════════════════════ time
-- Logged hours by project, kind of work, person and week, with the billable share. RLS on time_entries
-- applies: leads see the team's time, everyone else their own.
create or replace function public.report_time(p_org uuid, p_from date, p_to date, p_project uuid default null, p_user uuid default null)
returns jsonb language plpgsql stable set search_path = '' as $$
declare w record;
begin
  if not public.is_staff(p_org) then return null; end if;
  select * into w from public.report_window(p_org, p_from, p_to);
  return (
    with e as materialized (
      select e.user_id, e.work_date, e.minutes, e.billable, e.category_id, e.ticket_id, t.project_id
      from public.time_entries e left join public.tasks t on t.id = e.task_id
      where e.org_id = p_org and e.minutes is not null
        and e.work_date between (p_from - (p_to - p_from + 1)) and p_to
        and (p_project is null or t.project_id = p_project)
        and (p_user is null or e.user_id = p_user)
    ),
    cur as (select * from e where e.work_date >= p_from),
    weeks as (select g::date wk from generate_series(date_trunc('week', p_from::timestamp), p_to::timestamp, interval '1 week') g)
    select jsonb_build_object(
      'current', (select jsonb_build_object('minutes', coalesce(sum(minutes), 0), 'billable', coalesce(sum(minutes) filter (where billable), 0)) from cur),
      'previous', (select jsonb_build_object('minutes', coalesce(sum(minutes), 0), 'billable', coalesce(sum(minutes) filter (where billable), 0))
                   from e where e.work_date < p_from),
      'by_project', (select coalesce(jsonb_agg(jsonb_build_object('key', x.project_id, 'name', p.title, 'minutes', x.m, 'billable', x.b) order by x.m desc), '[]')
                     from (select project_id, sum(minutes)::int m, coalesce(sum(minutes) filter (where billable), 0)::int b
                           from cur where project_id is not null group by 1) x join public.projects p on p.id = x.project_id),
      'by_kind', (select coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'key', x.category_id, 'name', c.name, 'minutes', x.m, 'billable', x.b) order by x.m desc), '[]')
                  from (select case when ticket_id is not null then 'ticket' when category_id is not null then 'category'
                                    when project_id is not null then 'project' else 'task' end kind,
                               category_id, sum(minutes)::int m, coalesce(sum(minutes) filter (where billable), 0)::int b
                        from cur group by 1, 2) x left join public.time_categories c on c.id = x.category_id),
      'by_person', (select coalesce(jsonb_agg(jsonb_build_object('key', x.user_id, 'minutes', x.m, 'billable', x.b) order by x.m desc), '[]')
                    from (select user_id, sum(minutes)::int m, coalesce(sum(minutes) filter (where billable), 0)::int b from cur group by 1) x),
      'weekly', (select coalesce(jsonb_agg(jsonb_build_object('d', wk.wk,
                   'minutes', (select coalesce(sum(minutes), 0) from cur where date_trunc('week', cur.work_date::timestamp)::date = wk.wk),
                   'billable', (select coalesce(sum(minutes) filter (where billable), 0) from cur where date_trunc('week', cur.work_date::timestamp)::date = wk.wk))
                 order by wk.wk), '[]') from weeks wk)
    )
  );
end $$;

-- ═════════════════════════════════════════════ saved views and the overview pins
create table public.report_views (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  report text not null check (report in ('desk', 'agents', 'projects', 'time', 'heatmap')),
  filters jsonb not null default '{}' check (jsonb_typeof(filters) = 'object' and pg_column_size(filters) <= 4000),
  shared boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.report_views (org_id, shared);
create index on public.report_views (owner_id);
create trigger report_views_touch before update on public.report_views for each row execute function public.touch_updated_at();

create table public.report_pins (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  view_id uuid not null references public.report_views (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, view_id)
);
create index on public.report_pins (view_id);
create index on public.report_pins (org_id);

alter table public.report_views enable row level security;
alter table public.report_pins enable row level security;

create policy report_views_read on public.report_views for select to authenticated
  using (public.is_staff(org_id) and (owner_id = (select auth.uid()) or shared));
create policy report_views_insert on public.report_views for insert to authenticated
  with check (owner_id = (select auth.uid()) and public.is_staff(org_id));
create policy report_views_update on public.report_views for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()) and public.is_staff(org_id));
-- leads may tidy up a view shared with everyone
create policy report_views_delete on public.report_views for delete to authenticated
  using (owner_id = (select auth.uid()) or (shared and public.is_lead(org_id)));

create policy report_pins_read on public.report_pins for select to authenticated using (user_id = (select auth.uid()));
create policy report_pins_insert on public.report_pins for insert to authenticated with check (
  user_id = (select auth.uid()) and public.is_staff(org_id)
  and exists (select 1 from public.report_views v where v.id = view_id and v.org_id = report_pins.org_id));
create policy report_pins_delete on public.report_pins for delete to authenticated using (user_id = (select auth.uid()));

revoke all on public.report_views, public.report_pins from anon;
revoke insert, update on public.report_views from authenticated;
grant insert (org_id, name, report, filters, shared) on public.report_views to authenticated;
grant update (name, filters, shared) on public.report_views to authenticated;
revoke update on public.report_pins from authenticated;

create or replace function public.report_views_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.name := btrim(new.name);
  if tg_op = 'UPDATE' and (new.org_id, new.owner_id) is distinct from (old.org_id, old.owner_id) then
    raise exception 'a saved view keeps its owner and organization';
  end if;
  return new;
end $$;
create trigger report_views_guard before insert or update on public.report_views
  for each row execute function public.report_views_guard();

-- At most four pins per person (serialised per person so two quick clicks can't make five).
create or replace function public.report_pins_limit()
returns trigger language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('pf.report_pins.' || new.user_id::text));
  if (select count(*) from public.report_pins where user_id = new.user_id and org_id = new.org_id) >= 4 then
    raise exception 'you can pin up to 4 reports: unpin one first';
  end if;
  return new;
end $$;
create trigger report_pins_limit before insert on public.report_pins for each row execute function public.report_pins_limit();

-- A view that stops being shared disappears from other people's overview.
create or replace function public.report_views_unshared()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.report_pins where view_id = new.id and user_id <> new.owner_id;
  return null;
end $$;
create trigger report_views_unshared after update of shared on public.report_views
  for each row when (old.shared and not new.shared) execute function public.report_views_unshared();

-- ═════════════════════════════════════════════ function privileges
revoke execute on function public.report_views_guard(), public.report_pins_limit(), public.report_views_unshared()
  from public, anon, authenticated;
revoke execute on function
  public.report_window(uuid, date, date),
  public.report_desk(uuid, date, date, uuid, uuid, public.priority, uuid),
  public.report_agents(uuid, date, date, uuid, uuid, public.priority, uuid),
  public.report_heatmap(uuid, date, date, uuid, uuid, public.priority, uuid),
  public.report_projects(uuid, date, date, uuid),
  public.report_time(uuid, date, date, uuid, uuid)
  from public, anon;
grant execute on function
  public.report_window(uuid, date, date),
  public.report_desk(uuid, date, date, uuid, uuid, public.priority, uuid),
  public.report_agents(uuid, date, date, uuid, uuid, public.priority, uuid),
  public.report_heatmap(uuid, date, date, uuid, uuid, public.priority, uuid),
  public.report_projects(uuid, date, date, uuid),
  public.report_time(uuid, date, date, uuid, uuid)
  to authenticated, service_role;
