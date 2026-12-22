-- ProjectFlow AI — work management.
-- Task details (start date, labels, checklists, dependencies, comments with @mentions, activity history),
-- project planning (members, dates, milestones, lifecycle after approval, health) and the portfolio roll-up.
-- @exposes: set_project_status, update_project_plan

-- New values are only referenced from plpgsql bodies or as text, so they can be added in this same transaction.
alter type public.project_status add value if not exists 'on_hold';
alter type public.project_status add value if not exists 'cancelled';

-- ───────────────────────────────────────────── columns
alter table public.projects
  add column start_date date,
  add column target_date date,
  add column health_override text check (health_override in ('on_track', 'at_risk', 'off_track')),
  add column health_note text check (char_length(health_note) <= 500),
  add constraint projects_dates check (start_date is null or target_date is null or target_date >= start_date);
-- written only through update_project_plan / set_project_status (no column grants: projects keep their core grants)

alter table public.tasks
  add column start_date date,
  add constraint tasks_dates check (start_date is null or due_date is null or due_date >= start_date);
grant update (start_date) on public.tasks to authenticated;
create index tasks_open_due_idx on public.tasks (org_id, due_date) where status <> 'done';

-- ───────────────────────────────────────────── tables
create table public.project_members (
  project_id uuid not null references public.projects (id) on delete cascade,
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  added_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index on public.project_members (user_id);
create index on public.project_members (org_id);

create table public.milestones (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  due_date date not null,
  done boolean not null default false,
  done_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.milestones (project_id, due_date);
create index on public.milestones (org_id);

create table public.labels (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  -- a key into the UI's muted palette, so labels stay legible in both themes
  color text not null default 'slate' check (color in ('slate', 'blue', 'teal', 'green', 'amber', 'orange', 'rose', 'violet')),
  created_at timestamptz not null default now()
);
create unique index labels_org_name_key on public.labels (org_id, lower(btrim(name)));

create table public.task_labels (
  task_id uuid not null references public.tasks (id) on delete cascade,
  label_id uuid not null references public.labels (id) on delete cascade,
  org_id uuid not null references public.organizations (id) on delete cascade,
  primary key (task_id, label_id)
);
create index on public.task_labels (label_id);
create index on public.task_labels (org_id);

create table public.task_checklist_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 300),
  done boolean not null default false,
  rank double precision not null default 0,
  created_at timestamptz not null default now()
);
create index on public.task_checklist_items (task_id, rank);
create index on public.task_checklist_items (org_id);

create table public.task_dependencies (
  task_id uuid not null references public.tasks (id) on delete cascade,     -- the blocked task
  blocked_by uuid not null references public.tasks (id) on delete cascade,  -- must finish first
  org_id uuid not null references public.organizations (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (task_id, blocked_by),
  check (task_id <> blocked_by)
);
create index on public.task_dependencies (blocked_by);
create index on public.task_dependencies (org_id);

create table public.task_comments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 10000),
  mentions uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  edited_at timestamptz
);
create index on public.task_comments (task_id, created_at);
create index on public.task_comments (author_id);
create index on public.task_comments (org_id);

create table public.task_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  task_id uuid not null references public.tasks (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete set null,
  kind text not null,
  data jsonb not null default '{}',
  created_at timestamptz not null default clock_timestamp(), -- statement time would tie events written together
  seq bigint generated always as identity -- tie-breaker: history is read in write order
);
create index on public.task_events (task_id, seq);
create index on public.task_events (org_id);
create index on public.task_events (actor_id);

-- ───────────────────────────────────────────── permission helpers (security invoker: RLS scopes them)
create or replace function public.can_edit_task(p_task uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.tasks t where t.id = p_task
                 and (public.is_staff(t.org_id) or t.created_by = (select auth.uid())));
$$;

create or replace function public.can_manage_project(p_project uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.projects p where p.id = p_project and (
    p.owner_id = (select auth.uid()) or public.is_lead(p.org_id)
    or exists (select 1 from public.project_members m
               where m.project_id = p.id and m.user_id = (select auth.uid()) and m.role = 'owner')));
$$;

-- Same-org check used by the policies below (the row's org must be the task's org).
create or replace function public.task_in_org(p_task uuid, p_org uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.tasks t where t.id = p_task and t.org_id = p_org);
$$;

