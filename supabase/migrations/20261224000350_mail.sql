-- Email for many workspaces: one outbox, one sender (apps/api/src/jobs/mail.ts), calm notifications, inbound mail, job log.
-- @exposes: invitation_resend, mail_retry, mail_blocked, mail_release, mail_inbound_release, notifications_seen, email_intake_decide
--
-- ═════════════════════════════════════════════ how to send an email from a trigger or a definer function
--   perform public.mail_enqueue(org, 'to@example.com', 'ticket_reply', 'fr', jsonb_build_object(...), 'reply:' || comment_id);
-- p_lang 'fr' | 'en' (anything else: the workspace language). p_dedupe: the same key is queued once per workspace; null = never deduplicated.
-- Returns the row id, or null when that key was already queued. Never raises for a bad address: mail must not undo a ticket.
-- Every value in p_data is plain text and is escaped by the template. Links are PATHS on the web app ('/app/tickets/<id>',
-- '/portal/...'), never full URLs. Keys by template (? = optional):
--   invitation         org, inviter?, role, path, expires_at
--   ticket_received    ticket_id, number, title, name?, path?
--   ticket_reply       ticket_id, number, title, author, body, path?
--   ticket_resolved    ticket_id, number, title, path?          (rating buttons are added by the sender: they open a page, never a GET that writes)
--   ticket_assigned    ticket_id, number, title, priority?, path
--   mention            title, author?, body?, path
--   approval_requested ticket_id?, number?, title, path
--   sla_at_risk        ticket_id, number, title, reason?, path
--   digest             items: [{type, title, body, path}], daily: boolean
--   notification       title, body?, path?                      (any other notification type a person asked to get by email)
--   trial_ending       ends_at, path
-- With ticket_id set, the sender adds a signed reply address, so an answer lands on that ticket.

create table public.mail_outbox (
  id uuid primary key default gen_random_uuid(),          -- also the provider's idempotency key: a retry never sends twice
  org_id uuid not null references public.organizations (id) on delete cascade,
  to_email text not null check (char_length(to_email) between 3 and 254),
  user_id uuid references public.profiles (id) on delete cascade, -- set for notification mail to a member (unsubscribe, language)
  template text not null check (template in ('invitation', 'ticket_received', 'ticket_reply', 'ticket_resolved', 'ticket_assigned', 'mention',
    'approval_requested', 'sla_at_risk', 'digest', 'notification', 'trial_ending')),
  lang text not null check (lang in ('en', 'fr')),
  data jsonb not null default '{}',
  ticket_id uuid references public.tickets (id) on delete set null,
  dedupe text check (char_length(dedupe) <= 200),
  -- queued → sent → delivered | bounced | complained; failed = gave up (dead letter); disabled = no provider configured;
  -- suppressed = the address bounced or complained before; skipped = refused by a safety limit
  status text not null default 'queued' check (status in ('queued', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'disabled', 'suppressed', 'skipped')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  last_error text,
  provider_id text,
  message_id text,                                         -- the Message-ID the provider reports: answers are matched on it
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (org_id, dedupe)
);
create index on public.mail_outbox (org_id, next_attempt_at) where status = 'queued';
create index on public.mail_outbox (org_id, created_at desc);
create index on public.mail_outbox (to_email, created_at desc);
create index on public.mail_outbox (user_id);
create index on public.mail_outbox (ticket_id);
create unique index on public.mail_outbox (provider_id) where provider_id is not null;
create index on public.mail_outbox (message_id) where message_id is not null;
alter table public.mail_outbox enable row level security;
revoke all on public.mail_outbox from anon, authenticated;
-- leads see what was sent and why it failed, never the content (invitation links are secrets)
grant select (id, org_id, to_email, template, ticket_id, status, attempts, next_attempt_at, last_error, created_at, sent_at) on public.mail_outbox to authenticated;
create policy mail_outbox_read on public.mail_outbox for select to authenticated using (public.is_lead(org_id));

-- Addresses we don't write to. A hard bounce holds for the whole platform (a sending domain has one reputation) and for 30 days: a mailbox
-- can come back. A complaint is about one workspace's mail and only stops that workspace, until an admin releases it.
create table public.mail_suppressions (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email = lower(email)),
  reason text not null check (reason in ('bounce', 'complaint')),
  org_id uuid references public.organizations (id) on delete cascade, -- null: every workspace
  detail text,
  created_at timestamptz not null default now(),
  unique nulls not distinct (email, org_id),
  check ((reason = 'complaint') = (org_id is not null))
);
create index on public.mail_suppressions (org_id);
alter table public.mail_suppressions enable row level security;
revoke all on public.mail_suppressions from anon, authenticated;

