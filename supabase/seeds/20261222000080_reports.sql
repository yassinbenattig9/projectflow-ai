-- Demo data for reports. The core history is uniformly on time; real desks are not, so a deterministic
-- slice of the closed history (numbers 1-240) gets late resolutions, slow first replies and reopenings.
-- Values derive from each ticket's own fields, so re-running changes nothing. Then a few saved views.
set session_replication_role = replica; -- plain data fix-up: no transition rules, notifications or audit
update public.tickets t set
  resolved_at = t.resolution_due + make_interval(mins => 30 + (t.number * 37) % 600),
  closed_at = t.resolution_due + make_interval(mins => 150 + (t.number * 37) % 600),
  updated_at = t.resolution_due + make_interval(mins => 150 + (t.number * 37) % 600)
where t.org_id = '00000000-0000-4000-a000-000000000001' and t.number <= 240 and t.status = 'closed'
  and t.number % 11 in (0, 4) and t.resolution_due + make_interval(mins => 150 + (t.number * 37) % 600) < now();
update public.tickets t set first_response_at = t.first_response_due + make_interval(mins => 5 + (t.number * 13) % 90)
where t.org_id = '00000000-0000-4000-a000-000000000001' and t.number <= 240 and t.status = 'closed'
  and t.number % 7 = 3 and t.first_response_due + make_interval(mins => 5 + (t.number * 13) % 90) < t.resolved_at;
update public.tickets set reopen_count = 1
where org_id = '00000000-0000-4000-a000-000000000001' and number <= 240 and status = 'closed' and number % 19 = 5;
set session_replication_role = origin;

insert into public.report_views (id, org_id, owner_id, name, report, filters, shared) values
  ('80000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000005',
   'Weekly desk review', 'desk', '{"preset": "7d"}', true),
  ('80000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000005',
   'Critical tickets, last 90 days', 'desk', '{"preset": "90d", "priority": "critical"}', true),
  ('80000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000005',
   'Agent leaderboard, this month', 'agents', '{"preset": "mtd"}', false),
  ('80000000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000005',
   'When requests arrive', 'heatmap', '{"preset": "90d"}', true)
on conflict do nothing;

insert into public.report_pins (org_id, user_id, view_id) values
  ('00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000005', '80000000-0000-4000-a000-000000000001'),
  ('00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000005', '80000000-0000-4000-a000-000000000003'),
  ('00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000005', '80000000-0000-4000-a000-000000000004'),
  ('00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000002', '80000000-0000-4000-a000-000000000001')
on conflict do nothing;

-- Status history for the demo tasks the work seed created directly, so throughput and cycle time have data.
insert into public.task_events (id, org_id, task_id, kind, data, created_at) values
  ('80100000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000001', 'updated',
   '{"field": "status", "from": "todo", "to": "in_progress"}', now() - interval '19 days 4 hours'),
  ('80100000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000001', 'updated',
   '{"field": "status", "from": "in_progress", "to": "done"}', now() - interval '15 days 2 hours'),
  ('80100000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000002', 'updated',
   '{"field": "status", "from": "todo", "to": "in_progress"}', now() - interval '6 days 3 hours'),
  ('80100000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000005', 'updated',
   '{"field": "status", "from": "todo", "to": "in_progress"}', now() - interval '8 days 1 hour')
on conflict do nothing;

-- The work seed creates its demo tasks "now", so no time could be logged on them in the past. Date them back
-- to a planning moment three weeks before they start, then log a few weeks of work on the started and finished ones
-- (assignees, plus Leila who owns the rollout) so "Planned vs logged" has numbers. Same rules as the time seed:
-- weekdays only, never on holidays, approved leave or submitted/approved weeks, never before the task existed.
set session_replication_role = replica;
update public.tasks set created_at = (least(start_date, current_date) - 21)::timestamptz + interval '10 hours'
where org_id = '00000000-0000-4000-a000-000000000001' and id::text like '50000000-0000-4000-a000-00000000000_'
  and start_date is not null and created_at > (least(start_date, current_date) - 21)::timestamptz + interval '10 hours';
set session_replication_role = origin;

do $$
declare
  org constant uuid := '00000000-0000-4000-a000-000000000001';
  r record; d date;
begin
  for r in
    select t.id, t.project_id, t.created_at, t.start_date, t.due_date, a.user_id
    from public.tasks t
    join lateral (select x.user_id from public.task_assignees x where x.task_id = t.id
                  union select '10000000-0000-4000-a000-000000000005'::uuid) a on true
    where t.org_id = org and t.id::text like '50000000-0000-4000-a000-00000000000_' and t.status in ('in_progress', 'done')
  loop
    for d in select g::date from generate_series(greatest(r.start_date - 10, r.created_at::date + 1), least(coalesce(r.due_date, current_date), current_date - 1), interval '1 day') g
             where extract(isodow from g) < 6 loop
      continue when abs(hashtext(r.id::text || r.user_id::text || d::text)) % 3 = 0 -- not every day
        or exists (select 1 from public.holidays h where h.org_id = org and h.day = d)
        or exists (select 1 from public.leave_requests l where l.user_id = r.user_id and l.status = 'approved' and d between l.starts_on and l.ends_on)
        or public.time_week_locked(org, r.user_id, d);
      insert into public.time_entries (id, org_id, user_id, task_id, work_date, started_at, minutes, note, billable)
      values (md5('pf-reports-time' || r.id || r.user_id || d)::uuid, org, r.user_id, r.id, d, d + time '14:00',
              60 + abs(hashtext(d::text || r.user_id::text)) % 6 * 30, '',
              r.project_id = '40000000-0000-4000-a000-000000000020')
      on conflict (id) do nothing;
    end loop;
  end loop;
end $$;
