-- Time tracking, weekly timesheets, leave and capacity.
-- Rules live here: one running timer per person, entries private to their author and the org's leads,
-- a submitted or approved week is read-only, approved leave drives availability (and so routing).
-- Only staff log time or request leave: requesters are the people being served, not a resource to plan.
-- A timer runs at most 10 hours: it is stopped there (by whoever stops it, or a sweep every 5 minutes), flagged
-- `auto_stopped` and its owner notified. Longer days are logged by hand. Org settings (time zone, work days and
-- hours, from the admin migration) define "today" and capacity.

-- @exposes: submit_timesheet, withdraw_timesheet, decide_timesheet, decide_leave, cancel_leave, team_absences, item_time_totals, approved_leave_days

create type public.timesheet_status as enum ('draft', 'submitted', 'approved', 'rejected');
create type public.leave_type as enum ('vacation', 'sick', 'personal', 'other');
create type public.leave_status as enum ('pending', 'approved', 'rejected', 'cancelled');

-- ───────────────────────────────────────────── time entries
-- Time that isn't a task or a ticket (meetings, training, internal admin…): leads manage the list.
create table public.time_categories (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 60),
  billable boolean not null default false, -- the default for new entries in this category
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, name)
);

-- Contracted working time: the org's hours per working day (opening hours are not working time), with an optional
-- per-person override (part time). Leads set both; capacity, targets and leave all use them.
alter table public.organizations add column daily_hours numeric(4, 2) not null default 8 check (daily_hours > 0 and daily_hours <= 24);
alter table public.memberships add column daily_hours numeric(4, 2) check (daily_hours > 0 and daily_hours <= 24);
grant update (daily_hours) on public.organizations to authenticated;  -- org_update policy: leads
grant update (daily_hours) on public.memberships to authenticated;    -- membership_lead_update policy: leads

-- Public holidays: not working days for targets, capacity and leave counts.
create table public.holidays (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  day date not null,
  name text not null check (char_length(btrim(name)) between 2 and 80),
  unique (org_id, day)
);
alter table public.holidays enable row level security;
create policy holidays_read on public.holidays for select to authenticated using (public.is_member(org_id));
create policy holidays_insert on public.holidays for insert to authenticated with check (public.is_lead(org_id));
create policy holidays_update on public.holidays for update to authenticated using (public.is_lead(org_id)) with check (public.is_lead(org_id));
create policy holidays_delete on public.holidays for delete to authenticated using (public.is_lead(org_id));
revoke insert, update on public.holidays from anon, authenticated;
grant insert (org_id, day, name) on public.holidays to authenticated;
grant update (day, name) on public.holidays to authenticated;
revoke all on public.holidays from anon;

/** The org's own calendar day (its time zone), for "today" rules. */
create or replace function public.org_today(p_org uuid)
returns date language sql stable set search_path = '' as $$
  select coalesce((select (now() at time zone o.timezone)::date from public.organizations o where o.id = p_org), current_date);
$$;
revoke execute on function public.org_today(uuid) from public, anon;
grant execute on function public.org_today(uuid) to authenticated, service_role;

create table public.time_entries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  task_id uuid references public.tasks (id) on delete cascade,
  ticket_id uuid references public.tickets (id) on delete cascade,
  category_id uuid references public.time_categories (id), -- a used category is deactivated, never deleted
  work_date date not null default current_date, -- the author's local day, sent by the client: the week it counts in
  started_at timestamptz not null default now(),
  ended_at timestamptz, -- null = the timer is running
  minutes integer check (minutes between 0 and 1440),
  note text not null default '' check (char_length(note) <= 500),
  billable boolean not null default true,
  auto_stopped boolean not null default false, -- the timer hit the 10-hour cap: worth a look by its owner
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (num_nonnulls(task_id, ticket_id, category_id) = 1),
  check (ended_at is null or ended_at >= started_at),
  check ((ended_at is null) = (minutes is null))
);
-- the single running timer, enforced by the database rather than the UI
create unique index time_entries_one_running on public.time_entries (user_id) where ended_at is null;
create index on public.time_entries (org_id, work_date);
create index on public.time_entries (user_id, work_date);
create index on public.time_entries (task_id);
create index on public.time_entries (ticket_id);
create index on public.time_entries (category_id);