create or replace function public.mail_enqueue(p_org uuid, p_to text, p_template text, p_lang text, p_data jsonb, p_dedupe text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_to text := lower(btrim(p_to));
  v_id uuid;
  v_flood boolean;
  v_ticket uuid := (select id from public.tickets where id = (p_data->>'ticket_id')::uuid and org_id = p_org);
  v_refs jsonb;
begin
  if v_to is null or char_length(v_to) > 254 or v_to !~ '^[^@\s<>",;]+@[^@\s<>",;]+$' then return null; end if;
  -- a ticket that came in through the self-hosted MCP mailbox is answered from that mailbox (email_outbox_on_comment), not twice
  if p_template = 'ticket_reply' and exists (select 1 from public.email_messages e where e.org_id = p_org and e.ticket_id = v_ticket
      and e.status = 'created' and e.source is distinct from 'inbound' and e.from_email = v_to) then return null; end if;
  if v_ticket is not null then -- the messages already exchanged with this person about it, so mail apps keep one conversation
    select jsonb_agg(x.m order by x.at) into v_refs from (
      select m, at from (
        select rfc_message_id as m, received_at as at from public.email_messages where org_id = p_org and ticket_id = v_ticket and from_email = v_to and rfc_message_id is not null
        union all select message_id, sent_at from public.mail_outbox where org_id = p_org and ticket_id = v_ticket and to_email = v_to and message_id is not null) y
      order by at desc limit 10) x;
  end if;
  -- a public form or a mail loop must not turn us into a mail bomb: 30 messages an hour to one address from one workspace
  v_flood := (select count(*) from public.mail_outbox where to_email = v_to and org_id = p_org and created_at > now() - interval '1 hour') >= 30;
  insert into public.mail_outbox (org_id, to_email, user_id, template, lang, data, ticket_id, dedupe, status, last_error)
  values (p_org, v_to, (p_data->>'user_id')::uuid, p_template,
    case when p_lang in ('en', 'fr') then p_lang else coalesce((select default_lang from public.organizations where id = p_org), 'en') end,
    (coalesce(p_data, '{}') - 'user_id') || case when v_refs is null then '{}' else jsonb_build_object('refs', v_refs) end, v_ticket, left(p_dedupe, 200),
    case when v_flood then 'skipped' else 'queued' end, case when v_flood then 'Too many emails to this address in one hour' end)
  on conflict (org_id, dedupe) do nothing
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function public.mail_enqueue(uuid, text, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.mail_enqueue(uuid, text, text, text, jsonb, text) to service_role;

-- ═════════════════════════════════════════════ the sender (API service role): claim, webhook, retry
-- Takes due rows, one workspace after the other, so a big sender never delays the rest. A row taken twice is impossible
-- (skip locked), and a runner that dies gives its rows back after 10 minutes; the idempotency key stops a second copy.
create or replace function public.mail_claim(p_limit integer)
returns setof public.mail_outbox language plpgsql security definer set search_path = '' as $$
begin
  update public.mail_outbox set status = 'failed', last_error = 'Could not be sent for 3 days'
  where status = 'queued' and created_at < now() - interval '3 days';
  update public.mail_outbox o set status = 'suppressed',
    last_error = case s.reason when 'bounce' then 'This address refused an earlier email' else 'This person reported our emails as spam' end
  from public.mail_suppressions s where o.status = 'queued' and o.next_attempt_at <= now() and s.email = o.to_email
    and (s.org_id = o.org_id or (s.org_id is null and s.created_at > now() - interval '30 days'));
  return query
  with ranked as (
    select x.id, row_number() over (partition by x.org_id order by x.next_attempt_at, x.id) as rn, x.next_attempt_at
    from public.mail_outbox x where x.status = 'queued' and x.next_attempt_at <= now()
  ), due as (
    select o.id from public.mail_outbox o join ranked r on r.id = o.id where o.status = 'queued' and o.next_attempt_at <= now()
    order by r.rn, r.next_attempt_at limit least(greatest(p_limit, 1), 100) for update of o skip locked
  )
  update public.mail_outbox o set attempts = o.attempts + 1, next_attempt_at = now() + interval '10 minutes'
  from due where o.id = due.id returning o.*;
end $$;
revoke execute on function public.mail_claim(integer) from public, anon, authenticated;
grant execute on function public.mail_claim(integer) to service_role;

-- What the provider reports later. Safe to receive twice or out of order: a bounce or a complaint is never turned back into "delivered".
create or replace function public.mail_event(p_type text, p_id uuid, p_provider_id text, p_message_id text, p_address text, p_permanent boolean, p_detail text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_new text := case p_type when 'delivered' then 'delivered' when 'bounced' then 'bounced' when 'complained' then 'complained'
  when 'failed' then 'failed' when 'suppressed' then 'suppressed' end;
  o public.mail_outbox;
begin
  select * into o from public.mail_outbox where id = p_id or (p_id is null and provider_id = p_provider_id) for update;
  if o.id is null then return false; end if; -- another application on the same mail account
  update public.mail_outbox set
    provider_id = coalesce(provider_id, p_provider_id),
    message_id = coalesce(p_message_id, message_id),
    sent_at = coalesce(sent_at, now()),
    data = data - 'path', -- it can hold a personal key (invitation, portal): once sent, nobody needs it here
    status = case when v_new is null then case when status = 'queued' then 'sent' else status end
                  when status in ('bounced', 'complained') and v_new <> 'complained' then status else v_new end,
    last_error = case when v_new in ('bounced', 'failed', 'suppressed') then left(p_detail, 300) else last_error end
  where id = o.id;
  -- only the address we wrote to can be suppressed, never one named in the event alone
  if (v_new = 'bounced' and p_permanent) or v_new in ('complained', 'suppressed') then
    insert into public.mail_suppressions (email, reason, org_id, detail)
    values (o.to_email, case when v_new = 'complained' then 'complaint' else 'bounce' end, case when v_new = 'complained' then o.org_id end, left(p_detail, 300))
    on conflict (email, org_id) do update set detail = excluded.detail, created_at = now();
  end if;
  return true;
end $$;
revoke execute on function public.mail_event(text, uuid, text, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.mail_event(text, uuid, text, text, text, boolean, text) to service_role;

-- A lead sends a message again after a failure, or after email was switched on. A new id is a new idempotency key.
create or replace function public.mail_retry(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare o public.mail_outbox;
begin
  select * into o from public.mail_outbox where id = p_id for update;
  if o.id is null or not public.is_lead(o.org_id) then raise exception 'Email not found'; end if;
  if o.status not in ('failed', 'disabled', 'suppressed') or o.sent_at is not null then raise exception 'Only an email that was not sent can be sent again'; end if; -- the content goes once it is sent
  update public.mail_outbox set id = gen_random_uuid(), status = 'queued', attempts = 0, next_attempt_at = now(), created_at = now(),
    last_error = null, provider_id = null, message_id = null where id = p_id;
end $$;
revoke execute on function public.mail_retry(uuid) from public, anon;
grant execute on function public.mail_retry(uuid) to authenticated;

-- The blocked addresses this workspace tried to write to. A bounce seen elsewhere is only shown for an address it already knows.
create function public.mail_blocked(p_org uuid)
returns table (email text, reason text, created_at timestamptz) language sql stable security definer set search_path = '' as $$
  select s.email, s.reason, s.created_at from public.mail_suppressions s
  where public.is_lead(p_org) and (s.org_id = p_org or (s.org_id is null and s.created_at > now() - interval '30 days'
    and exists (select 1 from public.mail_outbox o where o.org_id = p_org and o.to_email = s.email)))
  order by s.created_at desc limit 100;
$$;
-- An admin who knows the address works again. If it doesn't, the next bounce blocks it again.
create function public.mail_release(p_org uuid, p_email text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.my_role(p_org) is distinct from 'admin' then raise exception 'only an admin can allow an address again'; end if;
  if not exists (select 1 from public.mail_blocked(p_org) b where b.email = lower(p_email)) then raise exception 'this address is not blocked'; end if;
  -- the sending domain is shared by every workspace
  if (select count(*) from public.audit_log where org_id = p_org and entity = 'mail_suppressions' and created_at > now() - interval '1 day') >= 20 then
    raise exception 'you allowed 20 addresses today: try again tomorrow';
  end if;
  delete from public.mail_suppressions where email = lower(p_email) and (org_id = p_org or org_id is null);
  insert into public.audit_log (org_id, actor_id, action, entity, entity_id, before) values (p_org, auth.uid(), 'delete', 'mail_suppressions', lower(p_email), jsonb_build_object('email', lower(p_email)));
end $$;
revoke execute on function public.mail_blocked(uuid), public.mail_release(uuid, text) from public, anon;
grant execute on function public.mail_blocked(uuid), public.mail_release(uuid, text) to authenticated;

-- ═════════════════════════════════════════════ invitations are emailed
alter table public.invitations
  add column email_status text, -- the status of its latest email (mail_outbox.status); null: never emailed
  add column emailed_at timestamptz,
  add column email_count integer not null default 0;
drop trigger audit on public.invitations;
create trigger audit after insert or update or delete on public.invitations
  for each row execute function public.audit_row('id', 'token', 'email_status', 'emailed_at', 'email_count');

create or replace function public.mail_outbox_invitation()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_prev text := coalesce(current_setting('pf.system', true), '');
begin
  perform set_config('pf.system', 'on', true); -- invitations_guard reads any update by a person as a revocation
  update public.invitations set email_status = new.status where id = (new.data->>'invitation_id')::uuid and org_id = new.org_id and email_status is distinct from new.status;
  perform set_config('pf.system', v_prev, true);
  return null;
end $$;
revoke execute on function public.mail_outbox_invitation() from public, anon, authenticated;
create trigger mail_outbox_invitation after insert or update of status on public.mail_outbox
  for each row when (new.template = 'invitation') execute function public.mail_outbox_invitation();

create or replace function public.invitation_mail(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare i public.invitations; v_prev text := coalesce(current_setting('pf.system', true), '');
begin
  select * into i from public.invitations where id = p_id;
  perform set_config('pf.system', 'on', true);
  update public.invitations set emailed_at = now(), email_count = email_count + 1 where id = p_id;
  -- 100 invitation emails a day per workspace: a new account must not be a way to mail strangers
  if (select count(*) from public.mail_outbox where org_id = i.org_id and template = 'invitation' and created_at > now() - interval '24 hours') >= 100 then
    update public.invitations set email_status = 'skipped' where id = p_id;
  else
    perform public.mail_enqueue(i.org_id, i.email, 'invitation', null, jsonb_build_object('invitation_id', i.id, 'role', i.role, 'path', '/invite/' || i.token,
      'expires_at', i.expires_at, 'org', (select name from public.organizations where id = i.org_id),
      'inviter', (select full_name from public.profiles where id = i.invited_by)), null);
  end if;
  perform set_config('pf.system', v_prev, true);
end $$;
revoke execute on function public.invitation_mail(uuid) from public, anon, authenticated;

create or replace function public.invitations_mail()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.invitation_mail(new.id);
  return null;
end $$;
revoke execute on function public.invitations_mail() from public, anon, authenticated;
create trigger invitations_mail after insert on public.invitations for each row execute function public.invitations_mail();

-- Send an open invitation again: it is valid for 7 more days. Once every 5 minutes, 5 emails in all.
create or replace function public.invitation_resend(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare i public.invitations; v_prev text := coalesce(current_setting('pf.system', true), '');
begin
  select * into i from public.invitations where id = p_id for update;
  if i.id is null or not public.is_lead(i.org_id) then raise exception 'Invitation not found'; end if;
  if i.accepted_at is not null then raise exception 'this invitation was already accepted'; end if;
  if i.revoked_at is not null then raise exception 'this invitation was already revoked'; end if;
  if i.role = 'admin' and public.my_role(i.org_id) is distinct from 'admin' then raise exception 'only an admin can invite another admin'; end if;
  if i.emailed_at > now() - interval '5 minutes' then raise exception 'This invitation was sent less than 5 minutes ago: wait a little'; end if;
  if i.email_count >= 5 then raise exception 'This invitation was already sent 5 times: copy the link and send it yourself'; end if;
  perform set_config('pf.system', 'on', true);
  update public.invitations set expires_at = now() + interval '7 days' where id = p_id;
  perform set_config('pf.system', v_prev, true);
  perform public.invitation_mail(p_id);
end $$;
revoke execute on function public.invitation_resend(uuid) from public, anon;
grant execute on function public.invitation_resend(uuid) to authenticated;

-- ═════════════════════════════════════════════ notifications: what is emailed, when, and to whom
alter table public.notification_prefs add column email boolean; -- null: the calm default of the type (notify_email_default)

create table public.notification_settings (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  email_paused boolean not null default false,               -- "unsubscribe": no notification email at all
  delivery text not null default 'now' check (delivery in ('now', 'daily')),
  digest_hour smallint not null default 8 check (digest_hour between 0 and 23),
  quiet_from time, quiet_to time,                            -- both null: no quiet hours
  timezone text,                                             -- null: the workspace's
  lang text check (lang in ('en', 'fr')),                    -- null: the workspace's
  primary key (user_id, org_id),
  check ((quiet_from is null) = (quiet_to is null))
);
create index on public.notification_settings (org_id);
alter table public.notification_settings enable row level security;
revoke all on public.notification_settings from anon, authenticated;
grant select, insert, update on public.notification_settings to authenticated;
create policy notification_settings_read on public.notification_settings for select to authenticated using (user_id = (select auth.uid()));
create policy notification_settings_insert on public.notification_settings for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_member(org_id));
create policy notification_settings_update on public.notification_settings for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and public.is_member(org_id));

create or replace function public.notification_settings_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.timezone is not null then perform now() at time zone new.timezone; end if; -- raises on an unknown zone
  return new;
exception when others then
  raise exception 'unknown time zone %', new.timezone;
end $$;
revoke execute on function public.notification_settings_guard() from public, anon, authenticated;
create trigger notification_settings_guard before insert or update of timezone on public.notification_settings
  for each row execute function public.notification_settings_guard();

alter table public.notifications add column email_at timestamptz; -- when to consider it for email; null: never, or done
create index on public.notifications (email_at) where email_at is not null;
create index on public.notifications (user_id, org_id) where email_at is not null;
revoke update on public.notifications from anon, authenticated;
grant update (read_at) on public.notifications to authenticated;

-- Who is looking at what right now: no email about an item its reader has on screen. Rows live for a day.
create table public.item_views (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  entity_id uuid not null,
  seen_at timestamptz not null default now(),
  primary key (user_id, entity_id)
);
create index on public.item_views (org_id);
create index on public.item_views (seen_at);
alter table public.item_views enable row level security;
revoke all on public.item_views from anon, authenticated;

-- The app calls this while an item is open and in use: its notifications are read, and emails about it wait.
create or replace function public.notifications_seen(p_org uuid, p_entity text, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_member(p_org) or not (case p_entity
    when 'ticket' then exists (select 1 from public.tickets where id = p_id and org_id = p_org)
    when 'task' then exists (select 1 from public.tasks where id = p_id and org_id = p_org)
    when 'project' then exists (select 1 from public.projects where id = p_id and org_id = p_org) else false end) then return; end if;
  insert into public.item_views (org_id, user_id, entity_id) values (p_org, auth.uid(), p_id)
  on conflict (user_id, entity_id) do update set seen_at = now();
  update public.notifications set read_at = now()
  where user_id = auth.uid() and org_id = p_org and entity_type = p_entity and entity_id = p_id and read_at is null;
end $$;
revoke execute on function public.notifications_seen(uuid, text, uuid) from public, anon;
grant execute on function public.notifications_seen(uuid, text, uuid) to authenticated;

-- Emailed unless the person says otherwise: someone needs them by name. Everything else stays in the app.
-- (features/admin/notifyTypes.ts shows the same defaults; its test compares the two.)
create or replace function public.notify_email_default(p_type text)
returns boolean language sql immutable set search_path = '' as $$
  select p_type in ('ticket_assigned', 'ticket_comment', 'task_assigned', 'task_mention', 'ticket_mention', 'approval_requested');
$$;
revoke execute on function public.notify_email_default(text) from public, anon, authenticated;

-- Same signature and privileges as before. The email waits 2 minutes: a burst becomes one message, and what was read meanwhile sends nothing.
create or replace function public.notify(p_org uuid, p_user uuid, p_type text, p_title text, p_body text, p_entity text, p_entity_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_in_app boolean; v_email boolean;
begin
  if p_user is null then return; end if;
  select np.in_app, np.email into v_in_app, v_email from public.notification_prefs np where np.user_id = p_user and np.org_id = p_org and np.type = p_type;
  if v_in_app is false then return; end if;
  -- an automation emails nobody unless its rule says so ("also by email", pf.automation_email); a reply it posts is a reply
  if coalesce(current_setting('pf.automation', true), '') <> '' and p_type <> 'ticket_comment' then
    v_email := coalesce(current_setting('pf.automation_email', true), '') = 'on' and v_email is not false; -- the person's "no" wins over the rule
  else
    v_email := coalesce(v_email, public.notify_email_default(p_type));
  end if;
  insert into public.notifications (org_id, user_id, type, title, body, entity_type, entity_id, email_at)
  values (p_org, p_user, p_type, p_title, p_body, p_entity, p_entity_id, case when v_email then now() + interval '2 minutes' end);
end $$;
revoke execute on function public.notify(uuid, uuid, text, text, text, text, uuid) from public, anon, authenticated;

-- null when p_now is outside the quiet hours, else the moment they end. Handles ranges over midnight and clock changes.
create or replace function public.quiet_until(p_from time, p_to time, p_tz text, p_now timestamptz)
returns timestamptz language sql stable set search_path = '' as $$
  select case when p_from is null or p_to is null then null
    when p_from < p_to and l::time >= p_from and l::time < p_to then (l::date + p_to) at time zone p_tz
    when p_from > p_to and l::time >= p_from then (l::date + 1 + p_to) at time zone p_tz
    when p_from > p_to and l::time < p_to then (l::date + p_to) at time zone p_tz end
  from (select p_now at time zone p_tz as l) x;
$$;
-- The latest daily-summary moment at or before p_now.
create or replace function public.digest_slot(p_hour integer, p_tz text, p_now timestamptz)
returns timestamptz language sql stable set search_path = '' as $$
  select case when s <= p_now then s else (d - 1 + make_time(p_hour, 0, 0)) at time zone p_tz end
  from (select d, (d + make_time(p_hour, 0, 0)) at time zone p_tz as s from (select (p_now at time zone p_tz)::date as d) x) y;
$$;
revoke execute on function public.quiet_until(time, time, text, timestamptz), public.digest_slot(integer, text, timestamptz) from public, anon, authenticated;

create or replace function public.notification_path(p_entity text, p_id uuid, p_type text)
returns text language sql immutable set search_path = '' as $$
  select case p_entity when 'ticket' then '/app/tickets/' || p_id when 'project' then '/app/projects/' || p_id when 'task' then '/app/my-work?task=' || p_id
    when 'timesheet' then case when p_type = 'timesheet_submitted' then '/app/time?tab=team' else '/app/time' end
    when 'leave' then '/app/time?tab=leave' when 'email' then '/app/email' when 'member' then '/app/settings/members' when 'mail' then '/app/settings/email' when 'webhook' then '/app/settings/webhooks' when 'billing' then '/app/settings/plan' else '/app' end;
$$;
revoke execute on function public.notification_path(text, uuid, text) from public, anon, authenticated;

-- One pass (API service role, every minute): for each person with something due, skip what they read, wait while they look at the
-- item or sleep, then queue ONE email: the specific template for a single notification, a summary for several.
create or replace function public.notification_mail_collect(p_limit integer default 200)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  u record; s public.notification_settings; o public.organizations; n public.notifications; t public.tickets;
  v_ids uuid[]; v_tz text; v_until timestamptz; v_slot timestamptz; v_email text; v_count integer; v_data jsonb; v_template text; v_sent integer := 0;
begin
  for u in select x.user_id, x.org_id from public.notifications x where x.email_at <= now() group by 1, 2 order by min(x.email_at) limit least(greatest(p_limit, 1), 1000) loop
    -- another runner has them: skip locked leaves nothing for us
    select coalesce(array_agg(q.id), '{}') into v_ids from (
      select x.id from public.notifications x where x.user_id = u.user_id and x.org_id = u.org_id and x.email_at is not null for update skip locked) q;
    if cardinality(v_ids) = 0 then continue; end if;

    select * into s from public.notification_settings where user_id = u.user_id and org_id = u.org_id;
    select * into o from public.organizations where id = u.org_id;
    select lower(a.email) into v_email from auth.users a join public.memberships m on m.user_id = a.id and m.org_id = u.org_id where a.id = u.user_id;
    if v_email is null or coalesce(s.email_paused, false) then -- left the workspace, or unsubscribed
      update public.notifications set email_at = null where id = any (v_ids);
      continue;
    end if;
    update public.notifications set email_at = null where id = any (v_ids) and read_at is not null;
    v_tz := coalesce(s.timezone, o.timezone, 'UTC');

    if coalesce(s.delivery, 'now') = 'daily' then
      v_slot := public.digest_slot(s.digest_hour, v_tz, now());
      if not exists (select 1 from public.notifications where id = any (v_ids) and email_at is not null and created_at < v_slot) then
        update public.notifications set email_at = v_slot + interval '1 day' where id = any (v_ids) and email_at is not null;
        continue;
      end if;
    else
      v_until := public.quiet_until(s.quiet_from, s.quiet_to, v_tz, now());
      if v_until is not null then
        update public.notifications set email_at = v_until where id = any (v_ids) and email_at is not null;
        continue;
      end if;
      -- on their screen in the last 5 minutes: ask again in 5; it is usually read by then
      update public.notifications x set email_at = now() + interval '5 minutes' where x.id = any (v_ids) and x.email_at is not null
        and exists (select 1 from public.item_views w where w.user_id = u.user_id and w.entity_id = x.entity_id and w.seen_at > now() - interval '5 minutes');
      select coalesce(array_agg(x.id), '{}') into v_ids from public.notifications x where x.id = any (v_ids) and x.email_at is not null
        and not exists (select 1 from public.item_views w where w.user_id = u.user_id and w.entity_id = x.entity_id and w.seen_at > now() - interval '5 minutes');
    end if;
    select count(*) into v_count from public.notifications where id = any (v_ids) and email_at is not null;
    if v_count = 0 then continue; end if;
    select * into n from public.notifications where id = any (v_ids) and email_at is not null order by created_at, id limit 1;

    if v_count = 1 and coalesce(s.delivery, 'now') = 'now' then
      t := null;
      if n.entity_type = 'ticket' then select * into t from public.tickets where id = n.entity_id and org_id = n.org_id; end if;
      v_data := jsonb_build_object('path', public.notification_path(n.entity_type, n.entity_id, n.type), 'title', coalesce(t.title, n.title), 'body', n.body,
        'ticket_id', t.id, 'number', t.number, 'priority', t.priority, 'type', n.type);
      v_template := case
        when n.type = 'ticket_comment' and t.id is not null then 'ticket_reply'
        when n.type = 'ticket_status' and n.title like '% is now resolved' and t.id is not null then 'ticket_resolved'
        when n.type = 'ticket_assigned' and t.id is not null then 'ticket_assigned'
        when n.type = 'ticket_escalated' and t.id is not null then 'sla_at_risk'
        when n.type like '%mention' then 'mention'
        when n.type = 'approval_requested' then 'approval_requested'
        else 'notification' end;
      if v_template in ('mention', 'notification') then v_data := v_data || jsonb_build_object('title', n.title); end if;
      if v_template = 'sla_at_risk' then v_data := v_data || jsonb_build_object('reason', n.body); end if;
      if v_template = 'ticket_reply' then -- the whole message: written in the same transaction, so at the same instant
        v_data := v_data || coalesce((select jsonb_strip_nulls(jsonb_build_object('body', c.body, 'author', coalesce(
            (select full_name from public.profiles where id = c.author_id), (select coalesce(nullif(full_name, ''), email) from public.contacts where id = c.contact_id))))
          from public.ticket_comments c where c.ticket_id = t.id and not c.is_internal and c.created_at = n.created_at limit 1), '{}');
      end if;
    else
      v_template := 'digest';
      v_data := jsonb_build_object('daily', coalesce(s.delivery, 'now') = 'daily', 'count', v_count, 'items', (
        select jsonb_agg(jsonb_build_object('type', x.type, 'title', x.title, 'body', x.body, 'path', public.notification_path(x.entity_type, x.entity_id, x.type)) order by x.created_at desc)
        from (select * from public.notifications where id = any (v_ids) and email_at is not null order by created_at desc limit 30) x));
    end if;
    if public.mail_enqueue(u.org_id, v_email, v_template, s.lang, v_data || jsonb_build_object('user_id', u.user_id), 'note:' || n.id) is not null then v_sent := v_sent + 1; end if;
    update public.notifications set email_at = null where id = any (v_ids);
  end loop;
  return v_sent;
end $$;
revoke execute on function public.notification_mail_collect(integer) from public, anon, authenticated;
grant execute on function public.notification_mail_collect(integer) to service_role;

-- The link in an email (the API checks its signature): stop one kind of email, or all of them.
create or replace function public.mail_unsubscribe(p_org uuid, p_user uuid, p_type text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.memberships where org_id = p_org and user_id = p_user) then return; end if;
  if p_type is null then
    insert into public.notification_settings (org_id, user_id, email_paused) values (p_org, p_user, true)
    on conflict (user_id, org_id) do update set email_paused = true;
  else
    insert into public.notification_prefs (org_id, user_id, type, email) values (p_org, p_user, p_type, false)
    on conflict (user_id, org_id, type) do update set email = false;
  end if;
end $$;
revoke execute on function public.mail_unsubscribe(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.mail_unsubscribe(uuid, uuid, text) to service_role;

-- ═════════════════════════════════════════════ background jobs: one row each, with a lease
-- Platform bookkeeping, not workspace data: no org_id, service role only. The API shows admins a summary without error texts.
create table public.job_runs (
  job text primary key check (job ~ '^[a-z-]{2,40}$'),
  lease uuid,                       -- held by the runner at work; ignored once expired (a crashed runner)
  lease_until timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  last_success_at timestamptz,
  duration_ms integer,
  last_error text,                  -- of the last run; null when it succeeded
  failures integer not null default 0 -- in a row
);
alter table public.job_runs enable row level security;
revoke all on public.job_runs from anon, authenticated;

-- A lease id when the job is due and nobody runs it, else null. One statement: two runners never both get it.
create or replace function public.job_claim(p_job text, p_every_s integer, p_lease_s integer)
returns uuid language sql security definer set search_path = '' as $$
  insert into public.job_runs as j (job, lease, lease_until, started_at)
  values (p_job, gen_random_uuid(), clock_timestamp() + make_interval(secs => p_lease_s), clock_timestamp())
  on conflict (job) do update set lease = excluded.lease, lease_until = excluded.lease_until, started_at = excluded.started_at
  where (j.lease_until is null or j.lease_until < clock_timestamp()) and (j.started_at is null or j.started_at <= clock_timestamp() - make_interval(secs => p_every_s))
  returning j.lease;
$$;
create or replace function public.job_finish(p_job text, p_lease uuid, p_error text)
returns void language sql security definer set search_path = '' as $$
  update public.job_runs set lease = null, lease_until = null, finished_at = clock_timestamp(),
    duration_ms = extract(epoch from clock_timestamp() - started_at) * 1000,
    last_success_at = case when p_error is null then clock_timestamp() else last_success_at end,
    last_error = left(p_error, 500), failures = case when p_error is null then 0 else failures + 1 end
  where job = p_job and lease = p_lease;
$$;
revoke execute on function public.job_claim(text, integer, integer), public.job_finish(text, uuid, text) from public, anon, authenticated;
grant execute on function public.job_claim(text, integer, integer), public.job_finish(text, uuid, text) to service_role;

-- ═════════════════════════════════════════════ inbound: one address per workspace
create table public.mail_inboxes (
  org_id uuid primary key references public.organizations (id) on delete cascade,
  -- <slug>-<random>: readable, not guessable, and never handed to another workspace after a rename or a deletion
  local_part text not null unique check (local_part ~ '^[a-z0-9][a-z0-9-]{2,40}$'),
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.mail_inboxes enable row level security;
revoke all on public.mail_inboxes from anon, authenticated;
grant select, update (enabled) on public.mail_inboxes to authenticated;
create policy mail_inboxes_read on public.mail_inboxes for select to authenticated using (org_id in (select public.staff_orgs()));
create policy mail_inboxes_update on public.mail_inboxes for update to authenticated using (public.is_lead(org_id)) with check (public.is_lead(org_id));
create trigger audit after update on public.mail_inboxes for each row execute function public.audit_row('org_id');

create or replace function public.mail_inbox_create()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.mail_inboxes (org_id, local_part)
  values (new.id, coalesce(nullif(btrim(left(btrim(regexp_replace(lower(coalesce(new.slug, new.name)), '[^a-z0-9]+', '-', 'g'), '-'), 24), '-'), ''), 'inbox')
    || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))
  on conflict (org_id) do nothing;
  return null;
end $$;
revoke execute on function public.mail_inbox_create() from public, anon, authenticated;
create trigger mail_inbox after insert on public.organizations for each row execute function public.mail_inbox_create();
insert into public.mail_inboxes (org_id, local_part)
select id, coalesce(nullif(btrim(left(btrim(regexp_replace(lower(slug), '[^a-z0-9]+', '-', 'g'), '-'), 24), '-'), ''), 'inbox') || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)
from public.organizations;

-- What the webhook announced, before it is read: the row survives a crash, and the runner tries again.
create table public.mail_inbound (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  provider_id text not null check (char_length(provider_id) <= 200),
  from_email text not null,
  ticket_id uuid references public.tickets (id) on delete set null, -- from the signed reply address
  reply_verified boolean not null default false,                    -- and it was made for this very sender
  -- held: too much from one sender, a lead decides; queued with a last_error and no attempt yet: too much for the workspace, read later
  status text not null default 'queued' check (status in ('queued', 'held', 'done', 'ignored', 'failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  unique (org_id, provider_id)
);
create index on public.mail_inbound (org_id, next_attempt_at) where status = 'queued';
create index on public.mail_inbound (org_id, from_email, created_at desc);
create index on public.mail_inbound (ticket_id);
alter table public.mail_inbound enable row level security;
revoke all on public.mail_inbound from anon, authenticated;
grant select (id, org_id, from_email, status, attempts, next_attempt_at, last_error, created_at) on public.mail_inbound to authenticated;
create policy mail_inbound_read on public.mail_inbound for select to authenticated using (public.is_lead(org_id));

-- When leads were last told that mail is being held back. Server only.
create table public.mail_excess (
  org_id uuid primary key references public.organizations (id) on delete cascade,
  told_at timestamptz not null default now()
);
alter table public.mail_excess enable row level security;
revoke all on public.mail_excess from anon, authenticated;

-- A member, a contact whose address is proven, or one a person here has answered. Writing in is not enough: a flood does that too.
create function public.mail_sender_known(p_org uuid, p_email text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from auth.users u join public.memberships m on m.user_id = u.id and m.org_id = p_org where lower(u.email) = lower(p_email))
    or exists (select 1 from public.contacts c where c.org_id = p_org and c.email = lower(p_email) and not c.is_blocked and (c.verified_at is not null
      or exists (select 1 from public.tickets t join public.ticket_comments k on k.ticket_id = t.id
                 where t.contact_id = coalesce(c.merged_into, c.id) and k.author_id is not null and not k.is_internal and k.automation is null)));
$$;
revoke execute on function public.mail_sender_known(uuid, text) from public, anon, authenticated;

-- The webhook hands over one recipient address of a message: p_local (before the @), or the ticket its signed reply address names.
-- Returns the row to process now, or null: unknown address, inbox off, already received, or too much mail at once. That excess is kept,
-- never dropped, and leads are told once a day.
create or replace function public.mail_inbound_accept(p_provider_id text, p_from text, p_local text, p_ticket uuid, p_verified boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid; v_id uuid; v_from text := lower(btrim(p_from)); v_signed boolean := coalesce(p_verified, false);
  v_status text := 'queued'; v_at timestamptz := now(); v_why text; v_late integer;
begin
  if p_ticket is not null then select org_id into v_org from public.tickets where id = p_ticket;
  else select org_id into v_org from public.mail_inboxes where local_part = lower(p_local) and enabled; end if;
  if v_org is null or v_from is null then return null; end if;
  -- 20 an hour from one person: enough for people, not for two robots answering each other. Anyone can write a From line, so
  -- answers to a signed address are counted apart: only their real sender can use them up.
  if (select count(*) from public.mail_inbound where org_id = v_org and from_email = v_from and created_at > now() - interval '1 hour'
      and (reply_verified or not v_signed)) >= 20 then
    v_status := 'held'; v_why := 'More than 20 emails from this sender in one hour';
  -- 500 an hour for the workspace, but strangers can't use up the place of people it knows
  elsif not v_signed and (select count(*) from public.mail_inbound where org_id = v_org and created_at > now() - interval '1 hour') >= 500
      and not public.mail_sender_known(v_org, v_from) then
    v_why := 'More than 500 emails to this workspace in one hour';
    select count(*) into v_late from public.mail_inbound where org_id = v_org and status = 'queued' and next_attempt_at > now() and last_error = v_why;
    v_at := now() + interval '1 hour' * (1 + v_late / 500);
  end if;
  if v_why is not null then perform pg_advisory_xact_lock(hashtextextended('mail_excess:' || v_org, 0)); end if; -- one notice, whatever arrives at once
  insert into public.mail_inbound (org_id, provider_id, from_email, ticket_id, reply_verified, status, next_attempt_at, last_error)
  values (v_org, p_provider_id, v_from, p_ticket, v_signed, v_status, v_at, v_why)
  on conflict (org_id, provider_id) do nothing returning id into v_id;
  if v_why is null or v_id is null then return v_id; end if;
  if not exists (select 1 from public.mail_excess where org_id = v_org and told_at > now() - interval '1 day') then
    insert into public.mail_excess (org_id) values (v_org) on conflict (org_id) do update set told_at = now();
    perform public.notify_leads(v_org, '00000000-0000-0000-0000-000000000000', 'email_intake', 'Unusually many emails received',
      'Some wait in Settings, Email. None is lost.', 'mail', v_org);
  end if;
  return null;
end $$;

-- Read held mail now: everything waiting from the sender of that message.
create function public.mail_inbound_release(p_id uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare m public.mail_inbound; n integer;
begin
  select * into m from public.mail_inbound where id = p_id;
  if m.id is null or not public.is_lead(m.org_id) then raise exception 'Email not found'; end if;
  update public.mail_inbound set status = 'queued', next_attempt_at = now(), last_error = null
  where org_id = m.org_id and from_email = m.from_email and (status = 'held' or (status = 'queued' and attempts = 0));
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.mail_inbound_release(uuid) from public, anon;
grant execute on function public.mail_inbound_release(uuid) to authenticated;
-- p_id: just that one (right after the webhook); null: whatever is due, one workspace after the other.
create or replace function public.mail_inbound_claim(p_limit integer, p_id uuid default null)
returns setof public.mail_inbound language sql security definer set search_path = '' as $$
  with ranked as (
    select x.id, row_number() over (partition by x.org_id order by x.next_attempt_at, x.id) as rn from public.mail_inbound x
    where x.status = 'queued' and x.next_attempt_at <= now() and (p_id is null or x.id = p_id)
  ), due as (
    select m.id from public.mail_inbound m join ranked r on r.id = m.id where m.status = 'queued' and m.next_attempt_at <= now()
    order by r.rn limit least(greatest(p_limit, 1), 50) for update of m skip locked
  )
  update public.mail_inbound m set attempts = m.attempts + 1, next_attempt_at = now() + interval '5 minutes' from due where m.id = due.id returning m.*;
$$;
revoke execute on function public.mail_inbound_accept(text, text, text, uuid, boolean), public.mail_inbound_claim(integer, uuid) from public, anon, authenticated;
grant execute on function public.mail_inbound_accept(text, text, text, uuid, boolean), public.mail_inbound_claim(integer, uuid) to service_role;

-- The ticket a message answers, from its In-Reply-To and References headers: our own emails, or earlier ones from the person. Never the subject.
create or replace function public.mail_thread_ticket(p_org uuid, p_refs text[])
returns uuid language sql stable security definer set search_path = '' as $$
  select x.ticket_id from (
    select o.ticket_id, o.created_at from public.mail_outbox o where o.org_id = p_org and o.message_id = any (p_refs) and o.ticket_id is not null
    union all select e.ticket_id, e.received_at from public.email_messages e where e.org_id = p_org and e.rfc_message_id = any (p_refs) and e.ticket_id is not null) x
  order by x.created_at desc limit 1;
$$;
create index email_messages_rfc_idx on public.email_messages (org_id, rfc_message_id) where rfc_message_id is not null;
revoke execute on function public.mail_thread_ticket(uuid, text[]) from public, anon, authenticated;
grant execute on function public.mail_thread_ticket(uuid, text[]) to service_role;

-- ═════════════════════════════════════════════ email → ticket (replaces the versions of 20261223000120 and 20261224000140)
-- A ticket from an email, for a member (p_requester) or, when null, for the sender as a contact. Null when that contact is blocked.
-- As contact_ticket_create(), plus the priority and type the intake found: routing runs on insert, so they can't be added after.
create or replace function public.email_intake_ticket(e public.email_messages, p_requester uuid)
returns public.tickets language plpgsql security definer set search_path = '' as $$
declare
  v_prev text := coalesce(current_setting('pf.system', true), '');
  v_title text := btrim(coalesce(nullif(btrim(e.title), ''), e.subject));
  v_type public.intervention_types;
  v_contact public.contacts;
  t public.tickets;
begin
  if p_requester is null then
    perform public.contact_upsert(e.org_id, e.from_email, e.from_name);
    -- before the ticket exists: its confirmation depends on it
    if e.auth = 'pass' then update public.contacts set verified_at = now() where org_id = e.org_id and email = e.from_email and verified_at is null; end if;
    v_contact := public.contact_by_email(e.org_id, e.from_email);
    if v_contact.is_blocked then return null; end if;
  end if;
  select * into v_type from public.intervention_types where id = e.intervention_type_id and org_id = e.org_id;
  perform set_config('pf.system', 'on', true); -- created on the requester's behalf: the API or a lead is not the requester
  insert into public.tickets (org_id, requester_id, contact_id, title, description, priority, application_id, intervention_type_id, source)
  values (e.org_id, p_requester, v_contact.id, left(case when char_length(v_title) >= 3 then v_title else 'Email request' end, 200),
          left(coalesce(nullif(btrim(e.body), ''), e.subject), 20000), e.priority, v_type.application_id, v_type.id, 'email')
  returning * into t;
  perform set_config('pf.system', v_prev, true);
  -- one notice per email ("Your email became TCK-…", sent by the caller) instead of received + assigned + that
  delete from public.notifications where entity_id = t.id and user_id = p_requester and type in ('ticket_created', 'ticket_status');
  return t;
end $$;
revoke execute on function public.email_intake_ticket(public.email_messages, uuid) from public, anon, authenticated;

-- A staff member's public comment on a ticket from the self-hosted MCP mailbox leaves through that mailbox. Tickets that came to the
-- workspace address (source 'inbound') are answered by mail_outbox like every other ticket.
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
  if e.id is null or e.source = 'inbound' then return null; end if;
  select rfc_message_id into v_last from public.email_messages
  where org_id = t.org_id and ticket_id = t.id and rfc_message_id is not null order by received_at desc limit 1;
  insert into public.email_outbox (org_id, source, to_email, subject, body, ticket_id, kind, in_reply_to, thread_id)
  values (t.org_id, e.source, e.from_email,
          left('Re: [TCK-' || lpad(t.number::text, greatest(4, length(t.number::text)), '0') || '] ' || regexp_replace(coalesce(nullif(e.subject, ''), t.title), '^((re|fwd?|tr)\s*:\s*)+', '', 'i'), 400),
          new.body, t.id, 'reply', v_last, e.thread_id);
  return null;
end $$;
revoke execute on function public.email_outbox_on_comment() from public, anon, authenticated;

-- p_msg adds, for source 'inbound': ticket_id (from the signed reply address or the reference headers), reply_verified (that address was
-- made for this sender). Mail to a workspace address becomes a ticket unless there is a reason to doubt; the MCP mailbox keeps its rules.
create or replace function public.email_intake_record(p_org uuid, p_msg jsonb)
returns text language plpgsql security definer set search_path = '' as $$
declare
  s public.email_intake_settings;
  e public.email_messages;
  c public.contacts;
  v_role public.app_role;
  v_parent public.tickets;
  t public.tickets;
  v_trusted boolean;
  v_allowed boolean;
  v_contact_ok boolean;
  v_claims text := current_setting('request.jwt.claims', true);
  v_auto boolean := coalesce((p_msg->>'auto_reply')::boolean, false);
  v_inbound boolean := coalesce(p_msg->>'source' = 'inbound', false);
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
  -- our provider reports DMARC on every message, so the "trust unverified senders" switch is for the MCP mailbox only
  v_trusted := e.auth = 'pass' or (not v_inbound and coalesce(s.trust_unverified_senders, false))
    or (e.auth <> 'fail' and coalesce((p_msg->>'reply_verified')::boolean, false));

  -- really from this address: the provider says so, or the answer came to an address we only ever gave to them
  if e.auth = 'pass' or (e.auth <> 'fail' and coalesce((p_msg->>'reply_verified')::boolean, false)) then
    update public.contacts set verified_at = now() where org_id = p_org and email = e.from_email and verified_at is null;
  end if;

  select m.user_id, m.role into e.sender_id, v_role
  from auth.users u join public.memberships m on m.user_id = u.id and m.org_id = p_org
  where lower(u.email) = e.from_email limit 1;
  if e.sender_id is null then c := public.contact_by_email(p_org, e.from_email); end if;

  if p_msg->>'ticket_id' is not null then
    select tk.* into v_parent from public.tickets tk where tk.id = (p_msg->>'ticket_id')::uuid and tk.org_id = p_org;
  elsif e.thread_id is not null then
    select tk.* into v_parent from public.email_messages x join public.tickets tk on tk.id = x.ticket_id
    where x.org_id = p_org and x.thread_id = e.thread_id order by x.received_at limit 1;
  end if;
  v_allowed := v_parent.id is not null and e.sender_id is not null
               and (coalesce(e.sender_id = v_parent.requester_id, false) or v_role in ('agent', 'manager', 'admin'));
  v_contact_ok := coalesce(c.id = v_parent.contact_id, false);

  e.status := case
    when v_auto then 'ignored' -- out-of-office and bounces: answering them would loop
    when coalesce(c.is_blocked, false) then 'ignored'
    when (v_allowed or v_contact_ok) and v_trusted then 'commented'
    when v_parent.id is not null then 'needs_review' -- a reply from someone who may not post on that ticket, or unverified
    when v_inbound then case
      when e.auth = 'fail' or (e.sender_id is not null and not v_trusted) then 'needs_review' -- a forged address must not speak for a member
      when e.verdict = 'not_request' and e.confidence >= 0.7 then 'needs_review' -- a customer's message is never dropped in silence
      else 'created' end
    when e.verdict = 'not_request' then 'ignored'
    when e.sender_id is not null and coalesce(s.auto_create, false) and e.confidence >= 0.7 and v_trusted then 'created'
    else 'needs_review' end;
  if v_auto then
    e.reason := 'Automatic reply, not processed.';
  elsif coalesce(c.is_blocked, false) then
    e.reason := 'This contact is blocked.';
  elsif e.status = 'needs_review' and v_parent.id is not null and not (v_allowed or v_contact_ok) then
    e.reason := 'A reply from someone who is not on that ticket.';
  elsif e.status = 'needs_review' and not v_trusted and (v_allowed or v_contact_ok or v_inbound and (e.auth = 'fail' or e.sender_id is not null)
        or (v_parent.id is null and e.sender_id is not null and coalesce(s.auto_create, false) and e.confidence >= 0.7)) then
    e.reason := 'Sender could not be verified';
  end if;

  if e.status = 'commented' then
    begin
      if v_contact_ok then
        perform public.contact_ticket_reply(p_org, v_parent.id, e.from_email, e.body); -- reopens a waiting or resolved ticket
      else
        perform set_config('pf.email_inbound', 'on', true); -- already in the sender's thread: no outbound copy
        insert into public.ticket_comments (ticket_id, author_id, body) values (v_parent.id, e.sender_id, left(e.body, 20000));
        perform set_config('pf.email_inbound', '', true);
        -- the requester answered a waiting or resolved ticket: it goes back to work, by their hand, as if they had clicked "Reopen"
        if e.sender_id = v_parent.requester_id and v_parent.status in ('pending_user', 'resolved') and public.approval_gate(v_parent) is null then
          perform set_config('request.jwt.claims', json_build_object('sub', e.sender_id, 'role', 'authenticated')::text, true);
          update public.tickets set status = 'in_progress' where id = v_parent.id;
          perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
        end if;
      end if;
      e.ticket_id := v_parent.id;
    exception when others then
      perform set_config('pf.email_inbound', '', true);
      perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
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
    perform public.notify_leads(p_org, coalesce(e.sender_id, '00000000-0000-0000-0000-000000000000'), 'email_intake', 'Ticket from email: TCK-' || t.number, t.title, 'ticket', t.id);
    -- someone who writes by email expects the reference by email; contacts get theirs from the ticket trigger
    if v_inbound and e.sender_id is not null then
      perform public.mail_enqueue(p_org, e.from_email, 'ticket_received', null,
        jsonb_build_object('ticket_id', t.id, 'number', t.number, 'title', t.title, 'path', '/app/tickets/' || t.id), 'received:' || t.id);
    end if;
  elsif e.status = 'needs_review' then
    perform public.notify_leads(p_org, '00000000-0000-0000-0000-000000000000', 'email_intake',
      'Email to review: ' || coalesce(nullif(e.subject, ''), e.from_email), e.from_email, 'email', e.id);
  end if;
  return e.status;
end $$;
revoke execute on function public.email_intake_record(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.email_intake_record(uuid, jsonb) to service_role;

-- As in 20261223000120, except: an unknown sender becomes a contact instead of the ticket being filed under the lead who approved it.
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
    select user_id into v_requester from public.memberships where org_id = e.org_id and user_id = e.sender_id; -- still a member?
    t := public.email_intake_ticket(e, v_requester);
    if t.id is null then raise exception 'This contact is blocked: unblock them first'; end if;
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

-- ═════════════════════════════════════════════ rating from the "resolved" email (the API has checked the link's signature)
-- Same rules as portal_rate(), for members too and for workspaces without a portal.
create or replace function public.mail_rate_ticket(p_ticket uuid, p_email text)
returns public.tickets language plpgsql stable security definer set search_path = '' as $$
declare t public.tickets;
begin
  select * into t from public.tickets where id = p_ticket;
  if t.id is null or not coalesce(case when t.contact_id is not null then (public.contact_by_email(t.org_id, p_email)).id = t.contact_id
      else exists (select 1 from auth.users u join public.memberships m on m.user_id = u.id and m.org_id = t.org_id where u.id = t.requester_id and lower(u.email) = lower(p_email)) end, false) then
    raise exception 'We could not find this request';
  end if;
  return t;
end $$;
create or replace function public.mail_rate_view(p_ticket uuid, p_email text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('number', t.number, 'title', t.title, 'rating', t.rating, 'comment', t.rating_comment, 'org', o.name,
    'open', t.status = 'resolved' or (t.status = 'closed' and t.closed_at > now() - interval '14 days'))
  from public.mail_rate_ticket(p_ticket, p_email) t join public.organizations o on o.id = t.org_id;
$$;
create or replace function public.mail_rate(p_ticket uuid, p_email text, p_rating integer, p_comment text)
returns void language plpgsql security definer set search_path = '' as $$
declare t public.tickets := public.mail_rate_ticket(p_ticket, p_email); v_sys text := coalesce(current_setting('pf.system', true), '');
begin
  select * into t from public.tickets where id = t.id for update;
  if t.status not in ('resolved', 'closed') or t.closed_at < now() - interval '14 days' then raise exception 'You can rate a request once it is solved'; end if;
  if p_rating is null or p_rating not between 1 and 5 then raise exception 'Choose between 1 and 5 stars'; end if;
  if t.status = 'resolved' and public.approval_gate(t) is not null then raise exception 'This request is on hold. Reply to it instead.'; end if;
  if t.status = 'resolved' and t.contact_id is not null then perform public.contact_status(t.id, t.contact_id, 'closed'); end if;
  perform set_config('pf.system', 'on', true);
  update public.tickets set status = 'closed' where id = t.id and status = 'resolved';
  update public.tickets set rating = p_rating, rating_comment = left(nullif(btrim(p_comment), ''), 1000) where id = t.id;
  perform set_config('pf.system', v_sys, true);
end $$;
revoke execute on function public.mail_rate_ticket(uuid, text), public.mail_rate_view(uuid, text), public.mail_rate(uuid, text, integer, text) from public, anon, authenticated;
grant execute on function public.mail_rate_view(uuid, text), public.mail_rate(uuid, text, integer, text) to service_role;

-- Daily: what nobody needs any more. Sent mail keeps its trace for 90 days, without the content after 30.
create or replace function public.mail_cleanup()
returns void language sql security definer set search_path = '' as $$
  delete from public.item_views where seen_at < now() - interval '1 day';
  delete from public.mail_outbox where status <> 'queued' and created_at < now() - interval '90 days';
  update public.mail_outbox set data = '{}' where status <> 'queued' and created_at < now() - interval '30 days' and data <> '{}';
  delete from public.mail_inbound where status <> 'queued' and created_at < now() - interval '30 days';
  delete from public.mail_suppressions where org_id is null and created_at < now() - interval '30 days';
$$;
revoke execute on function public.mail_cleanup() from public, anon, authenticated;
grant execute on function public.mail_cleanup() to service_role;
