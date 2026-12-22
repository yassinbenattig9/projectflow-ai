-- Email intake: the API reads a mailbox through an MCP server, classifies each new email with AI (or a heuristic),
-- and records it here. Requests from known members become tickets when the org allows it; replies in a known thread
-- become comments; anything uncertain waits for a lead. Mail credentials never reach the database.
-- Writes come from the API's service role (email_intake_record) or from leads deciding (email_intake_decide).
-- @exposes: email_intake_decide

-- ═════════════════════════════════════════════ tables
create table public.email_intake_settings (
  org_id uuid primary key references public.organizations (id) on delete cascade,
  enabled boolean not null default false,
  auto_create boolean not null default true,
  mailbox text not null default 'INBOX' check (char_length(btrim(mailbox)) between 1 and 120),
  cursor text,
  last_checked_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
-- one org per mailbox label: two orgs reading the same label would each get the other's mail
create unique index email_intake_settings_mailbox on public.email_intake_settings (lower(btrim(mailbox))) where enabled;
create trigger touch before update on public.email_intake_settings for each row execute function public.touch_updated_at();

create table public.email_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  message_id text not null check (char_length(message_id) between 1 and 500),
  thread_id text,
  from_email text not null check (char_length(from_email) <= 320),
  from_name text,
  subject text not null default '',
  snippet text not null default '',
  body text not null default '' check (char_length(body) <= 20000),
  received_at timestamptz not null,
  verdict text not null check (verdict in ('request', 'not_request')),
  confidence real not null check (confidence between 0 and 1),
  reason text not null default '',
  ai_instructions boolean not null default false, -- the email contains text aimed at the AI (priority capped, flagged to leads)
  title text,
  priority public.priority not null default 'normal',
  intervention_type_id uuid references public.intervention_types (id) on delete set null,
  sender_id uuid references public.profiles (id) on delete set null,
  status text not null check (status in ('needs_review', 'created', 'ignored', 'commented')),
  ticket_id uuid references public.tickets (id) on delete set null,
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (org_id, message_id)
);
create index on public.email_messages (org_id, received_at desc);
create index on public.email_messages (org_id, thread_id) where thread_id is not null;
create index on public.email_messages (ticket_id);
create index on public.email_messages (sender_id);
create index on public.email_messages (decided_by);
create index on public.email_messages (intervention_type_id);

-- ═════════════════════════════════════════════ RLS: leads only; requesters and agents see nothing here
alter table public.email_intake_settings enable row level security;
alter table public.email_messages enable row level security;

create policy email_settings_read on public.email_intake_settings for select to authenticated using (public.is_lead(org_id));
create policy email_settings_insert on public.email_intake_settings for insert to authenticated with check (public.is_lead(org_id));
create policy email_settings_update on public.email_intake_settings for update to authenticated
  using (public.is_lead(org_id)) with check (public.is_lead(org_id));
revoke insert, update, delete on public.email_intake_settings from anon, authenticated;
grant insert (org_id, enabled, auto_create, mailbox) on public.email_intake_settings to authenticated;
grant update (enabled, auto_create, mailbox) on public.email_intake_settings to authenticated;

create policy email_messages_read on public.email_messages for select to authenticated using (public.is_lead(org_id));
revoke insert, update, delete on public.email_messages from anon, authenticated;

-- ═════════════════════════════════════════════ ticket from an email (internal)
create or replace function public.email_intake_ticket(e public.email_messages, p_requester uuid)
returns public.tickets language plpgsql security definer set search_path = '' as $$
declare
  v_prev text := coalesce(current_setting('pf.system', true), '');
  v_title text := btrim(coalesce(nullif(btrim(e.title), ''), e.subject));
  v_type public.intervention_types;
  t public.tickets;
begin
  select * into v_type from public.intervention_types where id = e.intervention_type_id and org_id = e.org_id;
  perform set_config('pf.system', 'on', true); -- created on the requester's behalf: the API or a lead is not the requester
  insert into public.tickets (org_id, requester_id, title, description, priority, application_id, intervention_type_id)
  values (e.org_id, p_requester, left(case when char_length(v_title) >= 3 then v_title else 'Email request' end, 200),
          left(coalesce(nullif(btrim(e.body), ''), e.subject), 20000), e.priority, v_type.application_id, v_type.id)
  returning * into t;
  perform set_config('pf.system', v_prev, true);
  -- one notice per email ("Your email became TCK-…", sent by the caller) instead of received + assigned + that
  delete from public.notifications where entity_id = t.id and user_id = p_requester and type in ('ticket_created', 'ticket_status');
  return t;
