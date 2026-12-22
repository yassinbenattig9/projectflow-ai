-- Demo copilot history: one earlier conversation for Karim so the recent list is not empty on first open.
insert into public.copilot_threads (id, org_id, user_id, title, created_at, updated_at) values
  ('c0000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', '10000000-0000-4000-a000-000000000002',
   'Where is the supplier portal?', now() - interval '1 day', now() - interval '1 day')
on conflict do nothing;

insert into public.copilot_messages (id, thread_id, org_id, user_id, role, content, tool_calls, tool_results, created_at) values
  ('c1000000-0000-4000-a000-000000000001', 'c0000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001',
   '10000000-0000-4000-a000-000000000002', 'user', 'Where is the supplier portal project at?', '[]', '{}', now() - interval '1 day'),
  ('c1000000-0000-4000-a000-000000000002', 'c0000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001',
   '10000000-0000-4000-a000-000000000002', 'assistant',
   'The [Supplier self-service portal](/app/projects/40000000-0000-4000-a000-000000000001) is still **in review**: Sami submitted it and it is waiting for a manager''s decision. No tasks have started yet.',
   '[{"name":"project_status","args":{"project":"supplier portal"}}]',
   '{"citations":[{"type":"project","id":"40000000-0000-4000-a000-000000000001","label":"Supplier self-service portal","to":"/app/projects/40000000-0000-4000-a000-000000000001"}],"proposals":[]}',
   now() - interval '1 day' + interval '4 seconds')
on conflict do nothing;
-- the message trigger bumped the thread to now(); put it back where the conversation happened
update public.copilot_threads set updated_at = created_at where id = 'c0000000-0000-4000-a000-000000000001';
