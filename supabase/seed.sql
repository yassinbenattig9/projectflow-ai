-- Demo data: one organisation, the spec personas, 6 weeks of realistic service-desk history.
-- Demo password for every persona (local/test only): projectflow-demo

do $$
declare
  org uuid := '00000000-0000-4000-a000-000000000001';
  pw text := extensions.crypt('projectflow-demo', extensions.gen_salt('bf'));
  u record;
begin
  for u in select * from (values
    ('10000000-0000-4000-a000-000000000001'::uuid, 'alice@atlas.test',   'Alice Martin',   'Senior Accountant',   '#f1e4d0', 'requester'),
    ('10000000-0000-4000-a000-000000000002'::uuid, 'karim@atlas.test',   'Karim Haddad',   'IT Support Engineer', '#dde5f3', 'agent'),
    ('10000000-0000-4000-a000-000000000003'::uuid, 'sarah@atlas.test',   'Sarah Benali',   'ERP Specialist',      '#d8ebe1', 'agent'),
    ('10000000-0000-4000-a000-000000000004'::uuid, 'omar@atlas.test',    'Omar Idrissi',   'Network Engineer',    '#e2def2', 'agent'),
    ('10000000-0000-4000-a000-000000000005'::uuid, 'leila@atlas.test',   'Leila Mansouri', 'Head of IT',          '#f0dfe9', 'manager'),
    ('10000000-0000-4000-a000-000000000006'::uuid, 'sami@atlas.test',    'Sami Trabelsi',  'Business Analyst',    '#e6e9ef', 'requester'),
    ('10000000-0000-4000-a000-000000000007'::uuid, 'nadia@atlas.test',   'Nadia Cherif',   'Platform Admin',      '#d5dce6', 'admin')
  ) as t(id, email, name, title, color, role)
  loop
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
    values ('00000000-0000-0000-0000-000000000000', u.id, 'authenticated', 'authenticated', u.email, pw, now(),
      '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', u.name), now(), now(), '', '', '', '');
    insert into auth.identities (id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), u.id::text, u.id, jsonb_build_object('sub', u.id::text, 'email', u.email), 'email', now(), now(), now());
  end loop;

  insert into public.organizations (id, name, slug) values (org, 'Atlas Group', 'atlas');

  insert into public.profiles (id, full_name, title, avatar_color)
  select id, raw_user_meta_data->>'full_name', null, '#e6e9ef' from auth.users where email like '%@atlas.test'
  on conflict (id) do update set full_name = excluded.full_name;
  update public.profiles p set title = v.title, avatar_color = v.color from (values
    ('Alice Martin', 'Senior Accountant', '#f1e4d0'), ('Karim Haddad', 'IT Support Engineer', '#dde5f3'),
    ('Sarah Benali', 'ERP Specialist', '#d8ebe1'), ('Omar Idrissi', 'Network Engineer', '#e2def2'),
    ('Leila Mansouri', 'Head of IT', '#f0dfe9'), ('Sami Trabelsi', 'Business Analyst', '#e6e9ef'),
    ('Nadia Cherif', 'Platform Admin', '#d5dce6')) v(name, title, color) where p.full_name = v.name;

  insert into public.memberships (org_id, user_id, role, capacity_points, manager_id) values
    (org, '10000000-0000-4000-a000-000000000001', 'requester', 20, '10000000-0000-4000-a000-000000000005'),
    (org, '10000000-0000-4000-a000-000000000002', 'agent', 22, '10000000-0000-4000-a000-000000000005'),
    (org, '10000000-0000-4000-a000-000000000003', 'agent', 18, '10000000-0000-4000-a000-000000000005'),
    (org, '10000000-0000-4000-a000-000000000004', 'agent', 18, '10000000-0000-4000-a000-000000000005'),
    (org, '10000000-0000-4000-a000-000000000005', 'manager', 20, null),
    (org, '10000000-0000-4000-a000-000000000006', 'requester', 20, '10000000-0000-4000-a000-000000000005'),
    (org, '10000000-0000-4000-a000-000000000007', 'admin', 20, null);