-- ───────────────────────────────────────────── RLS
alter table public.project_members enable row level security;
alter table public.milestones enable row level security;
alter table public.labels enable row level security;
alter table public.task_labels enable row level security;
alter table public.task_checklist_items enable row level security;
alter table public.task_dependencies enable row level security;
alter table public.task_comments enable row level security;
alter table public.task_events enable row level security;

create policy project_members_read on public.project_members for select to authenticated using (public.is_member(org_id));
create policy project_members_insert on public.project_members for insert to authenticated with check (
  public.can_manage_project(project_id)
  and exists (select 1 from public.projects p where p.id = project_id and p.org_id = project_members.org_id)
  and exists (select 1 from public.memberships m where m.org_id = project_members.org_id and m.user_id = project_members.user_id));
create policy project_members_update on public.project_members for update to authenticated
  using (public.can_manage_project(project_id)) with check (public.can_manage_project(project_id));
create policy project_members_delete on public.project_members for delete to authenticated using (public.can_manage_project(project_id));
revoke update on public.project_members from anon, authenticated;
grant update (role) on public.project_members to authenticated;

create policy milestones_read on public.milestones for select to authenticated using (public.is_member(org_id));
create policy milestones_insert on public.milestones for insert to authenticated with check (
  public.can_manage_project(project_id)
  and exists (select 1 from public.projects p where p.id = project_id and p.org_id = milestones.org_id));
create policy milestones_update on public.milestones for update to authenticated
  using (public.can_manage_project(project_id)) with check (public.can_manage_project(project_id));
create policy milestones_delete on public.milestones for delete to authenticated using (public.can_manage_project(project_id));
revoke insert, update on public.milestones from anon, authenticated;
grant insert (org_id, project_id, name, due_date, done) on public.milestones to authenticated;
grant update (name, due_date, done) on public.milestones to authenticated;

create policy labels_read on public.labels for select to authenticated using (public.is_member(org_id));
create policy labels_insert on public.labels for insert to authenticated with check (public.is_staff(org_id));
create policy labels_update on public.labels for update to authenticated using (public.is_staff(org_id)) with check (public.is_staff(org_id));
create policy labels_delete on public.labels for delete to authenticated using (public.is_staff(org_id));
revoke update on public.labels from anon, authenticated;
grant update (name, color) on public.labels to authenticated;

create policy task_labels_read on public.task_labels for select to authenticated using (exists (select 1 from public.tasks t where t.id = task_id));
create policy task_labels_insert on public.task_labels for insert to authenticated with check (
  public.can_edit_task(task_id) and public.task_in_org(task_id, org_id)
  and exists (select 1 from public.labels l where l.id = label_id and l.org_id = task_labels.org_id));
create policy task_labels_delete on public.task_labels for delete to authenticated using (public.can_edit_task(task_id));
revoke update on public.task_labels from anon, authenticated;

create policy checklist_read on public.task_checklist_items for select to authenticated using (exists (select 1 from public.tasks t where t.id = task_id));
create policy checklist_insert on public.task_checklist_items for insert to authenticated
  with check (public.can_edit_task(task_id) and public.task_in_org(task_id, org_id));
create policy checklist_update on public.task_checklist_items for update to authenticated
  using (public.can_edit_task(task_id)) with check (public.can_edit_task(task_id));
create policy checklist_delete on public.task_checklist_items for delete to authenticated using (public.can_edit_task(task_id));
revoke update on public.task_checklist_items from anon, authenticated;
grant update (title, done, rank) on public.task_checklist_items to authenticated;

create policy dependencies_read on public.task_dependencies for select to authenticated using (exists (select 1 from public.tasks t where t.id = task_id));
create policy dependencies_insert on public.task_dependencies for insert to authenticated with check (
  public.can_edit_task(task_id) and public.task_in_org(task_id, org_id) and public.task_in_org(blocked_by, org_id));
create policy dependencies_delete on public.task_dependencies for delete to authenticated using (public.can_edit_task(task_id));
revoke update on public.task_dependencies from anon, authenticated;

create policy task_comments_read on public.task_comments for select to authenticated using (exists (select 1 from public.tasks t where t.id = task_id));
create policy task_comments_insert on public.task_comments for insert to authenticated with check (
  author_id = (select auth.uid()) and public.is_member(org_id) and public.task_in_org(task_id, org_id)
  and exists (select 1 from public.tasks t where t.id = task_id));
create policy task_comments_update on public.task_comments for update to authenticated
  using (author_id = (select auth.uid())) with check (author_id = (select auth.uid()));