create table public.timesheet_weeks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  week_start date not null check (extract(isodow from week_start) = 1),
  status public.timesheet_status not null default 'draft',
  submitted_at timestamptz,
  decided_by uuid references public.profiles (id),
  decided_at timestamptz,
  comment text check (char_length(comment) <= 1000),
  unique (org_id, user_id, week_start)
);
create index on public.timesheet_weeks (user_id);
create index on public.timesheet_weeks (decided_by);
create index on public.timesheet_weeks (org_id, week_start, status);

-- ───────────────────────────────────────────── leave
create table public.leave_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  type public.leave_type not null default 'vacation',
  starts_on date not null,
  ends_on date not null,
  half_start boolean not null default false, -- first day starts at midday
  half_end boolean not null default false,   -- last day ends at midday
  note text not null default '' check (char_length(note) <= 500),
  status public.leave_status not null default 'pending',
  decided_by uuid references public.profiles (id),
  decided_at timestamptz,
  decision_comment text check (char_length(decision_comment) <= 1000),
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on and ends_on - starts_on <= 366),
  check (not (starts_on = ends_on and half_start and half_end))
);
create index on public.leave_requests (user_id, starts_on);
create index on public.leave_requests (org_id, starts_on, ends_on);
create index on public.leave_requests (decided_by);

-- who was put on leave by a leave request, and what they were before, so the end of leave restores it
create table public.leave_availability_marks (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  previous public.availability not null,
  primary key (org_id, user_id)
);
create index on public.leave_availability_marks (user_id);

-- ───────────────────────────────────────────── entry rules
create or replace function public.time_week_locked(p_org uuid, p_user uuid, p_day date)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.timesheet_weeks w
                 where w.org_id = p_org and w.user_id = p_user and w.week_start = date_trunc('week', p_day)::date
                   and w.status in ('submitted', 'approved'));
$$;
revoke execute on function public.time_week_locked(uuid, uuid, date) from public, anon, authenticated;

create or replace function public.time_entries_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    -- cascades (a deleted task, ticket or person) still go through; only direct deletes respect the lock
    if pg_trigger_depth() = 1 and public.time_week_locked(old.org_id, old.user_id, old.work_date) then
      raise exception 'This week is submitted or approved and can no longer change';
    end if;
    return old;
  end if;
  -- a submitted or approved week is frozen, for the old and the new day alike
  if public.time_week_locked(new.org_id, new.user_id, new.work_date)
     or (tg_op = 'UPDATE' and public.time_week_locked(old.org_id, old.user_id, old.work_date)) then
    raise exception 'This week is submitted or approved and can no longer change';
  end if;
  -- the item must belong to the entry's org (and a new entry can't use a retired category)
  if new.task_id is not null and not exists (select 1 from public.tasks x where x.id = new.task_id and x.org_id = new.org_id)
     or new.ticket_id is not null and not exists (select 1 from public.tickets x where x.id = new.ticket_id and x.org_id = new.org_id)
     or new.category_id is not null and not exists (select 1 from public.time_categories x where x.id = new.category_id and x.org_id = new.org_id
                                                    and (x.is_active or tg_op = 'UPDATE')) then
    raise exception 'That item is not in this organisation';
  end if;
  -- minutes and the time range stay consistent: a stopped or moved end recomputes minutes, a typed duration moves the end
  if new.ended_at is not null and (
       (tg_op = 'INSERT' and new.minutes is null)
       or (tg_op = 'UPDATE' and new.ended_at is distinct from old.ended_at and new.minutes is not distinct from old.minutes)) then
    if new.ended_at > new.started_at + interval '10 hours' then -- the timer cap
      new.ended_at := new.started_at + interval '10 hours';
      new.auto_stopped := true;
    end if;
    new.minutes := round(extract(epoch from new.ended_at - new.started_at) / 60)::integer;
  elsif new.minutes is not null then
    new.ended_at := new.started_at + make_interval(mins => new.minutes);
    if tg_op = 'UPDATE' and new.minutes is distinct from old.minutes then new.auto_stopped := false; end if; -- reviewed by its owner
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke execute on function public.time_entries_guard() from public, anon, authenticated;
create trigger time_entries_guard before insert or update or delete on public.time_entries
  for each row execute function public.time_entries_guard();