end $$;

insert into public.applications (id, org_id, name, color) values
  ('20000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', 'Sage',          '#ff6a1a'),
  ('20000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', 'SAP',           '#8fa7ff'),
  ('20000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', 'Internal ERP',  '#7cc4a4'),
  ('20000000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001', 'Microsoft 365', '#e8b04b'),
  ('20000000-0000-4000-a000-000000000005', '00000000-0000-4000-a000-000000000001', 'VPN & Network', '#d98bd1');

insert into public.intervention_types (id, org_id, application_id, name, default_minutes, required_level) values
  ('30000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', 'Calculation error', 90, 3),
  ('30000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000001', 'Login problem', 20, 1),
  ('30000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000002', 'Data import', 120, 3),
  ('30000000-0000-4000-a000-000000000004', '00000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000002', 'Access request', 30, 2),
  ('30000000-0000-4000-a000-000000000005', '00000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000003', 'Report bug', 60, 2),
  ('30000000-0000-4000-a000-000000000006', '00000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000004', 'Mailbox issue', 30, 1),
  ('30000000-0000-4000-a000-000000000007', '00000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000004', 'Teams / SharePoint', 45, 1),
  ('30000000-0000-4000-a000-000000000008', '00000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000005', 'VPN connection', 25, 2),
  ('30000000-0000-4000-a000-000000000009', '00000000-0000-4000-a000-000000000001', '20000000-0000-4000-a000-000000000005', 'Slow network', 60, 3);

-- skills: Karim generalist, Sarah ERP expert, Omar network expert
insert into public.user_skills (org_id, user_id, intervention_type_id, level)
select '00000000-0000-4000-a000-000000000001', s.user_id::uuid, ('30000000-0000-4000-a000-00000000000' || s.t)::uuid, s.level
from (values
  ('10000000-0000-4000-a000-000000000002', 1, 3), ('10000000-0000-4000-a000-000000000002', 2, 5), ('10000000-0000-4000-a000-000000000002', 4, 4),
  ('10000000-0000-4000-a000-000000000002', 5, 3), ('10000000-0000-4000-a000-000000000002', 6, 5), ('10000000-0000-4000-a000-000000000002', 7, 5),
  ('10000000-0000-4000-a000-000000000002', 8, 3),
  ('10000000-0000-4000-a000-000000000003', 1, 5), ('10000000-0000-4000-a000-000000000003', 2, 4), ('10000000-0000-4000-a000-000000000003', 3, 5),
  ('10000000-0000-4000-a000-000000000003', 4, 5), ('10000000-0000-4000-a000-000000000003', 5, 5),
  ('10000000-0000-4000-a000-000000000004', 6, 3), ('10000000-0000-4000-a000-000000000004', 7, 3), ('10000000-0000-4000-a000-000000000004', 8, 5),
  ('10000000-0000-4000-a000-000000000004', 9, 5), ('10000000-0000-4000-a000-000000000004', 2, 3)
) as s(user_id, t, level);

insert into public.sla_policies (org_id, priority, first_response_minutes, resolution_minutes) values
  ('00000000-0000-4000-a000-000000000001', 'low', 480, 4320),
  ('00000000-0000-4000-a000-000000000001', 'normal', 240, 1440),
  ('00000000-0000-4000-a000-000000000001', 'high', 60, 480),
  ('00000000-0000-4000-a000-000000000001', 'critical', 15, 240);

