-- Workspace administration demo data: org settings, two teams, an open invitation and some audit history.
-- Idempotent: safe to run twice.

update public.organizations
set timezone = 'Africa/Casablanca', work_start = '08:30', work_end = '18:00', work_days = '{1,2,3,4,5}', default_capacity = 20
where id = '00000000-0000-4000-a000-000000000001';

insert into public.teams (id, org_id, name, color, lead_id) values
  ('50000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', 'Service Desk', '#dde5f3', '10000000-0000-4000-a000-000000000005'),
  ('50000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', 'Business Applications', '#d8ebe1', '10000000-0000-4000-a000-000000000003'),
  ('50000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', 'Infrastructure', '#e2def2', '10000000-0000-4000-a000-000000000004')
on conflict do nothing;

insert into public.team_members (org_id, team_id, user_id) values
  ('00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000002'),
  ('00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000005'),
  ('00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000002', '10000000-0000-4000-a000-000000000003'),
  ('00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000003', '10000000-0000-4000-a000-000000000004'),
  ('00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000003', '10000000-0000-4000-a000-000000000002')
on conflict do nothing;

insert into public.invitations (id, org_id, email, role, token, invited_by, expires_at) values
  ('60000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', 'yasmine@atlas.test', 'agent', '', '10000000-0000-4000-a000-000000000007', now() + interval '6 days')
on conflict do nothing;

-- Replace the rows the base seed produced (system setup) with a readable history by the admin and the manager.
delete from public.audit_log where org_id = '00000000-0000-4000-a000-000000000001' and actor_id is null
  and not exists (select 1 from public.audit_log where org_id = '00000000-0000-4000-a000-000000000001' and actor_id is not null);
insert into public.audit_log (org_id, actor_id, action, entity, entity_id, before, after, created_at)
select '00000000-0000-4000-a000-000000000001', a.actor::uuid, a.action, a.entity, a.entity_id, a.before::jsonb, a.after::jsonb, now() - a.ago::interval
from (values
  ('10000000-0000-4000-a000-000000000007', 'update', 'sla_policies', 'critical', '{"priority":"critical","first_response_minutes":30,"resolution_minutes":240}', '{"priority":"critical","first_response_minutes":15,"resolution_minutes":240}', '20 days'),
  ('10000000-0000-4000-a000-000000000005', 'update', 'memberships', '10000000-0000-4000-a000-000000000002', '{"role":"agent","capacity_points":20}', '{"role":"agent","capacity_points":22}', '12 days'),
  ('10000000-0000-4000-a000-000000000005', 'insert', 'user_skills', '10000000-0000-4000-a000-000000000004:30000000-0000-4000-a000-000000000009', null, '{"level":5}', '9 days'),
  ('10000000-0000-4000-a000-000000000007', 'insert', 'applications', '20000000-0000-4000-a000-000000000005', null, '{"name":"VPN & Network","color":"#d98bd1","is_active":true}', '30 days'),
  ('10000000-0000-4000-a000-000000000007', 'insert', 'invitations', '60000000-0000-4000-a000-000000000001', null, '{"email":"yasmine@atlas.test","role":"agent"}', '1 day')
) as a(actor, action, entity, entity_id, before, after, ago)
where not exists (select 1 from public.audit_log where org_id = '00000000-0000-4000-a000-000000000001' and actor_id is not null);