alter table public.time_entries enable row level security;
alter table public.timesheet_weeks enable row level security;
alter table public.leave_requests enable row level security;
alter table public.leave_availability_marks enable row level security; -- internal: no policy, no grants
alter table public.time_categories enable row level security;

create policy categories_read on public.time_categories for select to authenticated using (public.is_member(org_id));
create policy categories_insert on public.time_categories for insert to authenticated with check (public.is_lead(org_id));
create policy categories_update on public.time_categories for update to authenticated
  using (public.is_lead(org_id)) with check (public.is_lead(org_id));
create policy categories_delete on public.time_categories for delete to authenticated using (public.is_lead(org_id));
revoke insert, update on public.time_categories from anon, authenticated;
grant insert (org_id, name, billable, is_active) on public.time_categories to authenticated;
grant update (name, billable, is_active) on public.time_categories to authenticated;
revoke all on public.time_categories from anon;

create policy time_read on public.time_entries for select to authenticated
  using (user_id = (select auth.uid()) or public.is_lead(org_id));
create policy time_insert on public.time_entries for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_staff(org_id));
create policy time_update on public.time_entries for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and public.is_staff(org_id));
create policy time_delete on public.time_entries for delete to authenticated using (user_id = (select auth.uid()));
revoke insert, update on public.time_entries from anon, authenticated;
grant insert (org_id, user_id, task_id, ticket_id, category_id, work_date, started_at, ended_at, minutes, note, billable) on public.time_entries to authenticated;
grant update (work_date, started_at, ended_at, minutes, note, billable) on public.time_entries to authenticated;
revoke all on public.time_entries from anon;

create policy weeks_read on public.timesheet_weeks for select to authenticated
  using (user_id = (select auth.uid()) or public.is_lead(org_id));
revoke insert, update, delete on public.timesheet_weeks from anon, authenticated; -- through the RPCs below

create policy leave_read on public.leave_requests for select to authenticated
  using (user_id = (select auth.uid()) or public.is_lead(org_id));
create policy leave_insert on public.leave_requests for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_staff(org_id));
revoke insert, update, delete on public.leave_requests from anon, authenticated;
grant insert (org_id, user_id, type, starts_on, ends_on, half_start, half_end, note) on public.leave_requests to authenticated;

revoke all on public.leave_availability_marks from anon, authenticated;

-- ───────────────────────────────────────────── timers (invoker: RLS applies)
-- Starts a timer at the server's clock on exactly one task, ticket or category, stopping any timer already running,
-- so a double click or a second tab can't fork time.
create or replace function public.start_timer(p_org uuid, p_task uuid default null, p_ticket uuid default null, p_category uuid default null,
  p_day date default current_date, p_note text default '', p_billable boolean default true)
returns public.time_entries language plpgsql set search_path = '' as $$
declare r public.time_entries;
begin
  perform public.stop_timer();
  insert into public.time_entries (org_id, user_id, task_id, ticket_id, category_id, work_date, note, billable)
  values (p_org, auth.uid(), p_task, p_ticket, p_category, p_day, coalesce(p_note, ''), coalesce(p_billable, true)) returning * into r;
  return r;
end $$;

