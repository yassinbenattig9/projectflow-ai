-- Outbound email and sender verification (security S-3).
-- 1. A staff member's PUBLIC comment on a ticket that came from email is queued in email_outbox, as a reply to the
--    original sender in the same thread. The API drains the queue through the mail MCP server (jobs/outbox.ts).
-- 2. Loop safety: messages the outbox sent are never recorded as new email; auto-replies are ignored.
-- 3. The From header can be forged: a sender is matched to a member account (ticket filed as them, or comment as staff)
--    only when the mail server reported an authentication pass, or the org explicitly trusts unverified senders.
-- @exposes: email_outbox_retry

-- ═════════════════════════════════════════════ columns
alter table public.email_intake_settings add column trust_unverified_senders boolean not null default false;
grant insert (trust_unverified_senders) on public.email_intake_settings to authenticated;
grant update (trust_unverified_senders) on public.email_intake_settings to authenticated;

alter table public.email_messages
  add column source text check (char_length(source) <= 40),             -- which MCP server it came from (null: the unnamed one)
  add column auth text not null default 'unknown' check (auth in ('pass', 'fail', 'unknown')), -- SPF/DKIM/DMARC verdict
  add column rfc_message_id text check (char_length(rfc_message_id) <= 500); -- the Message-ID header, for In-Reply-To

-- ═════════════════════════════════════════════ the outbox
create table public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  source text check (char_length(source) <= 40),
  to_email text not null check (char_length(to_email) between 3 and 320),
  subject text not null check (char_length(subject) <= 400),
  body text not null check (char_length(body) between 1 and 20000),
  ticket_id uuid references public.tickets (id) on delete set null,
  kind text not null default 'reply' check (kind in ('reply', 'notification', 'invite')),
  in_reply_to text,
  thread_id text,
  status text not null default 'queued' check (status in ('queued', 'sent', 'failed', 'skipped')),
  attempts int not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  last_error text,
  sent_message_id text,
  created_at timestamptz not null default now()
);
create index on public.email_outbox (next_attempt_at) where status = 'queued';
create index on public.email_outbox (org_id, created_at desc);
create index on public.email_outbox (org_id, sent_message_id) where sent_message_id is not null;
create index on public.email_outbox (ticket_id);

alter table public.email_outbox enable row level security;
create policy email_outbox_read on public.email_outbox for select to authenticated using (public.is_lead(org_id));
revoke insert, update, delete on public.email_outbox from anon, authenticated;

-- ═════════════════════════════════════════════ queue a reply for a staff member's public comment on an email ticket
create or replace function public.email_outbox_on_comment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  t public.tickets;
  e public.email_messages;
  v_last text;
begin
  -- internal notes never leave; replies that arrived by email are already in the sender's thread
  if new.is_internal or coalesce(current_setting('pf.email_inbound', true), '') = 'on' then return null; end if;
  select * into t from public.tickets where id = new.ticket_id;
  if not exists (select 1 from public.memberships where org_id = t.org_id and user_id = new.author_id and role in ('agent', 'manager', 'admin')) then
    return null;
  end if;
  select * into e from public.email_messages where org_id = t.org_id and ticket_id = t.id and status = 'created' order by received_at limit 1;
  if e.id is null then return null; end if;
  select rfc_message_id into v_last from public.email_messages
  where org_id = t.org_id and ticket_id = t.id and rfc_message_id is not null order by received_at desc limit 1;
  insert into public.email_outbox (org_id, source, to_email, subject, body, ticket_id, kind, in_reply_to, thread_id)
  values (t.org_id, e.source, e.from_email,
          left('Re: [TCK-' || lpad(t.number::text, 4, '0') || '] ' || regexp_replace(coalesce(nullif(e.subject, ''), t.title), '^((re|fwd?|tr)\s*:\s*)+', '', 'i'), 400),
          new.body, t.id, 'reply', v_last, e.thread_id);
  return null;
