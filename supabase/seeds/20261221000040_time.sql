-- Demo time tracking: categories, two weeks of logged work for the support team (never before the item existed,
-- never on tickets already resolved), one week approved, one waiting for review, a timer started a few minutes ago
-- for Karim, and a few leave requests. Runs once per database (skips if Atlas already has timesheets).
insert into public.time_categories (id, org_id, name, billable) values
  ('51000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', 'Meetings', false),
  ('51000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', 'Training', false),
  ('51000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', 'Internal admin', false),
  ('51000000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001', 'Customer workshops', true)
on conflict do nothing;

-- French public holidays, 2026 and 2027
insert into public.holidays (org_id, day, name)
select '00000000-0000-4000-a000-000000000001', d::date, n from (values
  ('2026-01-01', 'Jour de l''an'), ('2026-04-06', 'Lundi de Pâques'), ('2026-05-01', 'Fête du Travail'), ('2026-05-08', 'Victoire 1945'),
  ('2026-05-14', 'Ascension'), ('2026-05-25', 'Lundi de Pentecôte'), ('2026-07-14', 'Fête nationale'), ('2026-08-15', 'Assomption'),
  ('2026-11-01', 'Toussaint'), ('2026-11-11', 'Armistice 1918'), ('2026-12-25', 'Noël'),
  ('2027-01-01', 'Jour de l''an'), ('2027-03-29', 'Lundi de Pâques'), ('2027-05-01', 'Fête du Travail'), ('2027-05-06', 'Ascension'),
  ('2027-05-08', 'Victoire 1945'), ('2027-05-17', 'Lundi de Pentecôte'), ('2027-07-14', 'Fête nationale'), ('2027-08-15', 'Assomption'),
  ('2027-11-01', 'Toussaint'), ('2027-11-11', 'Armistice 1918'), ('2027-12-25', 'Noël')
) h(d, n)
on conflict do nothing;

-- Nadia works four days a week
update public.memberships set daily_hours = 6.4
where org_id = '00000000-0000-4000-a000-000000000001' and user_id = '10000000-0000-4000-a000-000000000007' and daily_hours is null;

do $$
declare
  org constant uuid := '00000000-0000-4000-a000-000000000001';
  leila constant uuid := '10000000-0000-4000-a000-000000000005';
  karim constant uuid := '10000000-0000-4000-a000-000000000002';
  sarah constant uuid := '10000000-0000-4000-a000-000000000003';
  omar constant uuid := '10000000-0000-4000-a000-000000000004';
  meetings constant uuid := '51000000-0000-4000-a000-000000000001';
  wk constant date := date_trunc('week', current_date)::date;
  notes constant text[] := array['', 'Investigation', 'Call with the user', 'Fix and verify', 'Documentation', ''];
  u uuid; d date; n integer; items uuid[]; item uuid; kind text; at timestamptz;
