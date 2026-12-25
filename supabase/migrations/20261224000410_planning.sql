-- ProjectFlow AI — planning: sub-tasks, repeating tasks, sprints, templates, saved views, timeline moves, baselines,
-- and task lists that stay fast at 10,000 tasks (set-based read rules, one paged query per screen).
-- @exposes: my_task_ids, my_project_ids, set_task_parent, assign_tasks, set_repeat, sprint_start, sprint_close, project_create

-- ═════════════════════════════════════════════ who reads which task
-- Same rule as task_visible_to(): staff see every task; a requester sees the ones they created, are assigned to, or whose
-- project they own or belong to. Written as sets, so Postgres works them out once per query instead of once per row.
create function public.my_task_ids()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select task_id from public.task_assignees where user_id = (select auth.uid());
$$;
create function public.my_project_ids()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select id from public.projects where owner_id = (select auth.uid())
  union select project_id from public.project_members where user_id = (select auth.uid());
$$;
revoke execute on function public.my_task_ids(), public.my_project_ids() from public, anon;
grant execute on function public.my_task_ids(), public.my_project_ids() to authenticated, service_role;

drop policy tasks_read on public.tasks;
create policy tasks_read on public.tasks for select to authenticated using (
  org_id in (select public.staff_orgs())
  or (org_id in (select public.member_orgs()) and (created_by = (select auth.uid())
      or id in (select public.my_task_ids()) or project_id in (select public.my_project_ids()))));
drop policy tasks_update on public.tasks;
create policy tasks_update on public.tasks for update to authenticated
  using (org_id in (select public.staff_orgs()) or created_by = (select auth.uid()))
  with check (org_id in (select public.member_orgs()));

-- what hangs off a task follows it; staff skip the look-up per row
drop policy task_assignees_read on public.task_assignees;
create policy task_assignees_read on public.task_assignees for select to authenticated
  using (org_id in (select public.staff_orgs()) or exists (select 1 from public.tasks t where t.id = task_id));
drop policy task_labels_read on public.task_labels;
create policy task_labels_read on public.task_labels for select to authenticated
  using (org_id in (select public.staff_orgs()) or exists (select 1 from public.tasks t where t.id = task_id));
drop policy checklist_read on public.task_checklist_items;
create policy checklist_read on public.task_checklist_items for select to authenticated
  using (org_id in (select public.staff_orgs()) or exists (select 1 from public.tasks t where t.id = task_id));
drop policy dependencies_read on public.task_dependencies;
create policy dependencies_read on public.task_dependencies for select to authenticated
  using (org_id in (select public.staff_orgs()) or exists (select 1 from public.tasks t where t.id = task_id));

-- ═════════════════════════════════════════════ sprints
create table public.sprints (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  goal text not null default '' check (char_length(goal) <= 500),
  starts_on date not null,
  ends_on date not null,
  state text not null default 'planned' check (state in ('planned', 'active', 'closed')),
  started_at timestamptz,
  closed_at timestamptz,
  -- recorded when the sprint starts and when it closes, never recomputed
  committed_points integer, committed_tasks integer, done_points integer, done_tasks integer,
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on)
);
create index on public.sprints (org_id);
create index on public.sprints (project_id, starts_on);
create unique index sprints_one_active on public.sprints (project_id) where state = 'active';

-- Every change to a sprint's scope or finished work, as it happened. Burndown and velocity add these up.
create table public.sprint_events (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  sprint_id uuid not null references public.sprints (id) on delete cascade,
  at timestamptz not null default clock_timestamp(),
  kind text not null check (kind in ('added', 'removed', 'done', 'reopened', 'estimated')),
  tasks integer not null, points integer not null,           -- change in scope
  done_tasks integer not null, done_points integer not null  -- change in finished work
);
create index on public.sprint_events (sprint_id, id);
create index on public.sprint_events (org_id);

-- ═════════════════════════════════════════════ task columns
alter table public.tasks
  add column parent_id uuid references public.tasks (id) on delete cascade,
  add column sprint_id uuid references public.sprints (id) on delete set null,
  add column estimate_points smallint check (estimate_points between 0 and 999);
create index tasks_parent_idx on public.tasks (parent_id) where parent_id is not null;
create index tasks_sprint_idx on public.tasks (sprint_id) where sprint_id is not null;
grant update (sprint_id, estimate_points) on public.tasks to authenticated; -- parent_id: only through set_task_parent

alter table public.sprints enable row level security;
alter table public.sprint_events enable row level security;
create policy sprints_read on public.sprints for select to authenticated
  using (org_id in (select public.staff_orgs()) or project_id in (select public.my_project_ids()));
create policy sprints_insert on public.sprints for insert to authenticated with check (
  (public.is_staff(org_id) or public.can_manage_project(project_id))
  and exists (select 1 from public.projects p where p.id = project_id and p.org_id = sprints.org_id));
create policy sprints_update on public.sprints for update to authenticated
  using (public.is_staff(org_id) or public.can_manage_project(project_id)) with check (public.is_member(org_id));
-- a sprint that ran is history: only one still being planned can be deleted
create policy sprints_delete on public.sprints for delete to authenticated
  using (state = 'planned' and (public.is_staff(org_id) or public.can_manage_project(project_id)));
revoke all on public.sprints, public.sprint_events from anon, authenticated;
grant select, delete on public.sprints to authenticated;
grant insert (org_id, project_id, name, goal, starts_on, ends_on), update (name, goal, starts_on, ends_on) on public.sprints to authenticated;
grant select on public.sprint_events to authenticated;
create policy sprint_events_read on public.sprint_events for select to authenticated
  using (org_id in (select public.staff_orgs()) or exists (select 1 from public.sprints s where s.id = sprint_id));
create trigger audit after insert or update or delete on public.sprints for each row execute function public.audit_row('id');

-- ═════════════════════════════════════════════ sub-tasks: a task, its sub-tasks, and theirs
create function public.tasks_family()
returns trigger language plpgsql security definer set search_path = '' as $$
declare p public.tasks; v_above integer := 0; v_below integer := 0; v_up uuid;
begin
  if new.parent_id is not null and (tg_op = 'INSERT' or new.parent_id is distinct from old.parent_id) then
    perform pg_advisory_xact_lock(hashtext('pf.family.' || new.org_id::text)); -- two moves at once can't make a loop
    select * into p from public.tasks where id = new.parent_id;
    if p.id is null or p.org_id <> new.org_id
       or (auth.uid() is not null and not public.task_visible_to(p.org_id, p.id, p.project_id, p.created_by, auth.uid())) then
      raise exception 'the parent task no longer exists';
    end if;
    v_up := p.id;
    while v_up is not null loop
      if v_up = new.id then raise exception 'a task can''t be its own sub-task'; end if;
      v_above := v_above + 1;
      if v_above > 2 then raise exception 'sub-tasks go two levels deep at most'; end if;
      select parent_id into v_up from public.tasks where id = v_up;
    end loop;
    if tg_op = 'UPDATE' then
      select case when exists (select 1 from public.tasks a join public.tasks b on b.parent_id = a.id where a.parent_id = new.id) then 2
                  when exists (select 1 from public.tasks a where a.parent_id = new.id) then 1 else 0 end into v_below;
      if v_above + v_below > 2 then raise exception 'sub-tasks go two levels deep at most'; end if;
    end if;
    new.project_id := p.project_id;
  end if;
  if new.sprint_id is not null and not exists (
      select 1 from public.sprints s where s.id = new.sprint_id and s.org_id = new.org_id and s.project_id = new.project_id
        and (s.state <> 'closed' or (tg_op = 'UPDATE' and old.sprint_id = new.sprint_id))) then
    if tg_op = 'UPDATE' and new.sprint_id is not distinct from old.sprint_id then new.sprint_id := null; -- moved to another project
    else raise exception 'this sprint is closed or belongs to another project'; end if;
  end if;
  return new;