create policy task_comments_delete on public.task_comments for delete to authenticated
  using (author_id = (select auth.uid()) or public.is_lead(org_id));
revoke insert, update on public.task_comments from anon, authenticated;
grant insert (org_id, task_id, author_id, body, mentions) on public.task_comments to authenticated;
grant update (body) on public.task_comments to authenticated;

create policy task_events_read on public.task_events for select to authenticated using (exists (select 1 from public.tasks t where t.id = task_id));
revoke insert, update, delete on public.task_events from anon, authenticated;

-- Staff (and project members) add tasks to running projects; requesters still only to projects they own.
drop policy tasks_insert on public.tasks;
create policy tasks_insert on public.tasks for insert to authenticated with check (
  public.is_member(org_id) and created_by = (select auth.uid())
  and (project_id is null or exists (
    select 1 from public.projects p where p.id = project_id and p.org_id = tasks.org_id and (
      public.can_manage_project(p.id)
      or (p.status::text in ('approved', 'in_progress', 'on_hold') and (
        public.is_staff(p.org_id)
        or exists (select 1 from public.project_members m where m.project_id = p.id and m.user_id = (select auth.uid()))))))));

-- ───────────────────────────────────────────── activity history (written by triggers only)
create or replace function public.log_task_event(p_task uuid, p_kind text, p_data jsonb)
returns void language sql security definer set search_path = '' as $$
  -- no row when the task itself is being deleted (cascades), so nothing is logged then
  insert into public.task_events (org_id, task_id, actor_id, kind, data)
  select t.org_id, t.id, (select auth.uid()), p_kind, coalesce(p_data, '{}'::jsonb) from public.tasks t where t.id = p_task;
$$;

create or replace function public.tasks_log_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.log_task_event(new.id, 'created', jsonb_build_object('title', new.title));
  return null;
end $$;
create trigger tasks_log_ai after insert on public.tasks for each row execute function public.tasks_log_insert();

create or replace function public.tasks_log_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare f text; o jsonb := to_jsonb(old); n jsonb := to_jsonb(new);
begin
  foreach f in array array['title', 'status', 'priority', 'start_date', 'due_date', 'estimate_hours', 'project_id'] loop
    if o->f is distinct from n->f then
      perform public.log_task_event(new.id, 'updated', jsonb_build_object('field', f, 'from', o->f, 'to', n->f));
    end if;
  end loop;
  if new.description is distinct from old.description then
    perform public.log_task_event(new.id, 'updated', jsonb_build_object('field', 'description'));
  end if;
  return null;
end $$;
create trigger tasks_log_au after update on public.tasks for each row execute function public.tasks_log_update();

create or replace function public.task_assignees_log()
returns trigger language plpgsql security definer set search_path = '' as $$
declare t public.tasks;
begin
  if tg_op = 'INSERT' then
    perform public.log_task_event(new.task_id, 'assigned', jsonb_build_object('user_id', new.user_id));
    select * into t from public.tasks where id = new.task_id;
    if auth.uid() is not null and new.user_id <> auth.uid() then
      perform public.notify(t.org_id, new.user_id, 'task_assigned', 'Assigned to you: ' || t.title, null, 'task', t.id);
    end if;
  else
    perform public.log_task_event(old.task_id, 'unassigned', jsonb_build_object('user_id', old.user_id));
  end if;
  return null;
end $$;
create trigger task_assignees_log after insert or delete on public.task_assignees for each row execute function public.task_assignees_log();

create or replace function public.task_labels_log()
returns trigger language plpgsql security definer set search_path = '' as $$
declare r public.task_labels := case when tg_op = 'INSERT' then new else old end;
begin
  perform public.log_task_event(r.task_id, case when tg_op = 'INSERT' then 'labeled' else 'unlabeled' end,
    jsonb_build_object('label', (select name from public.labels where id = r.label_id)));
  return null;
end $$;
create trigger task_labels_log after insert or delete on public.task_labels for each row execute function public.task_labels_log();

-- dependencies: same org, no cycles (serialised per org so two concurrent links can't close a loop)
create or replace function public.task_dependencies_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('pf.deps.' || new.org_id::text));
  if exists (
    with recursive up(id) as (
      select new.blocked_by
      union
      select d.blocked_by from public.task_dependencies d join up on d.task_id = up.id
    )
    select 1 from up where id = new.task_id
  ) then
    raise exception 'this dependency would create a cycle';
  end if;
  return new;
