-- Work management demo data: two running projects with members, dates, milestones, labelled tasks,
-- checklists, a dependency and a comment thread. Idempotent (fixed ids, on conflict do nothing).

insert into public.labels (id, org_id, name, color) values
  ('51000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', 'Security', 'rose'),
  ('51000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', 'Infrastructure', 'blue'),
  ('51000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', 'Finance', 'amber'),
  ('51000000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001', 'Logistics', 'teal'),
  ('51000000-0000-4000-a000-000000000005', '00000000-0000-4000-a000-000000000001', 'Quick win', 'green'),
  ('51000000-0000-4000-a000-000000000006', '00000000-0000-4000-a000-000000000001', 'Vendor', 'violet')
on conflict do nothing;

insert into public.projects (id, org_id, title, description, domain, status, owner_id, approver_id, estimated_days, start_date, target_date, ai_analysis) values
  ('40000000-0000-4000-a000-000000000020', '00000000-0000-4000-a000-000000000001', 'Warehouse scanner rollout',
   'Replace the handheld scanners in both warehouses, connect them to the stock system and train the pickers.', 'Logistics', 'in_progress',
   '10000000-0000-4000-a000-000000000005', '10000000-0000-4000-a000-000000000005', 30, current_date - 21, current_date + 24,
   '{"summary":"Swap 40 legacy scanners for Android devices with the stock app, in two waves, with training before each wave.",
     "modules":[{"name":"Devices","description":"Procurement, enrolment in MDM, stock app"},{"name":"Integration","description":"Stock system API and offline sync"}],
     "risks":[{"title":"Wi-Fi dead zones in aisle 7","mitigation":"Site survey before wave 1"}],
     "tasks":[{"title":"Site Wi-Fi survey","estimate_hours":8,"priority":"high"},{"title":"Enrol devices in MDM","estimate_hours":16,"priority":"normal"},
              {"title":"Stock API integration","estimate_hours":40,"priority":"high"},{"title":"Picker training","estimate_hours":12,"priority":"normal"}],
     "uml":"","confidence":0.8,"source":"ai"}'),
  ('40000000-0000-4000-a000-000000000021', '00000000-0000-4000-a000-000000000001', 'Quarter-end close automation',
   'Automate the bank reconciliation and accrual journals so the quarter-end close takes three days instead of eight.', 'Finance', 'in_progress',
   '10000000-0000-4000-a000-000000000007', '10000000-0000-4000-a000-000000000005', 45, current_date - 10, current_date + 50,
   '{"summary":"Reconciliation rules engine plus scheduled accrual journals posted to SAP.",
     "modules":[{"name":"Reconciliation","description":"Bank statement import and matching rules"}],
     "risks":[],
     "tasks":[{"title":"Bank statement import","estimate_hours":24,"priority":"high"},{"title":"Matching rules","estimate_hours":32,"priority":"high"},
              {"title":"Accrual journal templates","estimate_hours":16,"priority":"normal"}],
     "uml":"","confidence":0.74,"source":"ai"}')
on conflict do nothing;

insert into public.project_members (project_id, org_id, user_id, role) values
  ('40000000-0000-4000-a000-000000000020', '00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000002', 'member'),
  ('40000000-0000-4000-a000-000000000020', '00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000004', 'owner'),
  ('40000000-0000-4000-a000-000000000021', '00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000003', 'member'),
  ('40000000-0000-4000-a000-000000000021', '00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000005', 'member')
on conflict do nothing;