end $$;
create trigger tasks_family before insert or update of parent_id, project_id, sprint_id on public.tasks
  for each row when (new.parent_id is not null or new.sprint_id is not null) execute function public.tasks_family();

-- sub-tasks always sit in their parent's project
create function public.tasks_family_move()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.tasks set project_id = new.project_id where parent_id = new.id and project_id is distinct from new.project_id;
  return null;
end $$;
create trigger tasks_family_move after update of project_id, parent_id on public.tasks
  for each row when (old.project_id is distinct from new.project_id) execute function public.tasks_family_move();

-- Put a task under another one, or make it stand on its own again (p_parent null).
create function public.set_task_parent(p_task uuid, p_parent uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_project uuid;
begin
  if not public.can_edit_task(p_task) or (p_parent is not null and not public.can_edit_task(p_parent)) then
    raise exception 'you can''t edit one of these tasks';
  end if;
  select project_id into v_project from public.tasks where id = p_parent;
  if v_project is not null and v_project is distinct from (select project_id from public.tasks where id = p_task)
     and not public.can_add_to_project(v_project) then
    raise exception 'you can''t add tasks to this project';
  end if;
  update public.tasks set parent_id = p_parent where id = p_task and parent_id is distinct from p_parent;
end $$;

-- latest body (20261221000020) + a sub-task moved without its parent stands on its own
create or replace function public.set_task_project(p_tasks uuid[], p_project uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_org uuid; n integer;
begin
  if p_project is not null then
    select org_id into v_org from public.projects where id = p_project;
    if v_org is null or not public.can_add_to_project(p_project) then raise exception 'you can''t add tasks to this project'; end if;
  end if;
  if coalesce(array_length(p_tasks, 1), 0) = 0
     or exists (select 1 from unnest(p_tasks) x(id) where not public.can_edit_task(x.id))
     or exists (select 1 from public.tasks t where t.id = any (p_tasks) and t.org_id <> v_org) then
    raise exception 'you can''t edit one of these tasks';
  end if;
  update public.tasks set project_id = p_project,
      parent_id = case when parent_id = any (p_tasks) then parent_id end
  where id = any (p_tasks) and project_id is distinct from p_project;
  get diagnostics n = row_count;
  return n;
end $$;

-- A checklist item that grew: same words, now a task with its own owner and date. (Invoker: the usual rules apply.)
create function public.checklist_to_task(p_item uuid)
returns uuid language plpgsql set search_path = '' as $$
declare i public.task_checklist_items; t public.tasks; v_id uuid;
begin
  select * into i from public.task_checklist_items where id = p_item;
  select * into t from public.tasks where id = i.task_id;
  if t.id is null or not public.can_edit_task(t.id) then raise exception 'you can''t edit one of these tasks'; end if;
  insert into public.tasks (org_id, project_id, parent_id, title, description, status, rank, created_by)
  values (t.org_id, t.project_id, t.id, left(btrim(i.title), 200), case when char_length(btrim(i.title)) > 200 then btrim(i.title) else '' end,
    case when i.done then 'done' else 'todo' end::public.task_status,
    (select coalesce(max(rank), 0) + 1000 from public.tasks where org_id = t.org_id and status = case when i.done then 'done' else 'todo' end::public.task_status),
    auth.uid())
  returning id into v_id;
  delete from public.task_checklist_items where id = p_item;
  return v_id;
end $$;

-- ═════════════════════════════════════════════ history (latest bodies of 20261221000020, extended)
create or replace function public.tasks_log_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare f text; o jsonb := to_jsonb(old); n jsonb := to_jsonb(new);
begin
  foreach f in array array['title', 'status', 'priority', 'start_date', 'due_date', 'estimate_hours', 'estimate_points', 'project_id'] loop
    if o->f is distinct from n->f then
      perform public.log_task_event(new.id, 'updated', jsonb_build_object('field', f, 'from', o->f, 'to', n->f));
    end if;
  end loop;
  if new.sprint_id is distinct from old.sprint_id then -- names, not ids: a sprint can be deleted later
    perform public.log_task_event(new.id, 'updated', jsonb_build_object('field', 'sprint',
      'from', (select name from public.sprints where id = old.sprint_id), 'to', (select name from public.sprints where id = new.sprint_id)));
  end if;
  if new.parent_id is distinct from old.parent_id then
    perform public.log_task_event(new.id, 'updated', jsonb_build_object('field', 'parent',
      'from', (select title from public.tasks where id = old.parent_id), 'to', (select title from public.tasks where id = new.parent_id)));
  end if;
  if new.description is distinct from old.description then
    perform public.log_task_event(new.id, 'updated', jsonb_build_object('field', 'description'));
  end if;
  return null;
end $$;

-- pf.quiet: bulk work sends one notification itself, or none, instead of one per task
create or replace function public.task_assignees_log()
returns trigger language plpgsql security definer set search_path = '' as $$
declare t public.tasks;
begin
  if tg_op = 'INSERT' then
    perform public.log_task_event(new.task_id, 'assigned', jsonb_build_object('user_id', new.user_id));
    if auth.uid() is not null and new.user_id <> auth.uid() and coalesce(current_setting('pf.quiet', true), '') <> 'on' then
      select * into t from public.tasks where id = new.task_id;
      perform public.notify(t.org_id, new.user_id, 'task_assigned', 'Assigned to you: ' || t.title, null, 'task', t.id);
    end if;
  else
    perform public.log_task_event(old.task_id, 'unassigned', jsonb_build_object('user_id', old.user_id));
  end if;
  return null;
end $$;

-- Give several tasks to somebody (or take them away): one notification, however many tasks. p_only also removes everybody else.
create function public.assign_tasks(p_tasks uuid[], p_user uuid, p_on boolean default true, p_only boolean default false)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_org uuid; v_first public.tasks; n integer := 0;
begin
  if coalesce(cardinality(p_tasks), 0) not between 1 and 1000 or exists (select 1 from unnest(p_tasks) x(id) where not public.can_edit_task(x.id)) then
    raise exception 'you can''t edit one of these tasks';
  end if;
  select org_id into v_org from public.tasks where id = p_tasks[1];
  if exists (select 1 from public.tasks where id = any (p_tasks) and org_id <> v_org)
     or (p_on and not exists (select 1 from public.memberships where org_id = v_org and user_id = p_user)) then
    raise exception 'this person is not a member of the workspace';
  end if;
  if not p_on then
    delete from public.task_assignees where task_id = any (p_tasks) and user_id = p_user;
    get diagnostics n = row_count;
    return n;
  end if;
  perform set_config('pf.quiet', 'on', true);
  if p_only then delete from public.task_assignees where task_id = any (p_tasks) and user_id <> p_user; end if;
  with added as (
    insert into public.task_assignees (task_id, user_id, org_id) select distinct x, p_user, v_org from unnest(p_tasks) x on conflict do nothing returning task_id)
  select count(*) into n from added;
  perform set_config('pf.quiet', '', true);
  if n > 0 and p_user <> auth.uid() then
    select * into v_first from public.tasks where id = p_tasks[1];
    perform public.notify(v_org, p_user, 'task_assigned', 'Assigned to you: ' || v_first.title || case when n > 1 then ' (+' || n - 1 || ')' else '' end, null, 'task', v_first.id);
  end if;
  return n;
end $$;

-- ═════════════════════════════════════════════ sprint records
create function public.sprint_log()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  os uuid := case when tg_op <> 'INSERT' then old.sprint_id end; ns uuid := case when tg_op <> 'DELETE' then new.sprint_id end;
  op integer := 0; np integer := 0; od integer := 0; nd integer := 0;
begin
  if tg_op <> 'INSERT' then op := coalesce(old.estimate_points, 0); od := (old.status = 'done')::int; end if;
  if tg_op <> 'DELETE' then np := coalesce(new.estimate_points, 0); nd := (new.status = 'done')::int; end if;
  -- the join keeps quiet while the sprint, its project or the workspace is being deleted, and once the sprint is closed
  insert into public.sprint_events (org_id, sprint_id, kind, tasks, points, done_tasks, done_points)
  select s.org_id, s.id, e.kind, e.t, e.p, e.dt, e.dp
  from (select os sid, 'removed' kind, -1 t, -op p, -od dt, -op * od dp where os is distinct from ns
        union all select ns, 'added', 1, np, nd, np * nd where os is distinct from ns
        union all select ns, case when nd > od then 'done' when nd < od then 'reopened' else 'estimated' end, 0, np - op, nd - od, np * nd - op * od
                  where os = ns and (nd <> od or np <> op)) e
  join public.sprints s on s.id = e.sid and s.state <> 'closed'
  join public.organizations o on o.id = s.org_id;
  return null;
end $$;
create trigger sprint_log_i after insert on public.tasks for each row when (new.sprint_id is not null) execute function public.sprint_log();
create trigger sprint_log_u after update of sprint_id, status, estimate_points, project_id, parent_id on public.tasks for each row
  when (old.sprint_id is not null or new.sprint_id is not null) execute function public.sprint_log();
create trigger sprint_log_d after delete on public.tasks for each row when (old.sprint_id is not null) execute function public.sprint_log();

create function public.sprint_start(p_sprint uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.sprints;
begin
  select * into s from public.sprints where id = p_sprint for update;
  if s.id is null or not (public.is_staff(s.org_id) or public.can_manage_project(s.project_id)) then raise exception 'not allowed'; end if;
  if s.state <> 'planned' then raise exception 'this sprint has already started'; end if;
  if exists (select 1 from public.sprints where project_id = s.project_id and state = 'active') then
    raise exception 'close the running sprint first: a project runs one at a time';
  end if;
  update public.sprints set state = 'active', started_at = clock_timestamp(),
    committed_points = (select coalesce(sum(points - done_points), 0) from public.sprint_events where sprint_id = s.id),
    committed_tasks = (select coalesce(sum(tasks - done_tasks), 0) from public.sprint_events where sprint_id = s.id)
  where id = s.id;
end $$;

-- Closes the sprint and moves what is not done to p_next (another sprint) or back to the backlog. Returns how many moved.
create function public.sprint_close(p_sprint uuid, p_next uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare s public.sprints; n integer;
begin
  select * into s from public.sprints where id = p_sprint for update;
  if s.id is null or not (public.is_staff(s.org_id) or public.can_manage_project(s.project_id)) then raise exception 'not allowed'; end if;
  if s.state <> 'active' then raise exception 'this sprint is not running'; end if;
  if p_next is not null and not exists (select 1 from public.sprints where id = p_next and project_id = s.project_id and state = 'planned') then
    raise exception 'this sprint is closed or belongs to another project';
  end if;
  -- closed first: the moves below are not part of its record. Finished before the start doesn't count as done in it.
  update public.sprints set state = 'closed', closed_at = clock_timestamp(),
    done_points = (select coalesce(sum(done_points), 0) from public.sprint_events where sprint_id = s.id and at >= s.started_at),
    done_tasks = (select coalesce(sum(done_tasks), 0) from public.sprint_events where sprint_id = s.id and at >= s.started_at)
  where id = s.id;
  update public.tasks set sprint_id = p_next where sprint_id = s.id and status <> 'done';
  get diagnostics n = row_count;
  return n;
end $$;

-- ═════════════════════════════════════════════ repeating tasks
-- 'infinity' and the year 4000 BC are valid dates to Postgres; the jobs that count days from them would never finish.
alter table public.tasks add constraint tasks_dates_sane check (start_date between '1970-01-01' and '2199-12-31' and due_date between '1970-01-01' and '2199-12-31');

-- One row per series, on its latest task. A new copy is made only once that task is done, so copies never pile up.
create table public.task_repeats (
  task_id uuid primary key references public.tasks (id) on delete cascade,
  org_id uuid not null references public.organizations (id) on delete cascade,
  freq text not null check (freq in ('day', 'week', 'month')),
  every smallint not null default 1 check (every between 1 and 99),
  weekdays smallint[] not null default '{}' check (weekdays <@ '{1,2,3,4,5,6,7}'::smallint[] and cardinality(weekdays) <= 7),
  month_day smallint not null default 1 check (month_day between 1 and 31), -- kept: the 31st comes back after February
  mode text not null default 'schedule' check (mode in ('done', 'schedule')),
  prev_task_id uuid references public.tasks (id) on delete set null,
  retry_at timestamptz, -- the job failed on it: not before then
  created_at timestamptz not null default now()
);
create index on public.task_repeats (org_id);
create index on public.task_repeats (prev_task_id);
alter table public.task_repeats enable row level security;
revoke all on public.task_repeats from anon, authenticated;
grant select on public.task_repeats to authenticated; -- written by set_repeat
create policy task_repeats_read on public.task_repeats for select to authenticated
  using (org_id in (select public.staff_orgs()) or exists (select 1 from public.tasks t where t.id = task_id));

/* The first occurrence after p_after. Weekly with weekdays: those days, every n-th week counted from p_after's own week. */
create function public.repeat_next(p_freq text, p_every integer, p_weekdays smallint[], p_month_day integer, p_after date)
returns date language sql immutable set search_path = '' as $$
  select case
    when p_freq = 'day' then p_after + p_every
    when p_freq = 'week' and cardinality(p_weekdays) = 0 then p_after + 7 * p_every
    when p_freq = 'week' then (
      select min(d) from (select p_after + i as d from generate_series(1, 7 * p_every + 7) i) x
      where extract(isodow from d)::smallint = any (p_weekdays)
        and ((d - extract(isodow from d)::int) - (p_after - extract(isodow from p_after)::int)) / 7 % p_every = 0)
    else (select least(m + p_month_day - 1, (m + interval '1 month')::date - 1)
          from (select (date_trunc('month', p_after::timestamp) + make_interval(months => p_every))::date as m) y)
  end;
$$;

create function public.set_repeat(p_task uuid, p_freq text, p_every integer default 1, p_weekdays smallint[] default '{}', p_mode text default 'schedule')
returns void language plpgsql security definer set search_path = '' as $$
declare t public.tasks;
begin
  if not public.can_edit_task(p_task) then raise exception 'you can''t edit one of these tasks'; end if;
  if p_freq is null then delete from public.task_repeats where task_id = p_task; return; end if;
  perform public.check_repeat_size(p_task);
  select * into t from public.tasks where id = p_task;
  insert into public.task_repeats as r (task_id, org_id, freq, every, weekdays, month_day, mode)
  values (t.id, t.org_id, p_freq, p_every, case when p_freq = 'week' then coalesce(p_weekdays, '{}') else '{}' end,
    extract(day from coalesce(t.due_date, t.start_date, public.org_today(t.org_id))), p_mode)
  on conflict (task_id) do update set freq = excluded.freq, every = excluded.every, weekdays = excluded.weekdays, month_day = excluded.month_day, mode = excluded.mode;
end $$;

-- A fresh copy of a task and its sub-tasks: same words, people, labels and checklist; nothing ticked, no comments, no time.
create function public.copy_task_tree(p_from uuid, p_parent uuid, p_shift integer, p_due date default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; r record;
begin
  insert into public.tasks (org_id, project_id, parent_id, title, description, priority, estimate_hours, estimate_points, start_date, due_date, rank, created_by)
  select org_id, project_id, p_parent, title, description, priority, estimate_hours, estimate_points, start_date + p_shift, coalesce(due_date + p_shift, p_due), rank, created_by
  from public.tasks where id = p_from returning id into v_id;
  insert into public.task_assignees (task_id, user_id, org_id)
  select v_id, a.user_id, a.org_id from public.task_assignees a join public.memberships m on m.org_id = a.org_id and m.user_id = a.user_id where a.task_id = p_from;
  insert into public.task_labels (task_id, label_id, org_id) select v_id, label_id, org_id from public.task_labels where task_id = p_from;
  insert into public.task_checklist_items (org_id, task_id, title, rank) select org_id, v_id, title, rank from public.task_checklist_items where task_id = p_from;
  for r in select id from public.tasks where parent_id = p_from order by rank loop perform public.copy_task_tree(r.id, v_id, p_shift); end loop;
  return v_id;
end $$;

-- A copy is made in one go, by a job every workspace shares: its size has a limit.
create function public.check_repeat_size(p_task uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if (select count(*) from (
        with recursive x as (select id from public.tasks where parent_id = p_task union select t.id from public.tasks t join x on t.parent_id = x.id)
        select 1 from x limit 201) y) > 200 then
    raise exception 'a repeating task can have at most 200 sub-tasks';
  end if;
end $$;

-- Makes the next task of a series when it is time. "done": counted from the day it was finished. "schedule": the day after the
-- planned date, on the calendar's own grid; dates missed meanwhile are skipped. Dates are the workspace's (its time zone).
create function public.repeat_spawn(p_task uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r public.task_repeats; t public.tasks; v_today date; v_from date; v_next date; v_skip integer; v_id uuid; v_quiet text := coalesce(current_setting('pf.quiet', true), '');
begin
  select * into r from public.task_repeats where task_id = p_task for update;
  select * into t from public.tasks where id = p_task;
  if r.task_id is null or t.status <> 'done' then return null; end if;
  if exists (select 1 from public.projects where id = t.project_id and status::text in ('done', 'cancelled')) then return null; end if;
  v_today := public.org_today(t.org_id);
  v_from := coalesce(t.due_date, t.start_date, v_today);
  if r.mode = 'schedule' and (t.due_date is not null or t.start_date is not null) and v_from >= v_today then return null; end if; -- not yet
  if r.mode = 'done' then v_from := v_today; end if;
  perform public.check_repeat_size(p_task);
  v_next := public.repeat_next(r.freq, r.every, r.weekdays, r.month_day, v_from);
  -- long overdue: jump whole periods first (never past today), so the loop below only ever takes a few steps
  v_skip := greatest((v_today - v_next) / (r.every * case r.freq when 'day' then 1 when 'week' then 7 else 31 end), 0) * r.every;
  v_next := case r.freq when 'day' then v_next + v_skip when 'week' then v_next + 7 * v_skip else (v_next + make_interval(months => v_skip))::date end;
  while v_next < v_today loop v_next := public.repeat_next(r.freq, r.every, r.weekdays, r.month_day, v_next); end loop;
  perform set_config('pf.quiet', 'on', true); -- they already do this task: no "assigned to you" every week
  v_id := public.copy_task_tree(t.id, t.parent_id, v_next - coalesce(t.due_date, t.start_date, v_next),
    case when t.start_date is null then v_next end); -- a task without dates gets its first one
  perform set_config('pf.quiet', v_quiet, true);
  update public.task_repeats set task_id = v_id, prev_task_id = t.id, retry_at = null where task_id = t.id;
  return v_id;
end $$;

create function public.tasks_repeat()
returns trigger language plpgsql security definer set search_path = '' as $$
declare r public.task_repeats;
begin
  if new.status = 'done' then
    if exists (select 1 from public.task_repeats where task_id = new.id) then perform public.repeat_spawn(new.id); end if;
    return null;
  end if;
  -- reopened (or undone): an untouched next copy goes away, and the series is back on this task
  select x.* into r from public.task_repeats x join public.tasks n on n.id = x.task_id
  where x.prev_task_id = new.id and n.status = 'todo'
    and not exists (select 1 from public.task_events e where e.task_id = n.id and e.kind not in ('created', 'assigned', 'labeled', 'checklist_added') and e.created_at > n.created_at)
    and not exists (select 1 from public.time_entries e where e.task_id = n.id)
  for update of x;
  if r.task_id is not null then
    update public.task_repeats set task_id = new.id, prev_task_id = null where task_id = r.task_id;
    delete from public.tasks where id = r.task_id;
  end if;
  return null;
end $$;
create trigger tasks_repeat after update of status on public.tasks for each row
  when ((old.status = 'done') is distinct from (new.status = 'done') and not public.importing()) execute function public.tasks_repeat();

-- Server job: series whose date has come. Workspaces take turns, one that fails waits an hour, and a pass stops after a few seconds
-- (the next minute carries on): nobody's tasks hold up anybody else's.
create function public.run_recurring(p_limit integer default 200)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare x record; v_made integer := 0; v_failed integer := 0; v_start timestamptz := clock_timestamp();
begin
  for x in
    select r.task_id from (
    select r.task_id, row_number() over (partition by r.org_id order by r.retry_at nulls first, r.task_id) as turn from public.task_repeats r
    join public.tasks t on t.id = r.task_id and t.status = 'done'
    join public.organizations o on o.id = r.org_id and o.delete_after is null
    left join public.projects p on p.id = t.project_id
    where (p.id is null or p.status::text not in ('done', 'cancelled'))
      and (r.mode = 'done' or coalesce(t.due_date, t.start_date) is null or coalesce(t.due_date, t.start_date) < (now() at time zone o.timezone)::date)
      and (r.retry_at is null or r.retry_at <= now())) q
    join public.task_repeats r on r.task_id = q.task_id
    order by q.turn, r.task_id limit least(p_limit, 1000) for update of r skip locked
  loop
    exit when clock_timestamp() > v_start + interval '4 seconds';
    begin
      if public.repeat_spawn(x.task_id) is not null then v_made := v_made + 1; end if;
    exception when others then
      v_failed := v_failed + 1;
      update public.task_repeats set retry_at = now() + interval '1 hour' where task_id = x.task_id;
      raise warning 'repeating task %: %', x.task_id, sqlerrm;
    end;
  end loop;
  return jsonb_build_object('created', v_made, 'failed', v_failed);
end $$;

-- ═════════════════════════════════════════════ one paged query for the board and the list
-- Text a search compares: lower case, without French accents.
create function public.plain_text(p text) returns text language sql immutable parallel safe set search_path = '' as $$
  select translate(lower(p), 'àâäáãéèêëîïíôöóõùûüúçñ', 'aaaaaeeeeiiioooouuuucn');
$$;

-- The WHERE of a task list, from filters the page keeps in its address. Every value is quoted; one that makes no sense matches nothing.
create function public.task_filter_sql(f jsonb)
returns text language plpgsql stable set search_path = '' as $$
declare
  v text := ''; k text; x text; v_uuid constant text := '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
  v_day constant text := '^\d{4}-\d\d-\d\d$'; v_today date := current_date; v_from date; v_to date;
begin
  if f->>'today' ~ v_day then v_today := (f->>'today')::date; end if; -- the reader's own day
  if f->>'from' ~ v_day then v_from := (f->>'from')::date; end if;
  if f->>'to' ~ v_day then v_to := (f->>'to')::date; end if;
  foreach k in array array['project', 'sprint', 'parent', 'assignee', 'label'] loop
    x := f->>k;
    if k = 'assignee' and x = 'me' then x := auth.uid()::text; end if;
    if coalesce(x, '') = '' then continue; end if;
    if x <> 'none' and x !~ v_uuid then return ' and false'; end if;
    v := v || case
      when k = 'assignee' and x = 'none' then ' and not exists (select 1 from public.task_assignees a where a.task_id = t.id)'
      when k = 'assignee' then format(' and t.id in (select a.task_id from public.task_assignees a where a.user_id = %L)', x)
      when k = 'label' and x = 'none' then ' and not exists (select 1 from public.task_labels l where l.task_id = t.id)'
      when k = 'label' then format(' and t.id in (select l.task_id from public.task_labels l where l.label_id = %L)', x)
      when x = 'none' then format(' and t.%I is null', k || '_id')
      else format(' and t.%I = %L', k || '_id', x) end;
  end loop;
  if f->>'status' in ('todo', 'in_progress', 'blocked', 'done') then v := v || format(' and t.status = %L', f->>'status'); end if;
  if f->>'priority' in ('low', 'normal', 'high', 'critical') then v := v || format(' and t.priority = %L', f->>'priority'); end if;
  if f->>'open' = 'true' then v := v || ' and t.status <> ''done'''; end if;
  if f->>'subs' = 'hide' then v := v || ' and t.parent_id is null'; end if;
  if f->>'dated' = 'true' then v := v || ' and (t.start_date is not null or t.due_date is not null)'; end if;
  if coalesce(btrim(f->>'q'), '') <> '' then
    v := v || format(' and strpos(public.plain_text(t.title || '' '' || t.description), public.plain_text(%L)) > 0', left(btrim(f->>'q'), 100));
  end if;
  return v || case f->>'due'
    when 'overdue' then format(' and t.due_date < %L and t.status <> ''done''', v_today)
    when 'today' then format(' and t.due_date = %L', v_today)
    when 'week' then format(' and t.due_date between %L and %L', v_today, v_today + 7 - extract(isodow from v_today)::int)
    when 'month' then format(' and t.due_date between %L and %L', v_today, v_today + 30)
    when 'none' then ' and t.due_date is null'
    when 'range' then ' and t.due_date is not null' || coalesce(format(' and t.due_date >= %L', v_from), '') || coalesce(format(' and t.due_date <= %L', v_to), '')
    else '' end;
exception when datetime_field_overflow or invalid_datetime_format then return ' and false'; -- "2026-02-31"
end $$;

-- {total, groups: [{key, count, tasks: [...]}]}: every group's size, and its first p_limit tasks (p_more: {"key": n} for groups opened further).
-- At most 1,000 tasks travel, the first of each group before the later ones. Security invoker: the read rules above decide.
create function public.task_page(p_org uuid, p_filters jsonb default '{}', p_group text default null, p_sort text default 'rank', p_desc boolean default false,
  p_limit integer default 50, p_more jsonb default '{}')
returns jsonb language plpgsql stable set search_path = '' as $$
declare v_group text; v_join text := ''; v_sort text; v_dir text := case when p_desc then 'desc' else 'asc' end; v jsonb;
begin
  v_group := case p_group when 'status' then 't.status::text' when 'priority' then 't.priority::text' when 'project' then 't.project_id::text'
    when 'sprint' then 't.sprint_id::text' when 'assignee' then 'ga.user_id::text' when 'label' then 'gl.label_id::text' else '''all''' end;
  if p_group = 'assignee' then v_join := ' left join public.task_assignees ga on ga.task_id = t.id'; end if;
  if p_group = 'label' then v_join := ' left join public.task_labels gl on gl.task_id = t.id'; end if;
  if p_sort = 'project' then v_join := v_join || ' left join public.projects sp on sp.id = t.project_id'; end if;
  -- finished work sinks, whatever the sort; the board's own order (rank) is left exactly as dragged
  v_sort := case p_sort
    when 'title' then '(t.status = ''done''), lower(t.title) ' || v_dir
    when 'status' then 'array_position(''{todo,in_progress,blocked,done}''::text[], t.status::text) ' || v_dir
    when 'priority' then '(t.status = ''done''), array_position(''{critical,high,normal,low}''::text[], t.priority::text) ' || v_dir
    when 'due' then '(t.status = ''done''), t.due_date ' || v_dir || ' nulls last'
    when 'project' then '(t.status = ''done''), lower(sp.title) ' || v_dir || ' nulls last'
    when 'created' then 't.created_at ' || v_dir
    else 't.rank' end || ', t.rank, t.id';
  execute format($q$
    with v as materialized (
      select t.id, %1$s as g, row_number() over (partition by %1$s order by %2$s) as rn
      from public.tasks t%3$s where t.org_id = $1%4$s),
    pick as (
      select * from v where rn <= coalesce(case when $3->>coalesce(g, 'none') ~ '^\d{1,4}$' then ($3->>coalesce(g, 'none'))::int end, $2) order by rn limit 1000),
    full_rows as (
      select p.g, p.rn, jsonb_build_object(
        'id', t.id, 'org_id', t.org_id, 'project_id', t.project_id, 'parent_id', t.parent_id, 'sprint_id', t.sprint_id, 'title', t.title, 'status', t.status,
        'priority', t.priority, 'estimate_hours', t.estimate_hours, 'estimate_points', t.estimate_points, 'start_date', t.start_date, 'due_date', t.due_date,
        'rank', t.rank, 'created_by', t.created_by, 'created_at', t.created_at,
        'parent', (select x.title from public.tasks x where x.id = t.parent_id),
        'repeats', exists (select 1 from public.task_repeats x where x.task_id = t.id),
        'blocked', exists (select 1 from public.task_dependencies d join public.tasks b on b.id = d.blocked_by where d.task_id = t.id and b.status <> 'done'),
        'task_assignees', (select coalesce(jsonb_agg(jsonb_build_object('user_id', a.user_id) order by a.user_id), '[]') from public.task_assignees a where a.task_id = t.id),
        'task_labels', (select coalesce(jsonb_agg(jsonb_build_object('label_id', l.label_id) order by l.label_id), '[]') from public.task_labels l where l.task_id = t.id),
        'checks', (select jsonb_build_array(count(*) filter (where c.done), count(*)) from public.task_checklist_items c where c.task_id = t.id),
        'subs', (select jsonb_build_array(count(*) filter (where s.status = 'done'), count(*)) from public.tasks s where s.parent_id = t.id)) as j
      from pick p join public.tasks t on t.id = p.id)
    select jsonb_build_object('total', (select count(distinct id) from v), 'groups', coalesce((
      select jsonb_agg(jsonb_build_object('key', coalesce(n.g, 'none'), 'count', n.c, 'tasks', coalesce(r.tasks, '[]')))
      from (select g, count(*) c from v group by g) n
      left join (select g, jsonb_agg(j order by rn) tasks from full_rows group by g) r on r.g is not distinct from n.g), '[]'))
  $q$, v_group, v_sort, v_join, public.task_filter_sql(coalesce(p_filters, '{}')))
  into v using p_org, greatest(least(p_limit, 1000), 0), coalesce(p_more, '{}');
  return v;
end $$;

-- ═════════════════════════════════════════════ timeline: moving a task moves what waits on it
-- What would move if p_task ran from p_start to p_due: a task that waits on a moved one and would now start before it ends is
-- pushed to the next working day, keeping its length. Nothing is saved. Invoker: only tasks the caller can see.
create function public.reschedule_preview(p_task uuid, p_start date, p_due date)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  t public.tasks; b record; v_queue uuid[] := array[p_task]; v_moved jsonb := '{}'; v_cur uuid; v_end date; v_was date; s date; e date; v_new date; v_steps integer := 0;
  v_days smallint[];
begin
  select * into t from public.tasks where id = p_task;
  if t.id is null then raise exception 'you can''t edit one of these tasks'; end if;
  if p_start > p_due then raise exception 'the start date must be on or before the due date'; end if;
  select work_days into v_days from public.organizations where id = t.org_id;
  v_moved := jsonb_build_object(t.id, jsonb_build_object('s', p_start, 'e', p_due));
  while cardinality(v_queue) > 0 and v_steps < 5000 loop
    v_steps := v_steps + 1;
    v_cur := v_queue[1]; v_queue := v_queue[2:];
    select coalesce(due_date, start_date) into v_was from public.tasks where id = v_cur;
    v_end := coalesce(v_moved->v_cur::text->>'e', v_moved->v_cur::text->>'s')::date;
    continue when v_end is null or v_end <= v_was; -- ends no later than before: nobody waits longer
    for b in select x.* from public.task_dependencies d join public.tasks x on x.id = d.task_id
             where d.blocked_by = v_cur and x.status <> 'done' and x.id <> p_task and coalesce(x.start_date, x.due_date) is not null loop
      if v_moved ? b.id::text then s := (v_moved->b.id::text->>'s')::date; e := (v_moved->b.id::text->>'e')::date; else s := b.start_date; e := b.due_date; end if;
      if coalesce(s, e) > v_end then continue; end if;
      v_new := v_end + 1;
      for i in 1..7 loop exit when coalesce(cardinality(v_days), 0) = 0 or extract(isodow from v_new)::int = any (v_days); v_new := v_new + 1; end loop;
      v_moved := v_moved || jsonb_build_object(b.id, jsonb_build_object('s', s + (v_new - coalesce(s, e)), 'e', e + (v_new - coalesce(s, e))));
      v_queue := v_queue || b.id;
    end loop;
  end loop;
  return (select jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'old_start', x.start_date, 'old_due', x.due_date,
      'start', m.value->'s', 'due', m.value->'e') order by x.id <> p_task, m.value->>'s', x.title)
    from jsonb_each(v_moved) m join public.tasks x on x.id = m.key::uuid);
end $$;

-- Saves several moves, all or none: [{id, start, due}]. Also used to undo them.
create function public.reschedule_tasks(p_moves jsonb)
returns integer language plpgsql set search_path = '' as $$
declare n integer;
begin
  if jsonb_typeof(p_moves) <> 'array' or jsonb_array_length(p_moves) not between 1 and 1000 then raise exception 'you can''t edit one of these tasks'; end if;
  update public.tasks t set start_date = m.start, due_date = m.due
  from jsonb_to_recordset(p_moves) m(id uuid, start date, due date) where t.id = m.id;
  get diagnostics n = row_count;
  if n < jsonb_array_length(p_moves) then raise exception 'you can''t edit one of these tasks'; end if;
  return n;
end $$;

-- the plan as it was agreed: one per project, taken again on request
create table public.task_baselines (
  task_id uuid primary key references public.tasks (id) on delete cascade,
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  start_date date, due_date date,
  saved_at timestamptz not null default now()
);
create index on public.task_baselines (org_id);
create index on public.task_baselines (project_id);
alter table public.task_baselines enable row level security;
revoke all on public.task_baselines from anon, authenticated;
grant select, delete on public.task_baselines to authenticated;
grant insert (task_id, org_id, project_id, start_date, due_date) on public.task_baselines to authenticated;
create policy task_baselines_read on public.task_baselines for select to authenticated
  using (org_id in (select public.staff_orgs()) or project_id in (select public.my_project_ids()));
create policy task_baselines_insert on public.task_baselines for insert to authenticated with check (public.can_manage_project(project_id)
  and exists (select 1 from public.tasks t where t.id = task_id and t.org_id = task_baselines.org_id and t.project_id = task_baselines.project_id));
create policy task_baselines_delete on public.task_baselines for delete to authenticated using (public.can_manage_project(project_id));
create function public.save_baseline(p_project uuid)
returns integer language plpgsql set search_path = '' as $$
declare n integer;
begin
  if not public.can_manage_project(p_project) then raise exception 'not allowed'; end if;
  delete from public.task_baselines where project_id = p_project;
  insert into public.task_baselines (task_id, org_id, project_id, start_date, due_date)
  select id, org_id, project_id, start_date, due_date from public.tasks where project_id = p_project and coalesce(start_date, due_date) is not null;
  get diagnostics n = row_count;
  return n;
end $$;

-- ═════════════════════════════════════════════ saved views: a name for an address (view, filters, sort, grouping, columns)
create table public.task_views (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  path text not null check (char_length(path) <= 1500 and path ~ '^/app/(board|work/(list|calendar|timeline))(\?[^#\s]*)?$'),
  shared boolean not null default false,
  created_at timestamptz not null default now()
);
create index on public.task_views (org_id);
create index on public.task_views (owner_id);
create table public.task_view_defaults (
  user_id uuid not null references public.profiles (id) on delete cascade,
  org_id uuid not null references public.organizations (id) on delete cascade,
  view_id uuid not null references public.task_views (id) on delete cascade,
  primary key (user_id, org_id)
);
create index on public.task_view_defaults (org_id);
create index on public.task_view_defaults (view_id);
alter table public.task_views enable row level security;
alter table public.task_view_defaults enable row level security;
revoke all on public.task_views, public.task_view_defaults from anon, authenticated;
grant select, delete on public.task_views to authenticated;
grant insert (org_id, owner_id, name, path, shared), update (name, path, shared) on public.task_views to authenticated;
create policy task_views_read on public.task_views for select to authenticated
  using (org_id in (select public.member_orgs()) and (shared or owner_id = (select auth.uid())));
create policy task_views_insert on public.task_views for insert to authenticated
  with check (owner_id = (select auth.uid()) and public.is_member(org_id) and (not shared or public.is_staff(org_id)));
create policy task_views_update on public.task_views for update to authenticated
  using (owner_id = (select auth.uid()) or (shared and public.is_lead(org_id))) with check (public.is_member(org_id) and (not shared or public.is_staff(org_id)));
create policy task_views_delete on public.task_views for delete to authenticated
  using (owner_id = (select auth.uid()) or (shared and public.is_lead(org_id)));
grant select, insert, delete on public.task_view_defaults to authenticated;
-- the app upserts the row, and ON CONFLICT DO UPDATE needs every column it sends; the policy still pins user_id to the caller
grant update (user_id, org_id, view_id) on public.task_view_defaults to authenticated;
create policy task_view_defaults_all on public.task_view_defaults for all to authenticated using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.task_views v where v.id = view_id and v.org_id = task_view_defaults.org_id));
create trigger audit after insert or update or delete on public.task_views for each row execute function public.audit_row('id');

-- ═════════════════════════════════════════════ project templates
-- body: {"tasks": [{key, parent, title, description, priority, hours, points, start, due (days from the start), roles[], labels[], after[]}], "milestones": [{name, day}]}
create table public.project_templates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  description text not null default '' check (char_length(description) <= 500),
  body jsonb not null,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index on public.project_templates (org_id);
create index on public.project_templates (created_by);
alter table public.project_templates enable row level security;
revoke all on public.project_templates from anon, authenticated;
grant select, delete on public.project_templates to authenticated;
grant insert (org_id, name, description, body, created_by), update (name, description) on public.project_templates to authenticated;
create policy project_templates_read on public.project_templates for select to authenticated using (org_id in (select public.staff_orgs()));
create policy project_templates_insert on public.project_templates for insert to authenticated
  with check (created_by = (select auth.uid()) and public.is_staff(org_id));
create policy project_templates_update on public.project_templates for update to authenticated
  using (created_by = (select auth.uid()) or public.is_lead(org_id)) with check (public.is_staff(org_id));
create policy project_templates_delete on public.project_templates for delete to authenticated
  using (created_by = (select auth.uid()) or public.is_lead(org_id));
create trigger audit after insert or update or delete on public.project_templates for each row execute function public.audit_row('id', 'body');

-- Saves a project as a template. People become roles, named after their job title. Invoker: what the caller sees, under their rights.
create function public.template_save(p_project uuid, p_name text, p_description text default '')
returns uuid language plpgsql set search_path = '' as $$
declare p public.projects; v_base date; v_body jsonb; v_id uuid;
begin
  select * into p from public.projects where id = p_project;
  if p.id is null or not public.is_staff(p.org_id) then raise exception 'not allowed'; end if;
  if (select count(*) from public.tasks where project_id = p.id) > 500 then raise exception 'a template holds 500 tasks at most'; end if;
  select coalesce(p.start_date, min(coalesce(start_date, due_date)), p.created_at::date) into v_base from public.tasks where project_id = p.id;
  with recursive tree as (
    select t.id, 1 as lvl from public.tasks t where t.project_id = p.id and t.parent_id is null
    union all select t.id, x.lvl + 1 from public.tasks t join tree x on t.parent_id = x.id),
  k as (select t.*, row_number() over (order by x.lvl, coalesce(t.start_date, t.due_date), t.rank, t.id) as n from tree x join public.tasks t on t.id = x.id),
  who as (select distinct a.user_id, coalesce(nullif(btrim(f.title), ''), 'Role') as title from public.task_assignees a join k on k.id = a.task_id join public.profiles f on f.id = a.user_id),
  role as (select user_id, title || case when row_number() over w > 1 then ' ' || row_number() over w else '' end as name from who window w as (partition by title order by user_id))
  select jsonb_build_object('tasks', coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'key', k.n::text, 'parent', (select y.n::text from k y where y.id = k.parent_id), 'title', k.title, 'description', nullif(k.description, ''), 'priority', k.priority,
      'hours', k.estimate_hours, 'points', k.estimate_points, 'start', k.start_date - v_base, 'due', k.due_date - v_base,
      'roles', (select jsonb_agg(r.name order by r.name) from public.task_assignees a join role r on r.user_id = a.user_id where a.task_id = k.id),
      'labels', (select jsonb_agg(l.name order by l.name) from public.task_labels tl join public.labels l on l.id = tl.label_id where tl.task_id = k.id),
      'after', (select jsonb_agg(y.n::text order by y.n) from public.task_dependencies d join k y on y.id = d.blocked_by where d.task_id = k.id))) order by k.n), '[]'),
    'milestones', (select coalesce(jsonb_agg(jsonb_build_object('name', m.name, 'day', m.due_date - v_base) order by m.due_date), '[]') from public.milestones m where m.project_id = p.id))
  into v_body from k;
  insert into public.project_templates (org_id, name, description, body, created_by)
  values (p.org_id, btrim(p_name), btrim(coalesce(p_description, '')), v_body, auth.uid()) returning id into v_id;
  return v_id;