-- Stops my running timer; under a minute is discarded (returns null) rather than logged as zero.
create or replace function public.stop_timer()
returns public.time_entries language plpgsql set search_path = '' as $$
declare r public.time_entries;
begin
  update public.time_entries set ended_at = now()
  where user_id = auth.uid() and ended_at is null returning * into r;
  if r.id is not null and r.minutes < 1 then
    delete from public.time_entries where id = r.id;
    return null;
  end if;
  return r;
end $$;

-- Timesheet cell: make my total on one item and day equal p_minutes, keeping existing entries (and their notes) where possible.
create or replace function public.set_time_cell(p_org uuid, p_day date, p_minutes integer, p_task uuid default null, p_ticket uuid default null,
  p_category uuid default null, p_billable boolean default true)
returns void language plpgsql set search_path = '' as $$
declare v_total integer; v_delta integer; r record;
begin
  if p_minutes < 0 or p_minutes > 1440 then raise exception 'A day holds at most 24 hours'; end if;
  if exists (select 1 from public.time_entries where user_id = auth.uid() and ended_at is null and work_date = p_day
             and task_id is not distinct from p_task and ticket_id is not distinct from p_ticket and category_id is not distinct from p_category) then
    raise exception 'Stop the running timer before editing this day';
  end if;
  select coalesce(sum(minutes), 0) into v_total from public.time_entries
  where user_id = auth.uid() and org_id = p_org and work_date = p_day
    and task_id is not distinct from p_task and ticket_id is not distinct from p_ticket and category_id is not distinct from p_category;
  v_delta := p_minutes - v_total;
  if v_delta > 0 then
    insert into public.time_entries (org_id, user_id, task_id, ticket_id, category_id, work_date, started_at, minutes, billable)
    values (p_org, auth.uid(), p_task, p_ticket, p_category, p_day, p_day + time '09:00', v_delta, coalesce(p_billable, true));
  elsif v_delta < 0 then
    -- trim the newest entries first
    for r in select id, minutes from public.time_entries
             where user_id = auth.uid() and org_id = p_org and work_date = p_day
               and task_id is not distinct from p_task and ticket_id is not distinct from p_ticket and category_id is not distinct from p_category
             order by started_at desc, created_at desc loop
      exit when v_delta = 0;
      if r.minutes <= -v_delta then
        delete from public.time_entries where id = r.id;
        v_delta := v_delta + r.minutes;
      else
        update public.time_entries set minutes = r.minutes + v_delta where id = r.id;
        v_delta := 0;
      end if;
    end loop;
  end if;
end $$;

revoke execute on function public.start_timer(uuid, uuid, uuid, uuid, date, text, boolean), public.stop_timer(),
  public.set_time_cell(uuid, date, integer, uuid, uuid, uuid, boolean) from public, anon;
grant execute on function public.start_timer(uuid, uuid, uuid, uuid, date, text, boolean), public.stop_timer(),
  public.set_time_cell(uuid, date, integer, uuid, uuid, uuid, boolean) to authenticated, service_role;

-- Sweep (pg_cron, every 5 minutes): timers past the 10-hour cap are stopped there and their owner is told.
create or replace function public.stop_stale_timers()
returns integer language plpgsql security definer set search_path = '' as $$
declare r public.time_entries; n integer := 0;
begin
  for r in
    update public.time_entries set ended_at = started_at + interval '10 hours', auto_stopped = true
    where ended_at is null and started_at < now() - interval '10 hours'
    returning *
  loop
    perform public.notify(r.org_id, r.user_id, 'timer_auto_stopped', 'Timer stopped after 10 hours',
      'Check the entry of ' || to_char(r.work_date, 'YYYY-MM-DD') || ' and correct its duration if needed', 'time_entry', r.id);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.stop_stale_timers() from public, anon, authenticated;

