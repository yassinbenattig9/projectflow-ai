-- Workflow automations demo data: three safe, enabled rules driven by the 5-minute sweep (they only notify or
-- nudge, never move a ticket), plus one switched-off example of routing by team. Idempotent (fixed ids).
-- Names match template names, so the UI shows them translated until someone renames them (model.ts ruleName).

insert into public.automation_rules (id, org_id, name, enabled, trigger, match, conditions, actions, created_by) values
  ('a6000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', 'Warn the owner at 75% of the SLA', true,
   '{"type": "ticket_sla_at_risk", "percent": 75}', 'all', '[]',
   '[{"type": "notify", "to": ["assignee"], "message": "{ref} has used 75% of its resolution time: {title}"}]',
   '10000000-0000-4000-a000-000000000005'),
  ('a6000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', 'Overdue task: tell the assignee and the project owner', true,
   '{"type": "task_overdue"}', 'all', '[]',
   '[{"type": "notify", "to": ["assignee", "project_owner"], "message": "“{title}” is past its due date"}]',
   '10000000-0000-4000-a000-000000000005'),
  ('a6000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', 'Nudge requesters who haven''t answered in 3 days', true,
   '{"type": "ticket_idle", "hours": 72}', 'all', '[{"field": "status", "op": "is", "value": ["pending_user"]}]',
   '[{"type": "reply", "body": "Hello {requester}, we are still waiting for your answer on {ref} so we can move forward. Without news, the ticket will close on its own in a few days."}]',
   '10000000-0000-4000-a000-000000000005'),
  ('a6000000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001', 'Network issues go to a team', false,
   '{"type": "ticket_created"}', 'any',
   '[{"field": "title", "op": "contains", "value": "VPN"}, {"field": "title", "op": "contains", "value": "network"}]',
   '[{"type": "assign_team", "team": "50000000-0000-4000-a000-000000000003"}, {"type": "add_note", "body": "Routed to Infrastructure by “{rule}”."}]',
   '10000000-0000-4000-a000-000000000005')
on conflict do nothing;