insert into public.milestones (id, org_id, project_id, name, due_date, done) values
  ('52000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000020', 'Devices delivered', current_date - 7, true),
  ('52000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000020', 'Wave 1 live (north site)', current_date + 6, false),
  ('52000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000020', 'Wave 2 live (south site)', current_date + 22, false),
  ('52000000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000021', 'Matching rules signed off', current_date + 18, false),
  ('52000000-0000-4000-a000-000000000005', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000021', 'First automated close', current_date + 48, false)
on conflict do nothing;

insert into public.tasks (id, org_id, project_id, title, description, status, priority, estimate_hours, start_date, due_date, rank, created_by) values
  ('50000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000020', 'Site Wi-Fi survey',
   'Walk both sites with the survey kit. Flag every aisle under **-70 dBm**.', 'done', 'high', 8, current_date - 20, current_date - 14, 4000, '10000000-0000-4000-a000-000000000005'),
  ('50000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000020', 'Enrol devices in MDM',
   'Bulk-enrol the 40 devices and push the kiosk profile.', 'in_progress', 'normal', 16, current_date - 6, current_date - 1, 4000, '10000000-0000-4000-a000-000000000005'),
  ('50000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000020', 'Stock API integration',
   E'Connect the scanner app to the stock system.\n\n- Read stock by location\n- Post picks\n- Offline queue when Wi-Fi drops', 'todo', 'high', 40, current_date, current_date + 9, 5000, '10000000-0000-4000-a000-000000000005'),
  ('50000000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000020', 'Picker training, north site',
   '', 'todo', 'normal', 6, current_date + 4, current_date + 6, 6000, '10000000-0000-4000-a000-000000000005'),
  ('50000000-0000-4000-a000-000000000005', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000021', 'Bank statement import',
   'CAMT.053 files from both banks, nightly.', 'in_progress', 'high', 24, current_date - 8, current_date + 4, 5000, '10000000-0000-4000-a000-000000000007'),
  ('50000000-0000-4000-a000-000000000006', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000021', 'Matching rules',
   '', 'todo', 'high', 32, current_date + 5, current_date + 17, 7000, '10000000-0000-4000-a000-000000000007'),
  ('50000000-0000-4000-a000-000000000007', '00000000-0000-4000-a000-000000000001', '40000000-0000-4000-a000-000000000021', 'Accrual journal templates',
   '', 'todo', 'normal', 16, current_date + 18, current_date + 30, 7000, '10000000-0000-4000-a000-000000000007')
on conflict do nothing;

insert into public.task_assignees (task_id, user_id) values
  ('50000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000004'),
  ('50000000-0000-4000-a000-000000000002', '10000000-0000-4000-a000-000000000002'),
  ('50000000-0000-4000-a000-000000000003', '10000000-0000-4000-a000-000000000004'),
  ('50000000-0000-4000-a000-000000000003', '10000000-0000-4000-a000-000000000002'),
  ('50000000-0000-4000-a000-000000000004', '10000000-0000-4000-a000-000000000002'),
  ('50000000-0000-4000-a000-000000000005', '10000000-0000-4000-a000-000000000003'),
  ('50000000-0000-4000-a000-000000000006', '10000000-0000-4000-a000-000000000003')
on conflict do nothing;

insert into public.task_labels (task_id, label_id, org_id) values
  ('50000000-0000-4000-a000-000000000001', '51000000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001'),
  ('50000000-0000-4000-a000-000000000002', '51000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001'),
  ('50000000-0000-4000-a000-000000000003', '51000000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001'),
  ('50000000-0000-4000-a000-000000000003', '51000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001'),
  ('50000000-0000-4000-a000-000000000005', '51000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001'),
  ('50000000-0000-4000-a000-000000000006', '51000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001')
on conflict do nothing;

-- labels on the core board tasks, matched by title
insert into public.task_labels (task_id, label_id, org_id)
select t.id, x.id::uuid, t.org_id from public.tasks t join (values
  ('Roll out MFA to the finance team', '51000000-0000-4000-a000-000000000001'),
  ('Patch payroll server (KB-5031)', '51000000-0000-4000-a000-000000000001'),
  ('Patch payroll server (KB-5031)', '51000000-0000-4000-a000-000000000002'),
  ('Replace meeting room B access point', '51000000-0000-4000-a000-000000000006'),
  ('Clean up stale AD accounts', '51000000-0000-4000-a000-000000000005'),
  ('SAP tax code mapping review', '51000000-0000-4000-a000-000000000003')
) as x(title, id) on x.title = t.title and t.org_id = '00000000-0000-4000-a000-000000000001'
on conflict do nothing;

insert into public.task_checklist_items (id, org_id, task_id, title, done, rank) values
  ('53000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000002', 'Export device serials from the supplier portal', true, 1000),
  ('53000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000002', 'Create the kiosk profile', true, 2000),
  ('53000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000002', 'Enrol wave 1 (20 devices)', false, 3000),
  ('53000000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000002', 'Enrol wave 2 (20 devices)', false, 4000),
  ('53000000-0000-4000-a000-000000000005', '00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000003', 'Agree the API contract with the stock team', true, 1000),
  ('53000000-0000-4000-a000-000000000006', '00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000003', 'Offline queue', false, 2000)
on conflict do nothing;

insert into public.task_dependencies (task_id, blocked_by, org_id) values
  ('50000000-0000-4000-a000-000000000003', '50000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001'),
  ('50000000-0000-4000-a000-000000000004', '50000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001'),
  ('50000000-0000-4000-a000-000000000006', '50000000-0000-4000-a000-000000000005', '00000000-0000-4000-a000-000000000001'),
  ('50000000-0000-4000-a000-000000000007', '50000000-0000-4000-a000-000000000006', '00000000-0000-4000-a000-000000000001')
on conflict do nothing;

insert into public.task_comments (id, org_id, task_id, author_id, body, mentions, created_at) values
  ('54000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000002', '10000000-0000-4000-a000-000000000002',
   'Wave 1 devices are on the bench. Two arrived with a cracked screen, the supplier is sending replacements.', '{}', now() - interval '2 days'),
  ('54000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', '50000000-0000-4000-a000-000000000002', '10000000-0000-4000-a000-000000000005',
   'Thanks. @Omar Idrissi can you check the API work isn''t waiting on the two missing devices?', '{10000000-0000-4000-a000-000000000004}', now() - interval '1 day')
on conflict do nothing;