end $$;
revoke execute on function public.email_outbox_on_comment() from public, anon, authenticated;
create trigger email_outbox after insert on public.ticket_comments for each row execute function public.email_outbox_on_comment();

-- ═════════════════════════════════════════════ the API takes due rows (service role; concurrent runs never take the same row)
create or replace function public.email_outbox_claim(p_limit int)
returns setof public.email_outbox language sql set search_path = '' as $$
  update public.email_outbox o set attempts = o.attempts + 1, next_attempt_at = now() + interval '10 minutes'
  where o.id in (select x.id from public.email_outbox x where x.status = 'queued' and x.next_attempt_at <= now()
                 order by x.next_attempt_at limit least(greatest(p_limit, 1), 100) for update skip locked)
  returning o.*;
$$;
revoke execute on function public.email_outbox_claim(int) from public, anon, authenticated;
grant execute on function public.email_outbox_claim(int) to service_role;

-- ═════════════════════════════════════════════ a lead sends a failed email again
create or replace function public.email_outbox_retry(p_id uuid)
returns public.email_outbox language plpgsql security definer set search_path = '' as $$
declare o public.email_outbox;
begin
  select * into o from public.email_outbox where id = p_id for update;
  if o.id is null or not public.is_lead(o.org_id) then raise exception 'Email not found'; end if;
  if o.status <> 'failed' then raise exception 'Only a failed email can be sent again'; end if;
  update public.email_outbox set status = 'queued', attempts = 0, next_attempt_at = now(), last_error = null
  where id = p_id returning * into o;
  return o;
end $$;
revoke execute on function public.email_outbox_retry(uuid) from public, anon;
grant execute on function public.email_outbox_retry(uuid) to authenticated;