-- ───────────────────────────────────────────── timesheet workflow
create or replace function public.notify_leads(p_org uuid, p_except uuid, p_type text, p_title text, p_body text, p_entity text, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.notify(p_org, m.user_id, p_type, p_title, p_body, p_entity, p_id)
  from public.memberships m where m.org_id = p_org and m.role in ('manager', 'admin') and m.user_id <> p_except;
end $$;
revoke execute on function public.notify_leads(uuid, uuid, text, text, text, text, uuid) from public, anon, authenticated;

create or replace function public.submit_timesheet(p_org uuid, p_week date)
returns public.timesheet_weeks language plpgsql security definer set search_path = '' as $$
declare r public.timesheet_weeks; v_name text;
begin
  if not public.is_staff(p_org) then raise exception 'not allowed'; end if;
  if extract(isodow from p_week) <> 1 then raise exception 'A week starts on Monday'; end if;
  if exists (select 1 from public.time_entries where user_id = auth.uid() and ended_at is null
             and org_id = p_org and date_trunc('week', work_date)::date = p_week) then
    raise exception 'Stop the running timer before submitting';
  end if;
  insert into public.timesheet_weeks as w (org_id, user_id, week_start, status, submitted_at)
  values (p_org, auth.uid(), p_week, 'submitted', now())
  on conflict (org_id, user_id, week_start) do update
    set status = 'submitted', submitted_at = now(), decided_by = null, decided_at = null
    where w.status in ('draft', 'rejected')
  returning * into r;
  if r.id is null then raise exception 'This week is already submitted'; end if;
  select full_name into v_name from public.profiles where id = auth.uid();
  perform public.notify_leads(p_org, auth.uid(), 'timesheet_submitted', 'Timesheet to review: ' || v_name,
    'Week of ' || to_char(p_week, 'YYYY-MM-DD'), 'timesheet', r.id);
  return r;
end $$;

create or replace function public.withdraw_timesheet(p_org uuid, p_week date)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.timesheet_weeks set status = 'draft', submitted_at = null
  where org_id = p_org and user_id = auth.uid() and week_start = p_week and status = 'submitted';
  if not found then raise exception 'Only a submitted week can be withdrawn'; end if;
end $$;

-- Leads approve or reject a submitted week; an approved week can be reopened by rejecting it with a reason.
create or replace function public.decide_timesheet(p_id uuid, p_approve boolean, p_comment text default null)
returns public.timesheet_weeks language plpgsql security definer set search_path = '' as $$
declare r public.timesheet_weeks;
begin
  select * into r from public.timesheet_weeks where id = p_id for update;
  if r.id is null or not public.is_lead(r.org_id) then raise exception 'not allowed'; end if;
  if r.user_id = auth.uid() then raise exception 'Another lead must decide on your own timesheet'; end if;
  if not (r.status = 'submitted' or (r.status = 'approved' and not p_approve)) then raise exception 'This week is not waiting for a decision'; end if;
  if not p_approve and coalesce(trim(p_comment), '') = '' then raise exception 'Say what needs fixing'; end if;
  update public.timesheet_weeks
  set status = case when p_approve then 'approved' else 'rejected' end::public.timesheet_status,
      decided_by = auth.uid(), decided_at = now(), comment = nullif(trim(p_comment), '')
  where id = p_id returning * into r;
  perform public.notify(r.org_id, r.user_id, 'timesheet_decision',
    case when p_approve then 'Timesheet approved' else 'Timesheet returned' end,
    'Week of ' || to_char(r.week_start, 'YYYY-MM-DD') || coalesce(': ' || r.comment, ''), 'timesheet', r.id);
  return r;
end $$;

-- ───────────────────────────────────────────── leave → availability
-- Puts people whose approved leave covers today on leave, and gives back their previous availability when it ends.
create or replace function public.apply_leave_availability(p_org uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer := 0; r record;
begin
  for r in
    select m.org_id, m.user_id, m.availability from public.memberships m
    where (p_org is null or m.org_id = p_org) and m.availability <> 'on_leave'
      and exists (select 1 from public.leave_requests l where l.org_id = m.org_id and l.user_id = m.user_id
                  and l.status = 'approved' and public.org_today(m.org_id) between l.starts_on and l.ends_on)
  loop
    insert into public.leave_availability_marks (org_id, user_id, previous) values (r.org_id, r.user_id, r.availability)
    on conflict (org_id, user_id) do update set previous = excluded.previous;
    update public.memberships set availability = 'on_leave' where org_id = r.org_id and user_id = r.user_id;
    n := n + 1;
  end loop;

  for r in
    delete from public.leave_availability_marks k
    where (p_org is null or k.org_id = p_org)
      and not exists (select 1 from public.leave_requests l where l.org_id = k.org_id and l.user_id = k.user_id
                      and l.status = 'approved' and public.org_today(k.org_id) between l.starts_on and l.ends_on)
    returning k.org_id, k.user_id, k.previous
  loop
    -- only undo what leave did: someone who changed their status by hand meanwhile keeps it
    update public.memberships set availability = r.previous
    where org_id = r.org_id and user_id = r.user_id and availability = 'on_leave';
    if found and r.previous = 'available' then perform public.drain_queue(r.org_id); end if;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.apply_leave_availability(uuid) from public, anon, authenticated;

create or replace function public.leave_after_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_name text;
begin
  if exists (select 1 from public.leave_requests l where l.user_id = new.user_id and l.org_id = new.org_id and l.id <> new.id
             and l.status in ('pending', 'approved') and l.starts_on <= new.ends_on and l.ends_on >= new.starts_on) then
    raise exception 'You already have leave on some of these days';
  end if;
  if new.status <> 'pending' then return null; end if;
  select full_name into v_name from public.profiles where id = new.user_id;
  perform public.notify_leads(new.org_id, new.user_id, 'leave_requested', 'Leave request: ' || v_name,
    to_char(new.starts_on, 'YYYY-MM-DD') || ' → ' || to_char(new.ends_on, 'YYYY-MM-DD'), 'leave', new.id);
  return null;
end $$;
revoke execute on function public.leave_after_insert() from public, anon, authenticated;
create trigger leave_after_insert after insert on public.leave_requests for each row execute function public.leave_after_insert();

create or replace function public.decide_leave(p_id uuid, p_approve boolean, p_comment text default null)
returns public.leave_requests language plpgsql security definer set search_path = '' as $$
declare r public.leave_requests;
begin
  select * into r from public.leave_requests where id = p_id for update;
  if r.id is null or not public.is_lead(r.org_id) then raise exception 'not allowed'; end if;
  if r.user_id = auth.uid() then raise exception 'Another lead must decide on your own leave'; end if;
  if r.status <> 'pending' then raise exception 'This request is not waiting for a decision'; end if;
  if not p_approve and coalesce(trim(p_comment), '') = '' then raise exception 'Give a reason for declining'; end if;
  update public.leave_requests
  set status = case when p_approve then 'approved' else 'rejected' end::public.leave_status,
      decided_by = auth.uid(), decided_at = now(), decision_comment = nullif(trim(p_comment), '')
  where id = p_id returning * into r;
  if p_approve then perform public.apply_leave_availability(r.org_id); end if;
  perform public.notify(r.org_id, r.user_id, 'leave_decision',
    case when p_approve then 'Leave approved' else 'Leave declined' end,
    to_char(r.starts_on, 'YYYY-MM-DD') || ' → ' || to_char(r.ends_on, 'YYYY-MM-DD') || coalesce(': ' || r.decision_comment, ''), 'leave', r.id);
  return r;
end $$;

-- The requester withdraws a pending request, or cancels approved leave that hasn't ended.
create or replace function public.cancel_leave(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.leave_requests;
begin
  update public.leave_requests set status = 'cancelled'
  where id = p_id and user_id = auth.uid() and (status = 'pending' or (status = 'approved' and ends_on >= public.org_today(org_id)))
  returning * into r;
  if r.id is null then raise exception 'This leave can no longer be cancelled'; end if;
  perform public.apply_leave_availability(r.org_id);
end $$;

-- Team absence calendar for every staff member: dates for all, the type only for leads and the person themselves.
create or replace function public.team_absences(p_org uuid, p_from date, p_to date)
returns table (id uuid, user_id uuid, starts_on date, ends_on date, half_start boolean, half_end boolean,
               status public.leave_status, type public.leave_type)
language sql stable security definer set search_path = '' as $$
  select l.id, l.user_id, l.starts_on, l.ends_on, l.half_start, l.half_end, l.status,
         case when public.is_lead(p_org) or l.user_id = auth.uid() then l.type end
  from public.leave_requests l
  where public.is_staff(p_org) and l.org_id = p_org and l.starts_on <= p_to and l.ends_on >= p_from
    and (l.status = 'approved' or (l.status = 'pending' and (public.is_lead(p_org) or l.user_id = auth.uid())))
  order by l.starts_on;
$$;

-- What a task or ticket has cost so far, per person: visible to the org's staff even though entries themselves are private.
create or replace function public.item_time_totals(p_task uuid, p_ticket uuid)
returns table (user_id uuid, minutes integer, running boolean)
language sql stable security definer set search_path = '' as $$
  select e.user_id, coalesce(sum(e.minutes), 0)::integer, bool_or(e.ended_at is null)
  from public.time_entries e
  where num_nonnulls(p_task, p_ticket) = 1 and e.task_id is not distinct from p_task and e.ticket_id is not distinct from p_ticket
    and public.is_staff(e.org_id)
  group by e.user_id order by 2 desc;
$$;

-- Approved leave per working day, for any staff screen that plans people (timesheets, assignment warnings).
-- No leave type: that stays with the person and leads. A half day is `half = true`.
create or replace function public.approved_leave_days(p_org uuid, p_from date, p_to date)
returns table (user_id uuid, day date, half boolean)
language sql stable security definer set search_path = '' as $$
  select l.user_id, d::date,
         bool_and((d::date = l.starts_on and l.half_start) or (d::date = l.ends_on and l.half_end))
  from public.leave_requests l
  join public.organizations o on o.id = l.org_id
  cross join lateral generate_series(greatest(l.starts_on, p_from), least(l.ends_on, p_to), interval '1 day') d
  where public.is_staff(p_org) and l.org_id = p_org and l.status = 'approved'
    and l.starts_on <= p_to and l.ends_on >= p_from and p_to - p_from <= 400
    and extract(isodow from d)::smallint = any (o.work_days)
    and not exists (select 1 from public.holidays h where h.org_id = p_org and h.day = d::date)
  group by l.user_id, d::date
  order by 2, 1;
$$;

revoke execute on function public.approved_leave_days(uuid, date, date), public.item_time_totals(uuid, uuid), public.submit_timesheet(uuid, date), public.withdraw_timesheet(uuid, date),
  public.decide_timesheet(uuid, boolean, text), public.decide_leave(uuid, boolean, text), public.cancel_leave(uuid),
  public.team_absences(uuid, date, date) from public, anon;
grant execute on function public.approved_leave_days(uuid, date, date), public.item_time_totals(uuid, uuid), public.submit_timesheet(uuid, date), public.withdraw_timesheet(uuid, date),
  public.decide_timesheet(uuid, boolean, text), public.decide_leave(uuid, boolean, text), public.cancel_leave(uuid),
  public.team_absences(uuid, date, date) to authenticated, service_role;

-- ───────────────────────────────────────────── capacity (invoker: RLS limits it to what a lead can read)
-- Per person who logs time and per ISO week in [p_from, p_to]: contracted hours (person, else org) on the org's
-- working days up to today (future days aren't capacity yet), minus public holidays and approved leave;
-- logged and billable minutes.
create or replace function public.capacity_report(p_org uuid, p_from date, p_to date)
returns table (user_id uuid, week_start date, capacity_minutes integer, logged_minutes integer, billable_minutes integer)
language plpgsql stable set search_path = '' as $$
declare v_day integer; v_days smallint[]; v_today date := public.org_today(p_org);
begin
  if not public.is_lead(p_org) then raise exception 'not allowed'; end if;
  if p_to < p_from or p_to - p_from > 370 then raise exception 'Pick a range of at most a year'; end if;
  select (o.daily_hours * 60)::integer, o.work_days into v_day, v_days
  from public.organizations o where o.id = p_org;
  return query
  with days as (
    select d::date as day from generate_series(p_from, least(p_to, v_today), interval '1 day') d
    where extract(isodow from d)::smallint = any (v_days)
      and not exists (select 1 from public.holidays h where h.org_id = p_org and h.day = d::date)
  ), people as ( -- staff who keep timesheets, with their contracted minutes per day
    select m.user_id, coalesce((m.daily_hours * 60)::integer, v_day) as day_min from public.memberships m where m.org_id = p_org and m.role <> 'requester'
      and (exists (select 1 from public.time_entries e where e.org_id = p_org and e.user_id = m.user_id)
           or exists (select 1 from public.timesheet_weeks w where w.org_id = p_org and w.user_id = m.user_id))
  ), weeks as (
    select p.user_id, date_trunc('week', g)::date as wk
    from people p cross join generate_series(date_trunc('week', p_from), p_to, interval '7 days') g
  ), cap as (
    select p.user_id, date_trunc('week', d.day)::date as wk,
      sum(p.day_min - coalesce((select max(case
            when (d.day = l.starts_on and l.half_start) or (d.day = l.ends_on and l.half_end) then p.day_min / 2
            else p.day_min end)
          from public.leave_requests l
          where l.org_id = p_org and l.user_id = p.user_id and l.status = 'approved' and d.day between l.starts_on and l.ends_on), 0))::integer as mins
    from people p cross join days d
    group by 1, 2
  ), logged as (
    select e.user_id, date_trunc('week', e.work_date)::date as wk,
      sum(e.minutes)::integer as mins, (sum(e.minutes) filter (where e.billable))::integer as bill
    from public.time_entries e
    where e.org_id = p_org and e.work_date between p_from and p_to and e.minutes is not null
    group by 1, 2
  )
  select w.user_id, w.wk, coalesce(c.mins, 0), coalesce(l.mins, 0), coalesce(l.bill, 0)
  from weeks w
  left join cap c on c.user_id = w.user_id and c.wk = w.wk
  left join logged l on l.user_id = w.user_id and l.wk = w.wk
  order by w.wk, w.user_id;
end $$;
revoke execute on function public.capacity_report(uuid, date, date) from public, anon;
grant execute on function public.capacity_report(uuid, date, date) to authenticated, service_role;

-- audit: decisions and category changes land in the admin's audit log (admin migration's audit_row)
create trigger audit after insert or update or delete on public.timesheet_weeks for each row execute function public.audit_row('id');
create trigger audit after insert or update or delete on public.leave_requests for each row execute function public.audit_row('id');
create trigger audit after insert or update or delete on public.time_categories for each row execute function public.audit_row('id');
create trigger audit after insert or update or delete on public.holidays for each row execute function public.audit_row('id');

-- realtime + sweeps (leave hourly so each org's midnight is caught in its own time zone)
alter publication supabase_realtime add table public.time_entries, public.timesheet_weeks, public.leave_requests, public.time_categories, public.holidays;
select cron.schedule('pf-leave-availability', '5 * * * *', 'select public.apply_leave_availability()');
select cron.schedule('pf-stale-timers', '*/5 * * * *', 'select public.stop_stale_timers()');