-- History: insert directly (triggers off) so timestamps are realistic.
set session_replication_role = replica;
do $$
declare
  org uuid := '00000000-0000-4000-a000-000000000001';
  titles text[] := array[
    'Payroll totals off by a few cents', 'Cannot log into Sage since this morning', 'Supplier import fails on line 214',
    'Need access to SAP purchasing module', 'Monthly sales report shows duplicate rows', 'Outlook keeps asking for my password',
    'Teams calls drop after 10 minutes', 'VPN disconnects every hour', 'Shared drive extremely slow from home',
    'VAT calculation wrong on credit notes', 'Locked out after password reset', 'CSV import rejects accented names',
    'Access to finance SharePoint site', 'ERP export to Excel crashes', 'Mailbox full, cannot receive emails',
    'Cannot join Teams meeting from browser', 'VPN client will not install on new laptop', 'Wi-Fi drops in meeting room B'];
  types int[] := array[1, 2, 3, 4, 5, 6, 7, 8, 9, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  agents uuid[] := array['10000000-0000-4000-a000-000000000002', '10000000-0000-4000-a000-000000000003', '10000000-0000-4000-a000-000000000004']::uuid[];
  type_agent int[] := array[2, 1, 2, 2, 2, 1, 1, 3, 3];
  requesters uuid[] := array['10000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000006', '10000000-0000-4000-a000-000000000007']::uuid[];
  prios public.priority[] := array['low', 'normal', 'normal', 'normal', 'high', 'high', 'critical']::public.priority[];
  i int; k int; ty int; created timestamptz; dur int; p public.priority; est int; sla public.sla_policies; tid uuid;
begin
  perform setseed(0.42);
  for i in 1..240 loop
    k := 1 + floor(random() * 18)::int;
    ty := types[k];
    -- weekday business hours, more volume on Mondays
    created := date_trunc('day', now()) - make_interval(days => floor(random() * 42)::int)
               + make_interval(hours => 8 + floor(random() * 10)::int, mins => floor(random() * 60)::int);
    if extract(isodow from created) > 5 then created := created - interval '2 days'; end if;
    created := least(created, now() - interval '6 hours');
    p := prios[1 + floor(random() * 7)::int];
    select default_minutes into est from public.intervention_types where id = ('30000000-0000-4000-a000-00000000000' || ty)::uuid;
    dur := greatest(8, (est * (0.5 + random() * 1.4))::int);
    select * into sla from public.sla_policies where org_id = org and priority = p;
    tid := gen_random_uuid();
    insert into public.tickets (id, org_id, number, title, description, status, priority, application_id, intervention_type_id,
      requester_id, assignee_id, estimated_minutes, ai_confidence, first_response_due, resolution_due, first_response_at,
      resolved_at, closed_at, rating, created_at, updated_at)
    select tid, org, i, titles[k], 'Reported via the self-service portal.', 'closed', p, it.application_id, it.id,
      requesters[1 + floor(random() * 3)::int], agents[type_agent[ty]], (est * (0.8 + random() * 0.4))::int, 0.6 + random() * 0.35,
      created + make_interval(mins => sla.first_response_minutes), created + make_interval(mins => sla.resolution_minutes),
      created + make_interval(mins => least(dur, 5 + floor(random() * 40)::int)),
      least(now(), created + make_interval(mins => dur)), least(now(), created + make_interval(mins => dur + 120)),
      case when random() < 0.7 then 3 + floor(random() * 2.6)::int end, created, created + make_interval(mins => dur + 120)
    from public.intervention_types it where it.id = ('30000000-0000-4000-a000-00000000000' || ty)::uuid;
    insert into public.ticket_events (ticket_id, actor_id, type, to_value, created_at) values
      (tid, null, 'created', 'new', created),
      (tid, null, 'status', 'assigned', created + interval '1 minute'),
      (tid, null, 'status', 'resolved', created + make_interval(mins => dur)),
      (tid, null, 'status', 'closed', created + make_interval(mins => dur + 120));
  end loop;
  update public.organizations set ticket_seq = 240 where id = org;
end $$;
set session_replication_role = origin;

-- Live work: these go through the real triggers (numbering, SLA, auto-assignment, notifications).
do $$
declare
  org uuid := '00000000-0000-4000-a000-000000000001';
  r record; tid uuid;
begin
  perform set_config('pf.system', 'on', true);
  for r in select * from (values
    ('Sage payroll run blocked: month-end close today', 'Payroll calculation stops at 63 % with error SG-4012. Finance must close the month tonight.', 'critical', 1, '10000000-0000-4000-a000-000000000001'),
    ('SAP supplier import rejects 40 invoices', 'The nightly import job rejected 40 supplier invoices with code E-217 (invalid tax code).', 'high', 3, '10000000-0000-4000-a000-000000000006'),
    ('VPN drops every 20 minutes from home', 'Since the last update my VPN disconnects roughly every 20 minutes.', 'normal', 8, '10000000-0000-4000-a000-000000000001'),
    ('Need access to the finance SharePoint', 'Joining the budget committee, I need read access to the Finance site.', 'low', 7, '10000000-0000-4000-a000-000000000006'),
    ('Outlook asks for my password in a loop', 'After the password change Outlook prompts every 5 minutes.', 'normal', 6, '10000000-0000-4000-a000-000000000001'),
    ('ERP stock report shows negative quantities', 'Warehouse report for site Casablanca shows negative stock on 12 items.', 'high', 5, '10000000-0000-4000-a000-000000000006'),
    ('Meeting room B Wi-Fi unusable', 'Video calls freeze in meeting room B, other rooms are fine.', 'normal', 9, '10000000-0000-4000-a000-000000000007'),
    ('Sage login fails for new hire', 'New accountant cannot log into Sage: "user not licensed".', 'normal', 2, '10000000-0000-4000-a000-000000000001')
  ) as t(title, descr, prio, ty, req)
  loop
    insert into public.tickets (org_id, title, description, priority, application_id, intervention_type_id, requester_id)
    select org, r.title, r.descr, r.prio::public.priority, it.application_id, it.id, r.req::uuid
    from public.intervention_types it where it.id = ('30000000-0000-4000-a000-00000000000' || r.ty)::uuid
    returning id into tid;
  end loop;
  perform set_config('pf.system', '', true);
  -- act as the assigned agent so the real permission + transition rules apply
  for r in select id, assignee_id from public.tickets where org_id = org and number in (241, 242) and assignee_id is not null loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.assignee_id, 'role', 'authenticated')::text, true);
    update public.tickets set status = 'in_progress' where id = r.id;
  end loop;
  for r in select id, assignee_id from public.tickets where org_id = org and number = 241 and assignee_id is not null loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.assignee_id, 'role', 'authenticated')::text, true);
    insert into public.ticket_comments (ticket_id, author_id, body) values
      (r.id, r.assignee_id, 'On it — I can reproduce error SG-4012 on the payroll server. Checking the calculation rules now.');
    insert into public.ticket_comments (ticket_id, author_id, body, is_internal) values
      (r.id, r.assignee_id, 'Looks like the March tax table update was only half applied. Rolling forward on staging first.', true);
  end loop;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('pf.system', '', true);