begin
  if exists (select 1 from public.timesheet_weeks where org_id = org) then return; end if;

  -- leave first, so the sick day below stays empty
  insert into public.leave_requests (id, org_id, user_id, type, starts_on, ends_on, half_start, half_end, note, status, decided_by, decided_at) values
    ('50000000-0000-4000-a000-000000000001', org, karim, 'sick', wk - 12, wk - 12, false, false, 'Medical certificate sent to HR', 'approved', leila, now() - interval '12 days'),
    ('50000000-0000-4000-a000-000000000002', org, omar, 'vacation', wk + 14, wk + 18, false, false, 'Winter break', 'approved', leila, now() - interval '3 days'),
    ('50000000-0000-4000-a000-000000000003', org, sarah, 'personal', wk + 9, wk + 9, false, true, 'Moving house, back after lunch', 'pending', null, null),
    ('50000000-0000-4000-a000-000000000004', org, leila, 'vacation', wk + 35, wk + 39, false, false, 'Ski week', 'pending', null, null),
    ('50000000-0000-4000-a000-000000000005', org, sarah, 'other', wk - 11, wk - 11, true, false, 'Training day, afternoon at the vendor', 'approved', leila, now() - interval '20 days')
  on conflict (id) do nothing;

  foreach u in array array[karim, sarah, omar, leila] loop
    for d in select g::date from generate_series(wk - 14, current_date - 1, interval '1 day') g where extract(isodow from g) < 6 loop
      continue when exists (select 1 from public.leave_requests l where l.user_id = u and l.status = 'approved' and d between l.starts_on and l.ends_on)
                 or exists (select 1 from public.holidays h where h.org_id = org and h.day = d);
      -- what this person could work on that day: their tickets open that day, and their tasks that existed by then
      select array_agg(x) into items from (
        (select t.id as x from public.tickets t where t.org_id = org and t.assignee_id = u and t.created_at < d + time '17:00'
           and (t.resolved_at is null or t.resolved_at >= d) order by t.created_at desc limit 5)
        union all
        (select a.task_id from public.task_assignees a join public.tasks t on t.id = a.task_id
          where a.user_id = u and t.org_id = org and t.created_at < d limit 3)
      ) s;
      for n in 1 .. 2 + abs(hashtext(u::text || d::text)) % 3 loop
        at := d + time '08:30' + make_interval(hours => n * 2);
        if n = 1 and extract(isodow from d) = 1 then -- Monday stand-up
          item := meetings; kind := 'category';
        elsif items is null then -- no tickets of their own (a manager): meetings, admin, training, workshops
          item := ('51000000-0000-4000-a000-00000000000' || (1 + abs(hashtext(u::text || d::text || n)) % 4))::uuid; kind := 'category';
        else
          item := items[1 + abs(hashtext(u::text || d::text || n)) % array_length(items, 1)];
          kind := case when exists (select 1 from public.tasks where id = item) then 'task' else 'ticket' end;
          -- never before the item existed
          at := greatest(at, (select created_at from public.tickets where id = item) + interval '10 minutes',
                             (select created_at from public.tasks where id = item) + interval '10 minutes');
        end if;
        insert into public.time_entries (id, org_id, user_id, task_id, ticket_id, category_id, work_date, started_at, minutes, note, billable)
        values (md5('pf-time' || u || d || n)::uuid, org, u,
                case when kind = 'task' then item end, case when kind = 'ticket' then item end, case when kind = 'category' then item end,
                d, at, (30 + abs(hashtext(d::text || n || u::text)) % 9 * 15)::integer,
                case when item = meetings then 'Team stand-up' when kind = 'category' then '' else notes[1 + abs(hashtext(n::text || d::text)) % 6] end,
                case when kind = 'category' then item = '51000000-0000-4000-a000-000000000004' else abs(hashtext(u::text || n || d::text)) % 5 <> 0 end)
        on conflict (id) do nothing;
      end loop;
    end loop;
  end loop;

  -- two weeks ago: approved for everyone; last week: Karim and Sarah submitted, Omar still drafting
  insert into public.timesheet_weeks (org_id, user_id, week_start, status, submitted_at, decided_by, decided_at) values
    (org, karim, wk - 14, 'approved', now() - interval '9 days', leila, now() - interval '8 days'),
    (org, sarah, wk - 14, 'approved', now() - interval '9 days', leila, now() - interval '8 days'),
    (org, omar, wk - 14, 'approved', now() - interval '9 days', leila, now() - interval '7 days'),
    (org, karim, wk - 7, 'submitted', now() - interval '2 days', null, null),
    (org, sarah, wk - 7, 'submitted', now() - interval '1 day', null, null),
    (org, omar, wk - 7, 'draft', null, null, null)
  on conflict (org_id, user_id, week_start) do nothing;

  -- Karim started a timer on his newest open ticket a few minutes ago
  insert into public.time_entries (org_id, user_id, ticket_id, work_date, started_at, note)
  select org, karim, t.id, current_date, now() - interval '6 minutes', 'Reproducing the issue'
  from public.tickets t where t.org_id = org and t.assignee_id = karim and t.status in ('assigned', 'in_progress')
  order by t.created_at desc limit 1
  on conflict do nothing;
end $$;