-- ═════════════════════════════════════════════ recording a classified email (replaces 20261223000120's version)
-- p_msg adds: source, auth ('pass' | 'fail' | 'unknown'), auto_reply (boolean), rfc_message_id.
create or replace function public.email_intake_record(p_org uuid, p_msg jsonb)
returns text language plpgsql security definer set search_path = '' as $$
declare
  s public.email_intake_settings;
  e public.email_messages;
  v_role public.app_role;
  v_parent public.tickets;
  t public.tickets;
  v_trusted boolean;
  v_allowed boolean;
  v_auto boolean := coalesce((p_msg->>'auto_reply')::boolean, false);
begin
  if not public.is_system() then raise exception 'not allowed'; end if;
  if exists (select 1 from public.email_messages where org_id = p_org and message_id = p_msg->>'message_id') then return 'duplicate'; end if;
  -- our own outgoing reply listed back by the mail server: never a new email
  if exists (select 1 from public.email_outbox where org_id = p_org and sent_message_id = p_msg->>'message_id') then return 'duplicate'; end if;
  select * into s from public.email_intake_settings where org_id = p_org;

  e.id := gen_random_uuid();
  e.created_at := now();
  e.org_id := p_org;
  e.message_id := p_msg->>'message_id';
  e.thread_id := nullif(p_msg->>'thread_id', '');
  e.from_email := lower(btrim(p_msg->>'from_email'));
  e.from_name := left(nullif(btrim(p_msg->>'from_name'), ''), 200);
  e.subject := left(coalesce(p_msg->>'subject', ''), 300);
  e.body := left(coalesce(p_msg->>'body', ''), 20000);
  e.snippet := left(regexp_replace(e.body, '\s+', ' ', 'g'), 280);
  e.received_at := coalesce((p_msg->>'received_at')::timestamptz, now());
  e.verdict := p_msg->>'verdict';
  e.confidence := least(greatest(coalesce((p_msg->>'confidence')::real, 0), 0), 1);
  e.reason := left(coalesce(p_msg->>'reason', ''), 300);
  e.ai_instructions := coalesce((p_msg->>'ai_instructions')::boolean, false);
  e.title := left(nullif(btrim(p_msg->>'title'), ''), 200);
  e.priority := coalesce(nullif(p_msg->>'priority', '')::public.priority, 'normal');
  e.intervention_type_id := (select id from public.intervention_types
                             where org_id = p_org and id::text = p_msg->>'intervention_type_id'); -- never trust ids from the model
  e.source := left(nullif(btrim(p_msg->>'source'), ''), 40);
  e.auth := case when p_msg->>'auth' in ('pass', 'fail') then p_msg->>'auth' else 'unknown' end;
  e.rfc_message_id := left(nullif(btrim(p_msg->>'rfc_message_id'), ''), 500);
  v_trusted := e.auth = 'pass' or coalesce(s.trust_unverified_senders, false);

  select m.user_id, m.role into e.sender_id, v_role
  from auth.users u join public.memberships m on m.user_id = u.id and m.org_id = p_org
  where lower(u.email) = e.from_email limit 1;

  if e.thread_id is not null then
    select tk.* into v_parent from public.email_messages x join public.tickets tk on tk.id = x.ticket_id
    where x.org_id = p_org and x.thread_id = e.thread_id order by x.received_at limit 1;
  end if;
  v_allowed := v_parent.id is not null and e.sender_id is not null
               and (e.sender_id = v_parent.requester_id or v_role in ('agent', 'manager', 'admin'));

  e.status := case
    when v_auto then 'ignored' -- out-of-office and bounces: answering them would loop
    when v_allowed and v_trusted then 'commented'
    when v_parent.id is not null then 'needs_review' -- a reply from someone who may not post on that ticket, or unverified
    when e.verdict = 'not_request' then 'ignored'
    when e.sender_id is not null and coalesce(s.auto_create, false) and e.confidence >= 0.7 and v_trusted then 'created'
    else 'needs_review' end;
  if v_auto then
    e.reason := 'Automatic reply, not processed.';
  elsif e.status = 'needs_review' and not v_trusted
        and (v_allowed or (v_parent.id is null and e.sender_id is not null and coalesce(s.auto_create, false) and e.confidence >= 0.7)) then
    e.reason := 'Sender could not be verified';
  end if;

  if e.status = 'commented' then
    begin
      perform set_config('pf.email_inbound', 'on', true); -- already in the sender's thread: no outbound copy
      insert into public.ticket_comments (ticket_id, author_id, body) values (v_parent.id, e.sender_id, left(e.body, 20000));
      perform set_config('pf.email_inbound', '', true);
      e.ticket_id := v_parent.id;
    exception when others then
      perform set_config('pf.email_inbound', '', true);
      e.status := 'needs_review'; -- e.g. the ticket is closed to replies: a lead decides
      e.reason := left('Could not add the reply to the ticket: ' || sqlerrm, 300);
    end;
  elsif e.status = 'created' then
    t := public.email_intake_ticket(e, e.sender_id);
    e.ticket_id := t.id;
  end if;

  -- a concurrent run recording the same message fails here and rolls back its ticket or comment
  insert into public.email_messages select e.* returning * into e;

  if e.status = 'created' then
    perform public.notify(p_org, e.sender_id, 'email_intake', 'Your email became TCK-' || t.number, t.title, 'ticket', t.id);
    perform public.notify_leads(p_org, e.sender_id, 'email_intake', 'Ticket from email: TCK-' || t.number, t.title, 'ticket', t.id);
  elsif e.status = 'needs_review' then
    perform public.notify_leads(p_org, '00000000-0000-0000-0000-000000000000', 'email_intake',
      'Email to review: ' || coalesce(nullif(e.subject, ''), e.from_email), e.from_email, 'email', e.id);
  end if;
  return e.status;
end $$;
revoke execute on function public.email_intake_record(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.email_intake_record(uuid, jsonb) to service_role;

alter publication supabase_realtime add table public.email_outbox;