end $$;
revoke execute on function public.email_intake_ticket(public.email_messages, uuid) from public, anon, authenticated;

-- ═════════════════════════════════════════════ recording a classified email (API service role only)
-- p_msg: message_id, thread_id, from_email, from_name, subject, body, received_at, verdict, confidence, reason,
-- ai_instructions, title, priority, intervention_type_id. Returns the status, or 'duplicate' when this message was already recorded.
create or replace function public.email_intake_record(p_org uuid, p_msg jsonb)
returns text language plpgsql security definer set search_path = '' as $$
declare
  s public.email_intake_settings;
  e public.email_messages;
  v_role public.app_role;
  v_parent public.tickets;
  t public.tickets;
begin
  if not public.is_system() then raise exception 'not allowed'; end if;
  if exists (select 1 from public.email_messages where org_id = p_org and message_id = p_msg->>'message_id') then return 'duplicate'; end if;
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

  select m.user_id, m.role into e.sender_id, v_role
  from auth.users u join public.memberships m on m.user_id = u.id and m.org_id = p_org
  where lower(u.email) = e.from_email limit 1;

  if e.thread_id is not null then
    select tk.* into v_parent from public.email_messages x join public.tickets tk on tk.id = x.ticket_id
    where x.org_id = p_org and x.thread_id = e.thread_id order by x.received_at limit 1;
  end if;

  e.status := case
    when v_parent.id is not null and e.sender_id is not null
         and (e.sender_id = v_parent.requester_id or v_role in ('agent', 'manager', 'admin')) then 'commented'
    when v_parent.id is not null then 'needs_review' -- a reply from someone who may not post on that ticket
    when e.verdict = 'not_request' then 'ignored'
    when e.sender_id is not null and coalesce(s.auto_create, false) and e.confidence >= 0.7 then 'created'
    else 'needs_review' end;

  if e.status = 'commented' then
    begin
      insert into public.ticket_comments (ticket_id, author_id, body) values (v_parent.id, e.sender_id, left(e.body, 20000));
      e.ticket_id := v_parent.id;
    exception when others then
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

-- ═════════════════════════════════════════════ a lead decides: create the ticket, or ignore the email
-- An ignored email can still become a ticket later (the classifier can be wrong); a decided one cannot change again.
create or replace function public.email_intake_decide(p_id uuid, p_create boolean)
returns public.email_messages language plpgsql security definer set search_path = '' as $$
declare
  e public.email_messages;
  v_requester uuid;
  t public.tickets;
begin
  select * into e from public.email_messages where id = p_id for update;
  if e.id is null or not public.is_lead(e.org_id) then raise exception 'Email not found'; end if;
  if not (e.status = 'needs_review' or (p_create and e.status = 'ignored')) then raise exception 'This email was already handled'; end if;
  if p_create then
    -- the sender if they are (still) a member, else the deciding lead files it on their behalf
    select user_id into v_requester from public.memberships where org_id = e.org_id and user_id = e.sender_id;
    t := public.email_intake_ticket(e, coalesce(v_requester, auth.uid()));
    perform public.notify(e.org_id, v_requester, 'email_intake', 'Your email became TCK-' || t.number, t.title, 'ticket', t.id);
  end if;
  update public.email_messages
  set status = case when p_create then 'created' else 'ignored' end, ticket_id = coalesce(t.id, ticket_id),
      decided_by = auth.uid(), decided_at = now()
  where id = p_id returning * into e;
  return e;
end $$;
revoke execute on function public.email_intake_decide(uuid, boolean) from public, anon;
grant execute on function public.email_intake_decide(uuid, boolean) to authenticated;

-- ═════════════════════════════════════════════ audit (decisions and settings; not the job's bookkeeping)
create trigger audit after insert or update or delete on public.email_intake_settings
  for each row execute function public.audit_row('org_id', 'cursor', 'last_checked_at', 'last_error', 'updated_at');
create trigger audit after update or delete on public.email_messages
  for each row execute function public.audit_row('id', 'body', 'snippet');

alter publication supabase_realtime add table public.email_intake_settings, public.email_messages;