end $$;
create trigger task_dependencies_bi before insert on public.task_dependencies for each row execute function public.task_dependencies_guard();

create or replace function public.task_dependencies_log()
returns trigger language plpgsql security definer set search_path = '' as $$
declare r public.task_dependencies := case when tg_op = 'INSERT' then new else old end;
begin
  perform public.log_task_event(r.task_id, case when tg_op = 'INSERT' then 'blocked_by_added' else 'blocked_by_removed' end,
    jsonb_build_object('task_id', r.blocked_by, 'title', (select title from public.tasks where id = r.blocked_by)));
  return null;
end $$;
create trigger task_dependencies_log after insert or delete on public.task_dependencies for each row execute function public.task_dependencies_log();

-- comments: history entry, edit stamp, and a notification for every @mentioned member who can open the task
create or replace function public.task_comments_after_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare r record; t public.tasks; v_author text;
begin
  perform public.log_task_event(new.task_id, 'commented', jsonb_build_object('comment_id', new.id));
  select * into t from public.tasks where id = new.task_id;
  select full_name into v_author from public.profiles where id = new.author_id;
  for r in
    select distinct u.id as user_id from unnest(new.mentions) u(id)
    where u.id <> new.author_id and public.task_visible_to(t.org_id, t.id, t.project_id, t.created_by, u.id) -- defined below
  loop
    perform public.notify(new.org_id, r.user_id, 'task_mention', coalesce(v_author, 'Someone') || ' mentioned you on ' || t.title,
      left(new.body, 140), 'task', new.task_id);
  end loop;
  return null;
end $$;
create trigger task_comments_ai after insert on public.task_comments for each row execute function public.task_comments_after_insert();

create or replace function public.task_comments_before_update()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.body is distinct from old.body then new.edited_at := now(); end if;
  return new;
end $$;
create trigger task_comments_bu before update on public.task_comments for each row execute function public.task_comments_before_update();

create or replace function public.milestones_before_write()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.done_at := case when not new.done then null
                      when tg_op = 'UPDATE' and old.done then old.done_at
                      else now() end;
  return new;
end $$;
create trigger milestones_biu before insert or update on public.milestones for each row execute function public.milestones_before_write();