end $$;

-- Starts a project: empty, from a saved template (p_template) or from a built-in one the app sends (p_body). p_roles: {"role": "user id"}.
-- A manager's project runs at once; anybody else's goes to the managers for approval, with its tasks ready.
create function public.project_create(p_org uuid, p_title text, p_description text default '', p_start date default null, p_template uuid default null,
  p_body jsonb default null, p_roles jsonb default '{}')
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid(); v_project uuid; v_body jsonb := p_body; v_start date; v_ids jsonb := '{}'; v_id uuid; x jsonb; y text; v_n integer; v_due date; s date; e date;
  v_system text := coalesce(current_setting('pf.system', true), ''); v_staff boolean := public.is_staff(p_org); r record; v_label uuid;
begin
  if not public.is_member(p_org) then raise exception 'not allowed'; end if;
  if char_length(btrim(coalesce(p_title, ''))) < 3 then raise exception 'give the project a name of 3 letters or more'; end if;
  if p_template is not null then
    select body into v_body from public.project_templates where id = p_template and org_id = p_org and v_staff;
    if v_body is null then raise exception 'this template no longer exists'; end if;
  end if;
  v_start := coalesce(p_start, public.org_today(p_org));
  insert into public.projects (org_id, owner_id, title, description) values (p_org, v_me, left(btrim(p_title), 200), left(coalesce(p_description, ''), 20000)) returning id into v_project;

  if v_body is not null then
    if jsonb_typeof(v_body->'tasks') is distinct from 'array' or jsonb_array_length(v_body->'tasks') > 500 or pg_column_size(v_body) > 2000000 then
      raise exception 'this template is not valid';
    end if;
    perform set_config('pf.quiet', 'on', true);
    for x, v_n in select value, ordinality from jsonb_array_elements(v_body->'tasks') with ordinality loop
      if coalesce(btrim(x->>'title'), '') = '' or (x ? 'parent' and not v_ids ? (x->>'parent')) then raise exception 'this template is not valid'; end if;
      s := v_start + case when x->>'start' ~ '^-?\d{1,4}$' then (x->>'start')::int end;
      e := v_start + case when x->>'due' ~ '^-?\d{1,4}$' then (x->>'due')::int end;
      s := s + case extract(isodow from s) when 6 then 2 when 7 then 1 else 0 end; -- nothing starts on a weekend, or ends on one: what follows keeps its place
      e := e - case extract(isodow from e) when 6 then 1 when 7 then 2 else 0 end;
      insert into public.tasks (org_id, project_id, parent_id, title, description, priority, estimate_hours, estimate_points, start_date, due_date, rank, created_by)
      values (p_org, v_project, (v_ids->>(x->>'parent'))::uuid, left(btrim(x->>'title'), 200), left(coalesce(x->>'description', ''), 20000),
        case when x->>'priority' in ('low', 'normal', 'high', 'critical') then (x->>'priority')::public.priority else 'normal' end,
        case when x->>'hours' ~ '^\d{1,4}(\.\d+)?$' then (x->>'hours')::real end, case when x->>'points' ~ '^\d{1,3}$' then (x->>'points')::smallint end,
        case when s is not null then least(s, e) end, case when e is not null then greatest(s, e) end, v_n * 1000, v_me) returning id into v_id;
      if x ? 'key' then v_ids := v_ids || jsonb_build_object(x->>'key', v_id); end if;
      insert into public.task_assignees (task_id, user_id, org_id)
      select distinct v_id, m.user_id, p_org from jsonb_array_elements_text(case when jsonb_typeof(x->'roles') = 'array' then x->'roles' else '[]' end) q(role)
      join public.memberships m on m.org_id = p_org and m.user_id::text = p_roles->>q.role;
      for y in select distinct left(btrim(value), 40) from jsonb_array_elements_text(case when jsonb_typeof(x->'labels') = 'array' then x->'labels' else '[]' end) limit 10 loop
        continue when y = '';
        select id into v_label from public.labels where org_id = p_org and lower(btrim(name)) = lower(y);
        if v_label is null and v_staff then insert into public.labels (org_id, name) values (p_org, y) returning id into v_label; end if;
        if v_label is not null then insert into public.task_labels (task_id, label_id, org_id) values (v_id, v_label, p_org) on conflict do nothing; end if;
      end loop;
    end loop;
    insert into public.task_dependencies (task_id, blocked_by, org_id)
    select distinct (v_ids->>(t.value->>'key'))::uuid, (v_ids->>a.key)::uuid, p_org
    from jsonb_array_elements(v_body->'tasks') t cross join lateral jsonb_array_elements_text(case when jsonb_typeof(t.value->'after') = 'array' then t.value->'after' else '[]' end) a(key)
    where v_ids ? (t.value->>'key') and v_ids ? a.key and a.key <> t.value->>'key';
    insert into public.milestones (org_id, project_id, name, due_date)
    select p_org, v_project, left(btrim(m->>'name'), 120), d + case extract(isodow from d) when 6 then 2 when 7 then 1 else 0 end
    from (select value m, v_start + case when value->>'day' ~ '^-?\d{1,4}$' then (value->>'day')::int end d from jsonb_array_elements(case when jsonb_typeof(v_body->'milestones') = 'array' then v_body->'milestones' else '[]' end)) q
    where coalesce(btrim(m->>'name'), '') <> '' and d is not null limit 50;
    perform set_config('pf.quiet', '', true);
    -- one line per person, not one per task
    for r in select a.user_id, count(*) n from public.task_assignees a join public.tasks t on t.id = a.task_id where t.project_id = v_project and a.user_id <> v_me group by 1 loop
      perform public.notify(p_org, r.user_id, 'task_assigned', 'Assigned to you: ' || left(btrim(p_title), 200) || ' (' || r.n || ')', null, 'project', v_project);
    end loop;
  end if;

  select max(due_date) into v_due from public.tasks where project_id = v_project;
  perform set_config('pf.system', 'on', true);
  update public.projects set start_date = v_start, target_date = greatest(v_due, v_start),
    approver_id = case when public.is_lead(p_org) then v_me end,
    status = case when public.is_lead(p_org) then 'in_progress' else 'in_review' end::public.project_status where id = v_project;
  perform set_config('pf.system', v_system, true);
  return v_project;