end $$;

-- Board tasks + a project waiting for Leila's review
insert into public.projects (id, org_id, title, description, domain, status, owner_id, estimated_days, ai_analysis) values
  ('40000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', 'Supplier self-service portal',
   'Let suppliers upload invoices, track payment status and update bank details without emailing finance.', 'Finance', 'in_review',
   '10000000-0000-4000-a000-000000000006', 64,
   '{"summary":"A secure portal where suppliers submit invoices, follow payment status and maintain their details, integrated with SAP.",
     "modules":[{"name":"Supplier onboarding","description":"Invitation, KYC documents, bank details with 4-eyes validation"},
                {"name":"Invoice submission","description":"PDF upload, OCR extraction, matching with purchase orders"},
                {"name":"Payment tracking","description":"Status timeline synced from SAP every hour"},
                {"name":"Admin console","description":"Finance team review queue and audit log"}],
     "risks":[{"title":"Bank detail fraud","mitigation":"Out-of-band confirmation and dual approval"},
              {"title":"SAP integration delays","mitigation":"Mock SAP API from week 1"}],
     "tasks":[{"title":"Design supplier data model","estimate_hours":12,"priority":"high"},
              {"title":"Supplier invitation and sign-up flow","estimate_hours":24,"priority":"high"},
              {"title":"Invoice upload with OCR extraction","estimate_hours":40,"priority":"high"},
              {"title":"PO matching rules","estimate_hours":32,"priority":"normal"},
              {"title":"SAP payment status sync job","estimate_hours":28,"priority":"normal"},
              {"title":"Finance review queue","estimate_hours":20,"priority":"normal"},
              {"title":"Audit log and exports","estimate_hours":12,"priority":"low"}],
     "uml":"classDiagram\n  Supplier \"1\" --> \"*\" Invoice\n  Invoice \"*\" --> \"1\" PurchaseOrder\n  Invoice --> PaymentStatus\n  class Supplier{+name\n+vatNumber\n+bankAccount}\n  class Invoice{+number\n+amount\n+status}",
     "confidence":0.78}');

