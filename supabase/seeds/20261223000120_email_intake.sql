-- Email intake demo: switched on for the demo org (the local API reads the fixture mailbox, see docs/EMAIL_INTAKE.md),
-- plus three processed emails, one per outcome. Idempotent (fixed ids).

insert into public.email_intake_settings (org_id, enabled, auto_create, mailbox, last_checked_at)
values ('00000000-0000-4000-a000-000000000001', true, true, 'INBOX', now() - interval '20 minutes')
on conflict do nothing;

insert into public.email_messages (id, org_id, message_id, thread_id, from_email, from_name, subject, snippet, body, received_at,
  verdict, confidence, reason, title, priority, sender_id, status, ticket_id)
values
  ('a7000000-0000-4000-a000-000000000001', '00000000-0000-4000-a000-000000000001', 'demo-seed-1', 'demo-thread-1',
   'alice@atlas.test', 'Alice Martin', 'Outlook keeps asking for my password',
   'Since this morning Outlook asks for my password every few minutes. Could you have a look?',
   'Since this morning Outlook asks for my password every few minutes. Could you have a look?', now() - interval '2 days',
   'request', 0.92, 'A member reports a problem with Outlook.', 'Outlook keeps asking for the password', 'normal',
   '10000000-0000-4000-a000-000000000001', 'created',
   (select id from public.tickets where org_id = '00000000-0000-4000-a000-000000000001'
      and requester_id = '10000000-0000-4000-a000-000000000001' order by number limit 1)),
  ('a7000000-0000-4000-a000-000000000002', '00000000-0000-4000-a000-000000000001', 'demo-seed-2', 'demo-thread-2',
   'j.moreau@supplier.example', 'Julien Moreau', 'Accès au portail fournisseurs',
   'Bonjour, je n''arrive plus à me connecter au portail fournisseurs depuis hier. Pouvez-vous réinitialiser mon accès ?',
   'Bonjour, je n''arrive plus à me connecter au portail fournisseurs depuis hier. Pouvez-vous réinitialiser mon accès ?',
   now() - interval '5 hours', 'request', 0.81, 'Access request from a sender who is not a member.',
   'Réinitialiser l''accès au portail fournisseurs', 'normal', null, 'needs_review', null),
  ('a7000000-0000-4000-a000-000000000003', '00000000-0000-4000-a000-000000000001', 'demo-seed-3', null,
   'noreply@news.example', 'Cloud Weekly', 'Your weekly cloud digest',
   'Ten things you missed this week in cloud news. Unsubscribe at any time.',
   'Ten things you missed this week in cloud news. Unsubscribe at any time.', now() - interval '1 day',
   'not_request', 0.95, 'Newsletter, no request.', null, 'normal', null, 'ignored', null)
on conflict do nothing;