end $$;

-- ═════════════════════════════════════════════ who may call what
revoke execute on function public.tasks_family(), public.tasks_family_move(), public.sprint_log(), public.tasks_repeat(), public.copy_task_tree(uuid, uuid, integer, date),
  public.repeat_spawn(uuid), public.check_repeat_size(uuid), public.run_recurring(integer), public.repeat_next(text, integer, smallint[], integer, date) from public, anon, authenticated;
grant execute on function public.run_recurring(integer) to service_role;
revoke execute on function public.set_task_parent(uuid, uuid), public.checklist_to_task(uuid), public.assign_tasks(uuid[], uuid, boolean, boolean),
  public.set_repeat(uuid, text, integer, smallint[], text), public.sprint_start(uuid), public.sprint_close(uuid, uuid), public.plain_text(text), public.task_filter_sql(jsonb),
  public.task_page(uuid, jsonb, text, text, boolean, integer, jsonb), public.reschedule_preview(uuid, date, date), public.reschedule_tasks(jsonb), public.save_baseline(uuid),
  public.template_save(uuid, text, text), public.project_create(uuid, text, text, date, uuid, jsonb, jsonb) from public, anon;
grant execute on function public.set_task_parent(uuid, uuid), public.checklist_to_task(uuid), public.assign_tasks(uuid[], uuid, boolean, boolean),
  public.set_repeat(uuid, text, integer, smallint[], text), public.sprint_start(uuid), public.sprint_close(uuid, uuid), public.plain_text(text), public.task_filter_sql(jsonb),
  public.task_page(uuid, jsonb, text, text, boolean, integer, jsonb), public.reschedule_preview(uuid, date, date), public.reschedule_tasks(jsonb), public.save_baseline(uuid),
  public.template_save(uuid, text, text), public.project_create(uuid, text, text, date, uuid, jsonb, jsonb) to authenticated, service_role;

alter publication supabase_realtime add table public.sprints, public.task_views;
alter table public.sprints replica identity full;