-- ───────────────────────────────────────────── project lifecycle & planning
-- After approval: in_progress ⇄ on_hold → done (reopenable); approved/in_progress/on_hold → cancelled.
create or replace function public.set_project_status(p_project uuid, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
declare p public.projects; v_prev text := coalesce(current_setting('pf.system', true), '');
begin
  select * into p from public.projects where id = p_project for update;
  if p.id is null or not public.can_manage_project(p.id) then raise exception 'not allowed'; end if;
  if (p.status::text, p_status) not in (
    ('approved', 'in_progress'), ('in_progress', 'on_hold'), ('on_hold', 'in_progress'), ('in_progress', 'done'),
    ('on_hold', 'done'), ('done', 'in_progress'), ('approved', 'cancelled'), ('in_progress', 'cancelled'), ('on_hold', 'cancelled')
  ) then
    raise exception 'this status change is not allowed';
  end if;
  perform set_config('pf.system', 'on', true);
  update public.projects set status = p_status::public.project_status where id = p.id;
  perform set_config('pf.system', v_prev, true);
  if p.owner_id is distinct from auth.uid() then
    perform public.notify(p.org_id, p.owner_id, 'project_status', 'Project ' || replace(p_status, '_', ' ') || ': ' || p.title, null, 'project', p.id);
  end if;
end $$;

create or replace function public.update_project_plan(p_project uuid, p_start date, p_target date, p_health text, p_health_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_prev text := coalesce(current_setting('pf.system', true), '');
begin
  if not public.can_manage_project(p_project) then raise exception 'not allowed'; end if;
  perform set_config('pf.system', 'on', true);
  update public.projects
     set start_date = p_start, target_date = p_target,
         health_override = nullif(p_health, ''), health_note = nullif(btrim(coalesce(p_health_note, '')), '')
   where id = p_project;
  perform set_config('pf.system', v_prev, true);
end $$;

-- Health from the facts: overdue tasks, slipped milestones, a target date in sight with work left.
create or replace function public.work_health(p_overdue integer, p_open integer, p_slipped integer, p_target date, p_progress numeric, p_today date default current_date)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_slipped >= 2 or (p_target < p_today and p_open > 0) or (p_overdue >= 2 and p_overdue * 4 >= p_open) then 'off_track'
    when p_overdue >= 1 or p_slipped >= 1 or (p_target <= p_today + 7 and p_open > 0 and p_progress < 0.8) then 'at_risk'
    else 'on_track'
  end;
$$;

-- One row per visible project (security invoker: RLS decides what the caller sees).
create or replace function public.project_overview(p_org uuid)
returns table (
  project_id uuid, total_tasks integer, done_tasks integer, overdue_tasks integer, planned_hours real, estimate_hours real,
  milestones integer, milestones_done integer, slipped_milestones integer, next_milestone text, next_milestone_date date,
  health_auto text, health text
) language sql stable set search_path = '' as $$
  select x.id, x.total, x.done, x.overdue, x.planned, x.estimate, x.ms, x.ms_done, x.slipped, x.next_name, x.next_date,
         x.auto, case when x.active then coalesce(x.health_override, x.auto) end
  from (
    select p.id, p.health_override, tk.total, tk.done, tk.overdue, tk.planned, ms.ms, ms.ms_done, ms.slipped,
           nm.name as next_name, nm.due_date as next_date,
           p.status::text in ('approved', 'in_progress', 'on_hold') as active,
           (select coalesce(sum((e->>'estimate_hours')::real), 0)::real
              from jsonb_array_elements(case when jsonb_typeof(p.ai_analysis->'tasks') = 'array' then p.ai_analysis->'tasks' else '[]'::jsonb end) e
             where jsonb_typeof(e->'estimate_hours') = 'number') as estimate,
           case when p.status::text in ('approved', 'in_progress', 'on_hold')
                then public.work_health(tk.overdue, tk.total - tk.done, ms.slipped, p.target_date,
                                        case when tk.total > 0 then tk.done::numeric / tk.total else 0 end) end as auto
    from public.projects p
    cross join lateral (
      select count(*)::int total, count(*) filter (where t.status = 'done')::int done,
             count(*) filter (where t.status <> 'done' and t.due_date < current_date)::int overdue,
             coalesce(sum(t.estimate_hours), 0)::real planned
      from public.tasks t where t.project_id = p.id) tk
    cross join lateral (
      select count(*)::int ms, count(*) filter (where m.done)::int ms_done,
             count(*) filter (where not m.done and m.due_date < current_date)::int slipped
      from public.milestones m where m.project_id = p.id) ms
    left join lateral (
      select m.name, m.due_date from public.milestones m where m.project_id = p.id and not m.done order by m.due_date limit 1) nm on true
    where p.org_id = p_org
  ) x;
$$;

-- ───────────────────────────────────────────── function privileges
revoke execute on function
  public.log_task_event(uuid, text, jsonb), public.tasks_log_insert(), public.tasks_log_update(), public.task_assignees_log(),
  public.task_labels_log(), public.task_dependencies_guard(), public.task_dependencies_log(), public.task_comments_after_insert(),
  public.task_comments_before_update(), public.milestones_before_write()
  from public, anon, authenticated;
revoke execute on function
  public.can_edit_task(uuid), public.can_manage_project(uuid), public.task_in_org(uuid, uuid),
  public.set_project_status(uuid, text), public.update_project_plan(uuid, date, date, text, text),
  public.work_health(integer, integer, integer, date, numeric, date), public.project_overview(uuid)
  from public, anon;
grant execute on function
  public.can_edit_task(uuid), public.can_manage_project(uuid), public.task_in_org(uuid, uuid),
  public.set_project_status(uuid, text), public.update_project_plan(uuid, date, date, text, text),
  public.work_health(integer, integer, integer, date, numeric, date), public.project_overview(uuid)
  to authenticated, service_role;

-- ───────────────────────────────────────────── realtime
alter publication supabase_realtime add table public.task_assignees, public.task_labels, public.task_checklist_items,
  public.task_dependencies, public.task_comments, public.task_events, public.labels, public.milestones, public.project_members;
-- deletes carry the filter columns (task_id, project_id) so filtered subscriptions see them
alter table public.task_assignees replica identity full;
alter table public.task_labels replica identity full;
alter table public.task_checklist_items replica identity full;
alter table public.task_dependencies replica identity full;
alter table public.task_comments replica identity full;
alter table public.milestones replica identity full;
alter table public.project_members replica identity full;

-- ═════════════════════════════════════════════ wave 2 (client review)
-- Requesters see only the tasks that concern them, tasks can move between projects, checklist history,
-- stable history order, audit of project status changes and deletions, logged hours per project.
-- @exposes: task_visible, set_task_project, project_logged_minutes

-- Staff see every task of the org. A requester sees a task they created, are assigned to,
-- or that belongs to a project they own or are a member of. (Security definer: no RLS recursion via task_assignees.)
create or replace function public.task_visible_to(p_org uuid, p_task uuid, p_project uuid, p_creator uuid, p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m where m.org_id = p_org and m.user_id = p_user and (
    m.role <> 'requester' or p_creator = p_user
    or exists (select 1 from public.task_assignees a where a.task_id = p_task and a.user_id = p_user)
    or (p_project is not null and exists (select 1 from public.projects p where p.id = p_project and (
          p.owner_id = p_user or exists (select 1 from public.project_members pm where pm.project_id = p_project and pm.user_id = p_user))))));
$$;
create or replace function public.task_visible(p_org uuid, p_task uuid, p_project uuid, p_creator uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.task_visible_to(p_org, p_task, p_project, p_creator, (select auth.uid()));
$$;

drop policy if exists tasks_read on public.tasks;
create policy tasks_read on public.tasks for select to authenticated using (public.task_visible(org_id, id, project_id, created_by));
-- ───────────── moving tasks between projects (project_id has no column grant: only through here)
create or replace function public.can_add_to_project(p_project uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.projects p where p.id = p_project and (
    public.can_manage_project(p.id)
    or (p.status::text in ('approved', 'in_progress', 'on_hold') and (
      public.is_staff(p.org_id)
      or exists (select 1 from public.project_members m where m.project_id = p.id and m.user_id = (select auth.uid()))))));
$$;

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
  update public.tasks set project_id = p_project where id = any (p_tasks) and project_id is distinct from p_project;
  get diagnostics n = row_count;
  return n;
end $$;

-- ───────────── history: checklist changes
create or replace function public.checklist_log()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform public.log_task_event(new.task_id, 'checklist_added', jsonb_build_object('title', new.title));
  elsif tg_op = 'DELETE' then
    perform public.log_task_event(old.task_id, 'checklist_removed', jsonb_build_object('title', old.title));
  else
    if new.done is distinct from old.done then
      perform public.log_task_event(new.task_id, case when new.done then 'checklist_checked' else 'checklist_unchecked' end, jsonb_build_object('title', new.title));
    end if;
    if new.title is distinct from old.title then
      perform public.log_task_event(new.task_id, 'checklist_renamed', jsonb_build_object('from', old.title, 'to', new.title));
    end if;
  end if;
  return null;
end $$;
drop trigger if exists checklist_log on public.task_checklist_items;
create trigger checklist_log after insert or update of done, title or delete on public.task_checklist_items
  for each row execute function public.checklist_log();

-- ───────────── audit (admin's audit_log and audit_row): project status changes, project and task deletions
drop trigger if exists audit_status on public.projects;
create trigger audit_status after update of status on public.projects for each row when (old.status is distinct from new.status)
  execute function public.audit_row('id', 'ai_analysis', 'description', 'updated_at');
drop trigger if exists audit_delete on public.projects;
create trigger audit_delete after delete on public.projects for each row execute function public.audit_row('id', 'ai_analysis');
drop trigger if exists audit_delete on public.tasks;
create trigger audit_delete after delete on public.tasks for each row execute function public.audit_row('id');

-- ───────────── logged hours per project: totals only (time_entries rows stay private to their author and leads)
-- plpgsql so the body is resolved at call time: the time feature's table is created by a later migration.
create or replace function public.project_logged_minutes(p_org uuid)
returns table (project_id uuid, minutes bigint) language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_member(p_org) then return; end if;
  return query
    select t.project_id, coalesce(sum(e.minutes), 0)::bigint
    from public.time_entries e join public.tasks t on t.id = e.task_id
    where e.org_id = p_org and t.project_id is not null and e.minutes is not null
    group by t.project_id;
end $$;

revoke execute on function public.task_visible_to(uuid, uuid, uuid, uuid, uuid), public.checklist_log() from public, anon, authenticated;
revoke execute on function public.task_visible(uuid, uuid, uuid, uuid), public.can_add_to_project(uuid),
  public.set_task_project(uuid[], uuid), public.project_logged_minutes(uuid) from public, anon;
grant execute on function public.task_visible(uuid, uuid, uuid, uuid), public.can_add_to_project(uuid),
  public.set_task_project(uuid[], uuid), public.project_logged_minutes(uuid) to authenticated, service_role;