insert into public.tasks (org_id, title, status, priority, estimate_hours, due_date, rank, created_by) values
  ('00000000-0000-4000-a000-000000000001', 'Roll out MFA to the finance team', 'in_progress', 'high', 6, current_date + 2, 1000, '10000000-0000-4000-a000-000000000005'),
  ('00000000-0000-4000-a000-000000000001', 'Patch payroll server (KB-5031)', 'todo', 'critical', 3, current_date, 1000, '10000000-0000-4000-a000-000000000005'),
  ('00000000-0000-4000-a000-000000000001', 'Write runbook: VPN certificate renewal', 'todo', 'normal', 4, current_date + 5, 2000, '10000000-0000-4000-a000-000000000004'),
  ('00000000-0000-4000-a000-000000000001', 'Replace meeting room B access point', 'blocked', 'normal', 2, current_date + 1, 1000, '10000000-0000-4000-a000-000000000004'),
  ('00000000-0000-4000-a000-000000000001', 'Archive 2024 mailboxes', 'done', 'low', 5, current_date - 3, 1000, '10000000-0000-4000-a000-000000000002'),
  ('00000000-0000-4000-a000-000000000001', 'SAP tax code mapping review', 'todo', 'high', 8, current_date + 3, 3000, '10000000-0000-4000-a000-000000000003'),
  ('00000000-0000-4000-a000-000000000001', 'Laptop refresh: 12 devices', 'in_progress', 'normal', 16, current_date + 10, 2000, '10000000-0000-4000-a000-000000000002'),
  ('00000000-0000-4000-a000-000000000001', 'Clean up stale AD accounts', 'done', 'normal', 3, current_date - 1, 2000, '10000000-0000-4000-a000-000000000002');

insert into public.task_assignees (task_id, user_id)
select t.id, c.user_id from public.tasks t join (values
  ('Roll out MFA to the finance team', '10000000-0000-4000-a000-000000000002'::uuid),
  ('Roll out MFA to the finance team', '10000000-0000-4000-a000-000000000004'::uuid),
  ('Patch payroll server (KB-5031)', '10000000-0000-4000-a000-000000000003'::uuid),
  ('Write runbook: VPN certificate renewal', '10000000-0000-4000-a000-000000000004'::uuid),
  ('Replace meeting room B access point', '10000000-0000-4000-a000-000000000004'::uuid),
  ('Archive 2024 mailboxes', '10000000-0000-4000-a000-000000000002'::uuid),
  ('SAP tax code mapping review', '10000000-0000-4000-a000-000000000003'::uuid),
  ('Laptop refresh: 12 devices', '10000000-0000-4000-a000-000000000002'::uuid),
  ('Clean up stale AD accounts', '10000000-0000-4000-a000-000000000002'::uuid)
) as c(title, user_id) on c.title = t.title;
