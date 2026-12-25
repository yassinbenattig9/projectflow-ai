-- Customers without an account: contact tickets everywhere, the public portal (/p/<slug>), the website widget.
-- Portal and email traffic comes in through the API with the service role. anon has no access to any table or function here.
--
-- ═════════════════════════════════════════════ for the mail builder (service role only)
--   contact_ticket_create(org, email, name, title, body, source)  → ticket id, or NULL when the contact is blocked (drop it silently).
--   contact_ticket_reply(org, ticket, email, body)                → comment id, or NULL when the contact is blocked.
--     Raises 'this address does not own the ticket', 'this request was cancelled: send a new one' or
--     'closed more than 14 days ago: open a new ticket instead'. A reply reopens a waiting, resolved or recently closed ticket.
-- Mail to contacts is queued here for every source (portal, widget, email, staff): ticket_received ('received:<ticket>'),
-- ticket_reply ('reply:<comment>'), ticket_resolved ('resolved:<ticket>:<reopen count>'). Nobody else should send those for a contact ticket.
-- @exposes: contact_merge, contact_revoke_links

-- ═════════════════════════════════════════════ columns
alter table public.contacts
  add column lang text check (lang in ('en', 'fr')),                       -- the language they last used on the portal
  add column merged_into uuid references public.contacts on delete cascade, -- a merged duplicate stays as an alias of its address
  add column verified_at timestamptz,                                       -- they proved the address is theirs: used a portal link, or sent authenticated mail
  add column search text generated always as (lower(full_name || ' ' || email || ' ' || coalesce(company, ''))) stored,
  add constraint contacts_not_merged_into_self check (merged_into <> id);
create index on public.contacts (merged_into);
drop trigger audit on public.contacts;
create trigger audit after insert or update or delete on public.contacts for each row execute function public.audit_row('id', 'verified_at');

alter table public.tickets
  add column source text not null default 'app' check (source ~ '^[a-z_]{2,20}$'), -- app, portal, widget, email…
  drop constraint tickets_has_requester,
  add constraint tickets_has_requester check (num_nonnulls(requester_id, contact_id) = 1);
grant insert (contact_id) on public.tickets to authenticated; -- staff only: checked in tickets_before_insert

alter table public.ticket_comments add column imported_by uuid references public.profiles (id); -- set by the importer: who imported a comment shown under someone else's name
create index on public.ticket_comments (imported_by) where imported_by is not null;
alter table public.ticket_comments
  alter column author_id drop not null,
  add column contact_id uuid references public.contacts,
  add constraint ticket_comments_one_author check (num_nonnulls(author_id, contact_id) = 1),
  add constraint ticket_comments_contact_public check (contact_id is null or not is_internal);
create index on public.ticket_comments (contact_id);

alter table public.ticket_events add column contact_id uuid references public.contacts; -- the contact who did it (actor_id is null then)
create index on public.ticket_events (contact_id);

alter table public.attachments
  alter column uploaded_by drop not null,
  add column contact_id uuid references public.contacts,
  add column shared boolean not null default false, -- a staff file on a contact ticket stays internal until someone shares it
  add constraint attachments_one_uploader check (num_nonnulls(uploaded_by, contact_id) = 1);
create index on public.attachments (contact_id);
grant update (shared) on public.attachments to authenticated;
create policy attachments_share on public.attachments for update to authenticated
  using (org_id in (select public.staff_orgs()) and entity_type = 'ticket')
  with check (org_id in (select public.staff_orgs()) and entity_type = 'ticket');

-- An approver named on a contact's ticket sees who is asking.
create policy contacts_approver_read on public.contacts for select to authenticated
  using (id in (select t.contact_id from public.tickets t where t.id in (select public.my_approval_tickets())));

-- ═════════════════════════════════════════════ ticket policies: staff may file for someone else; only staff write to a contact
drop policy tickets_insert on public.tickets;
create policy tickets_insert on public.tickets for insert to authenticated
  with check ((requester_id = (select auth.uid()) and public.is_member(org_id)) or public.is_staff(org_id));

drop policy comments_insert on public.ticket_comments;
create policy comments_insert on public.ticket_comments for insert to authenticated with check (
  author_id = (select auth.uid())
  and exists (select 1 from public.tickets t where t.id = ticket_id
              and ((not is_internal and t.contact_id is null) or public.is_staff(t.org_id))));

-- ═════════════════════════════════════════════ portal settings (off by default)
create table public.portal_settings (
  org_id uuid primary key references public.organizations on delete cascade,
  enabled boolean not null default false,
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 3 and 40),
  accent text not null default '#0e1a2b' check (accent ~ '^#[0-9a-f]{6}$'),
  -- shortcut: a small raster image kept in the row, no public bucket needed; move to Storage if logos must be larger
  logo text check (char_length(logo) <= 150000 and logo ~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$'),
  welcome text not null default '' check (char_length(welcome) <= 500),
  welcome_fr text not null default '' check (char_length(welcome_fr) <= 500),
  field_ids uuid[] not null default '{}' check (cardinality(field_ids) <= 20),           -- custom fields the public form asks for
  widget_domains text[] not null default '{}' check (cardinality(widget_domains) <= 20)  -- sites that may embed the form
);
alter table public.portal_settings enable row level security;
revoke all on public.portal_settings from anon, authenticated;
grant select on public.portal_settings to authenticated;
grant insert (org_id, enabled, slug, accent, logo, welcome, welcome_fr, field_ids, widget_domains),
  update (enabled, slug, accent, logo, welcome, welcome_fr, field_ids, widget_domains) on public.portal_settings to authenticated;
create policy portal_settings_read on public.portal_settings for select to authenticated using (org_id in (select public.staff_orgs()));
create policy portal_settings_insert on public.portal_settings for insert to authenticated with check (public.my_role(org_id) = 'admin');
create policy portal_settings_update on public.portal_settings for update to authenticated
  using (public.my_role(org_id) = 'admin') with check (public.my_role(org_id) = 'admin');
create trigger audit after insert or update or delete on public.portal_settings for each row execute function public.audit_row('org_id', 'logo');

-- /p/<slug> is a public address with a logo: words that pass for the platform or a well-known brand can't be taken.
-- shortcut: a fixed list of what phishing imitates most; the report link on every portal covers the rest.
create function public.portal_slug_reserved(p_slug text)
returns boolean language sql immutable set search_path = '' as $$
  select p_slug = any (array['admin', 'administrator', 'root', 'system', 'official', 'api', 'app', 'www', 'mail', 'email', 'help', 'support', 'contact', 'security',
      'login', 'signin', 'sign-in', 'signup', 'sign-up', 'account', 'accounts', 'password', 'verify', 'billing', 'payment', 'payments', 'status', 'legal', 'privacy', 'portal'])
    or replace(p_slug, '-', '') ~ ('projectflow|microsoft|office365|outlook|google|gmail|icloud|paypal|facebook|instagram|whatsapp|linkedin|netflix|mastercard|coinbase|binance'
      || '|docusign|dropbox|salesforce|creditagricole|bnpparibas|societegenerale|banquepostale|boursorama|laposte|chronopost|colissimo|impots|franceconnect')
    or string_to_array(p_slug, '-') && array['apple', 'amazon', 'aws', 'stripe', 'github', 'visa', 'amex', 'revolut', 'dhl', 'fedex', 'ups', 'ameli', 'ants', 'gouv', 'urssaf'];
$$;
revoke execute on function public.portal_slug_reserved(text) from public, anon, authenticated;

create function public.portal_settings_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare d text;
begin
  if new.enabled and not public.org_has(new.org_id, 'portal') then raise exception 'Your plan does not include the customer portal'; end if;
  if (tg_op = 'INSERT' or new.slug <> old.slug) and public.portal_slug_reserved(new.slug) then raise exception 'This address is reserved. Choose one with your own company name.'; end if;
  foreach d in array new.widget_domains loop
    -- these values go into a Content-Security-Policy header
    if d !~ '^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' and d !~ '^localhost(:\d{2,5})?$' then
      raise exception 'Enter sites as plain domains, for example www.example.com';
    end if;
  end loop;
  -- a Person field would list the workspace's members to the public
  if exists (select 1 from unnest(new.field_ids) f where not exists (
      select 1 from public.field_defs x where x.id = f and x.org_id = new.org_id and x.application_id is null and x.type <> 'user')) then
    raise exception 'This field cannot be shown on the portal';
  end if;
  return new;
end $$;
revoke execute on function public.portal_settings_guard() from public, anon, authenticated;
create trigger portal_settings_guard before insert or update on public.portal_settings for each row execute function public.portal_settings_guard();

-- ═════════════════════════════════════════════ public articles: an explicit choice by a manager, never the default
alter table public.kb_articles add column is_public boolean not null default false;
grant insert (is_public), update (is_public) on public.kb_articles to authenticated;
create index on public.kb_articles (org_id) where is_public;
create function public.kb_articles_public()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.audience <> 'everyone' then new.is_public := false; end if; -- staff-only again means off the portal
  if new.is_public and (tg_op = 'INSERT' or not old.is_public) and auth.uid() is not null and not public.is_lead(new.org_id) then
    raise exception 'only a manager can make an article public';
  end if;
  return new;
end $$;
revoke execute on function public.kb_articles_public() from public, anon, authenticated;
create trigger kb_articles_public before insert or update on public.kb_articles for each row execute function public.kb_articles_public();

-- ═════════════════════════════════════════════ secret links: one contact's key to their own requests (stored hashed)
create table public.contact_links (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations on delete cascade,
  contact_id uuid not null references public.contacts on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days',
  revoked_at timestamptz,
  last_used_at timestamptz
);
create index on public.contact_links (org_id);
create index on public.contact_links (contact_id);
alter table public.contact_links enable row level security;
revoke all on public.contact_links from anon, authenticated;
grant select (id, org_id, contact_id, created_at, expires_at, revoked_at, last_used_at) on public.contact_links to authenticated;
create policy contact_links_read on public.contact_links for select to authenticated using (org_id in (select public.staff_orgs()));

-- A fresh link for a contact, as a path on the web app; null while the portal is off. The key sits after '#': it never reaches a server log.
create function public.contact_link(p_contact uuid, p_ticket uuid default null)
returns text language plpgsql security definer set search_path = '' as $$
declare
  c public.contacts;
  v_slug text;
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  select * into c from public.contacts where id = p_contact;
  select slug into v_slug from public.portal_settings where org_id = c.org_id and enabled and public.org_has(org_id, 'portal');
  if v_slug is null then return null; end if;
  delete from public.contact_links where contact_id = c.id and expires_at < now();
  insert into public.contact_links (org_id, contact_id, token_hash) values (c.org_id, c.id, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'));
  return '/p/' || v_slug || '/requests' || coalesce('/' || p_ticket, '') || '#' || v_token;
end $$;

create function public.contact_revoke_links(p_contact uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not exists (select 1 from public.contacts where id = p_contact and public.is_staff(org_id)) then raise exception 'Contact not found'; end if;
  update public.contact_links set revoked_at = now() where contact_id = p_contact and revoked_at is null and expires_at > now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.contact_link(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.contact_revoke_links(uuid) from public, anon;
grant execute on function public.contact_revoke_links(uuid) to authenticated;

-- Queue a mail to the contact of a ticket. Only ever called with public content.
-- Anyone can type any address in the portal form. Until its owner has proved it is theirs, the automatic confirmation carries none of the
-- form's text, and in later mail (a rule may quote the title or the name) that text can't turn into a link.
create function public.contact_mail(t public.tickets, p_template text, p_dedupe text, p_data jsonb default '{}')
returns void language plpgsql security definer set search_path = '' as $$
declare c public.contacts; v_title text := t.title; v_body text := p_data->>'body'; v_from text; v_to text;
begin
  select * into c from public.contacts where id = t.contact_id and not is_blocked;
  if c.id is null then return; end if;
  if c.verified_at is null then
    foreach v_from in array array[t.title, c.full_name] loop
      v_to := regexp_replace(v_from, '([.:/@])', '\1' || chr(8288), 'g'); -- a word joiner: looks the same, is no address
      if v_to <> v_from then v_body := replace(v_body, v_from, v_to); v_title := replace(v_title, v_from, v_to); end if;
    end loop;
    if p_template = 'ticket_received' then v_title := null; end if;
    c.full_name := null;
  end if;
  perform public.mail_enqueue(t.org_id, c.email, p_template, c.lang, jsonb_strip_nulls(p_data || jsonb_build_object('body', v_body,
    'ticket_id', t.id, 'number', t.number, 'title', v_title, 'name', c.full_name, 'path', public.contact_link(c.id, t.id))), p_dedupe);
end $$;
revoke execute on function public.contact_mail(public.tickets, text, text, jsonb) from public, anon, authenticated;

-- ═════════════════════════════════════════════ ticket triggers
-- before insert: as in 20261224000110_sla_hours.sql, plus staff filing for a member or a contact
create or replace function public.tickets_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare sla public.sla_policies;
begin
  if not public.is_system() then
    if new.contact_id is not null or new.requester_id is distinct from auth.uid() then
      if not public.is_staff(new.org_id) then raise exception 'requester must be the current user'; end if;
      if new.requester_id is not null
         and not exists (select 1 from public.memberships where org_id = new.org_id and user_id = new.requester_id) then
        raise exception 'this person is not a member of the workspace';
      end if;
    end if;
    new.status := 'new'; new.assignee_id := null; new.rating := null; new.rating_comment := null;
    new.created_at := now(); new.resolved_at := null; new.closed_at := null; new.first_response_at := null;
    new.first_response_due := null; new.resolution_due := null; new.escalated_at := null; new.reopen_count := 0;
    new.estimated_minutes := null; new.ai_confidence := null; new.ai_reasoning := null; new.ai_summary := null;
  end if;
  if new.contact_id is not null
     and not exists (select 1 from public.contacts where id = new.contact_id and org_id = new.org_id and merged_into is null) then
    raise exception 'unknown contact';
  end if;
  perform public.check_ticket_refs(new.org_id, new.application_id, new.intervention_type_id);
  new.status_changed_at := new.created_at;
  update public.organizations set ticket_seq = ticket_seq + 1 where id = new.org_id returning ticket_seq into new.number;
  select * into sla from public.sla_policies where org_id = new.org_id and priority = new.priority;
  new.first_response_due := coalesce(new.first_response_due, public.sla_due(new.org_id, sla.business_hours, new.created_at, sla.first_response_minutes));
  new.resolution_due := coalesce(new.resolution_due, public.sla_due(new.org_id, sla.business_hours, new.created_at, sla.resolution_minutes));
  if new.estimated_minutes is null then
    select default_minutes into new.estimated_minutes from public.intervention_types where id = new.intervention_type_id;
    new.estimated_minutes := coalesce(new.estimated_minutes, 60);
  end if;
  return new;
end $$;

-- after insert: as in 20261220000001_core.sql, crediting whoever really opened it, and telling a contact we have it
create or replace function public.tickets_after_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_who uuid := case when not public.is_system() then auth.uid() end;
begin
  insert into public.ticket_events (ticket_id, actor_id, contact_id, type, to_value)
  values (new.id, coalesce(v_who, new.requester_id), case when v_who is null then new.contact_id end, 'created', new.status::text);
  perform public.notify(new.org_id, new.requester_id, 'ticket_created', 'Ticket TCK-' || new.number || ' received', new.title, 'ticket', new.id);
  if new.contact_id is not null then perform public.contact_mail(new, 'ticket_received', 'received:' || new.id); end if;
  if new.status = 'new' then perform public.assign_ticket(new.id); end if;
  return null;
end $$;

-- before update: as in 20261220000002_hardening.sql, null-safe, with the contact acting as the requester.
-- pf.contact is set by contact_status() around a contact's own change; clients have no way to set it.
create or replace function public.tickets_before_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_actor text;
  v_staff boolean := public.is_staff(old.org_id);
  v_lead boolean := public.is_lead(old.org_id);
  v_requester boolean := coalesce(old.requester_id = auth.uid(), false); -- never null: a null would skip the checks below
  v_contact boolean := coalesce(old.contact_id::text = current_setting('pf.contact', true), false);
begin
  if old.org_id <> new.org_id or old.requester_id is distinct from new.requester_id or old.number <> new.number
     or (old.contact_id is distinct from new.contact_id and not public.is_system()) then -- system: contact_merge
    raise exception 'immutable ticket fields';
  end if;

  if not public.is_system() then
    if not (v_lead or (v_staff and coalesce(old.assignee_id = auth.uid(), false)))
       and (new.title, new.description, new.priority, new.application_id, new.intervention_type_id)
        is distinct from (old.title, old.description, old.priority, old.application_id, old.intervention_type_id) then
      raise exception 'only the assigned engineer or a manager can edit ticket details';
    end if;
    if not v_lead and public.priority_weight(new.priority) < public.priority_weight(old.priority) then
      raise exception 'only a manager can lower a priority'; -- lowering widens the SLA window
    end if;
    if not v_staff and new.assignee_id is distinct from old.assignee_id then
      raise exception 'only support staff can take a ticket';
    end if;
    if v_staff and not v_lead and new.assignee_id is distinct from old.assignee_id
       and not (old.assignee_id is null and new.assignee_id = auth.uid()) then
      raise exception 'only managers can reassign tickets';
    end if;
    if (new.rating, new.rating_comment) is distinct from (old.rating, old.rating_comment) and not (v_requester and new.status = 'closed') then
      raise exception 'only the requester can rate a closed ticket';
    end if;
  end if;

  if (new.application_id, new.intervention_type_id) is distinct from (old.application_id, old.intervention_type_id) then
    perform public.check_ticket_refs(new.org_id, new.application_id, new.intervention_type_id);
  end if;
  if new.assignee_id is distinct from old.assignee_id and new.assignee_id is not null
     and not exists (select 1 from public.memberships where org_id = new.org_id and user_id = new.assignee_id and role <> 'requester') then
    raise exception 'tickets can only be assigned to support staff of this organization';
  end if;
  if new.priority is distinct from old.priority then
    -- new priority, new SLA window, counted from creation
    select new.created_at + make_interval(mins => first_response_minutes), new.created_at + make_interval(mins => resolution_minutes)
      into new.first_response_due, new.resolution_due
    from public.sla_policies where org_id = new.org_id and priority = new.priority;
    -- a raised priority or a deadline that is no longer missed re-arms escalation
    if public.priority_weight(new.priority) > public.priority_weight(old.priority) or new.resolution_due > now() then
      new.escalated_at := null;
    end if;
  end if;

  if new.status is distinct from old.status then
    v_actor := case
      when v_contact and public.ticket_transition_allowed(old.status, new.status, 'requester') then 'requester'
      when public.is_system() then 'system'
      when v_requester and public.ticket_transition_allowed(old.status, new.status, 'requester') then 'requester'
      when v_staff and (v_lead or old.assignee_id = auth.uid() or new.assignee_id = auth.uid()) then 'staff'
      else 'none' end;
    if not (public.ticket_transition_allowed(old.status, new.status, v_actor)
            or (v_lead and public.ticket_transition_allowed(old.status, new.status, 'requester'))) then
      raise exception 'transition % → % not allowed', old.status, new.status using errcode = 'P0001';
    end if;
    if old.status = 'closed' and v_actor <> 'system' and old.closed_at < now() - interval '14 days' then
      raise exception 'closed more than 14 days ago: open a new ticket instead';
    end if;
    new.status_changed_at := now();
    if new.status = 'resolved' then new.resolved_at := now(); end if;
    if new.status = 'closed' then new.closed_at := now(); end if;
    if old.status in ('resolved', 'closed') and new.status = 'in_progress' then
      new.reopen_count := old.reopen_count + 1; new.resolved_at := null; new.closed_at := null; new.escalated_at := null;
    end if;
    if new.status = 'queued' and old.assignee_id is not null then
      -- only an owner handing it back is kept off it; a manager re-pooling it excludes no one
      new.released_by := case when old.assignee_id = auth.uid() then old.assignee_id end;
      new.assignee_id := null;
    end if;
  end if;

  if new.assignee_id is not null and new.assignee_id is distinct from old.assignee_id and new.status in ('new', 'queued') then
    new.status := 'assigned';
  end if;
  if new.assignee_id is not null then new.released_by := null; end if;
  if new.status = 'assigned' and new.assignee_id is null then
    raise exception 'an assigned ticket needs an owner';
  end if;
  return new;
end $$;

-- after update: as in 20261220000002_hardening.sql, plus the contact as actor and a "solved" mail.
-- Routing and other system moves inside someone's request are credited to nobody, not to that person.
create or replace function public.tickets_after_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_who uuid := auth.uid();
  v_actor uuid := case when not public.is_system() then auth.uid() end;
  v_contact uuid;
  l record;
begin
  if new.status is distinct from old.status then
    if new.contact_id::text = current_setting('pf.contact', true) and public.ticket_transition_allowed(old.status, new.status, 'requester') then
      v_contact := new.contact_id;
    end if;
    insert into public.ticket_events (ticket_id, actor_id, contact_id, type, from_value, to_value)
    values (new.id, v_actor, v_contact, 'status', old.status::text, new.status::text);
    if new.requester_id is distinct from v_who then
      perform public.notify(new.org_id, new.requester_id, 'ticket_status',
        'TCK-' || new.number || ' is now ' || replace(new.status::text, '_', ' '), new.title, 'ticket', new.id);
    end if;
    if new.assignee_id is not null and new.assignee_id is distinct from v_who and new.status in ('in_progress', 'closed', 'cancelled') then
      perform public.notify(new.org_id, new.assignee_id, 'ticket_status',
        'TCK-' || new.number || ' is now ' || replace(new.status::text, '_', ' '), new.title, 'ticket', new.id);
    end if;
    if new.status = 'resolved' and new.contact_id is not null then
      perform public.contact_mail(new, 'ticket_resolved', 'resolved:' || new.id || ':' || new.reopen_count);
    end if;
  end if;
  if new.assignee_id is distinct from old.assignee_id and new.assignee_id is not null then
    insert into public.ticket_events (ticket_id, actor_id, type, from_value, to_value)
    values (new.id, v_actor, 'assigned', old.assignee_id::text, new.assignee_id::text);
    perform public.notify(new.org_id, new.assignee_id, 'ticket_assigned', 'New ticket TCK-' || new.number, new.title, 'ticket', new.id);
  end if;
  if new.priority is distinct from old.priority then
    insert into public.ticket_events (ticket_id, actor_id, type, from_value, to_value)
    values (new.id, v_actor, 'priority', old.priority::text, new.priority::text);
  end if;
  if new.status = 'queued' and old.status in ('assigned', 'in_progress') then
    -- released by its owner (released_by keeps it from bouncing back); the freed capacity may fit other tickets too
    perform public.drain_queue(new.org_id);
    if (select assignee_id from public.tickets where id = new.id) is null then
      for l in select user_id from public.memberships where org_id = new.org_id and role in ('manager', 'admin') loop
        perform public.notify(new.org_id, l.user_id, 'ticket_escalated', 'TCK-' || new.number || ' was handed back',
          'No other qualified engineer is free: assign it by hand', 'ticket', new.id);
      end loop;
    end if;
  elsif old.status in ('assigned', 'in_progress', 'pending_user') and new.status in ('resolved', 'closed', 'cancelled') then
    perform public.drain_queue(new.org_id);
  end if;
  return null;
end $$;

-- comments: as in 20261220000001_core.sql, null-safe. An internal note never gets past the first insert: no mail, no notice to the requester.
create or replace function public.comments_after_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  t public.tickets;
  v_prev text := coalesce(current_setting('pf.system', true), '');
  v_from_requester boolean;
begin
  select * into t from public.tickets where id = new.ticket_id;
  v_from_requester := new.contact_id is not null or coalesce(new.author_id = t.requester_id, false);
  insert into public.ticket_events (ticket_id, actor_id, contact_id, type, to_value)
  values (new.ticket_id, new.author_id, new.contact_id, case when new.is_internal then 'note' else 'comment' end, null);
  if not new.is_internal and not v_from_requester then
    if t.first_response_at is null then
      perform set_config('pf.system', 'on', true);
      update public.tickets set first_response_at = now() where id = t.id;
      perform set_config('pf.system', v_prev, true);
    end if;
    perform public.notify(t.org_id, t.requester_id, 'ticket_comment', 'New reply on TCK-' || t.number, left(new.body, 140), 'ticket', t.id);
    if t.contact_id is not null then
      perform public.contact_mail(t, 'ticket_reply', 'reply:' || new.id, jsonb_build_object('body', new.body,
        'author', (select split_part(full_name, ' ', 1) from public.profiles where id = new.author_id))); -- first name only outside the company
    end if;
  elsif v_from_requester then
    perform public.notify(t.org_id, t.assignee_id, 'ticket_comment', 'Requester replied on TCK-' || t.number, left(new.body, 140), 'ticket', t.id);
  end if;
  return null;
end $$;

-- ═════════════════════════════════════════════ automations: a contact is the requester
create or replace function public.automation_facts(p_kind text, p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case p_kind
  when 'ticket' then (
    select jsonb_build_object('org', t.org_id, 'priority', t.priority, 'status', t.status, 'application', t.application_id,
      'intervention_type', t.intervention_type_id, 'requester', t.requester_id, 'assignee', t.assignee_id,
      'requester_name', coalesce((select full_name from public.profiles where id = t.requester_id),
                                 (select coalesce(nullif(full_name, ''), email) from public.contacts where id = t.contact_id)),
      'team', (select coalesce(jsonb_agg(tm.team_id), '[]') from public.team_members tm where tm.org_id = t.org_id and tm.user_id = t.assignee_id),
      'title', t.title, 'description', t.description, 'number', t.number, 'ref', 'TCK-' || lpad(t.number::text, greatest(4, length(t.number::text)), '0'))
    from public.tickets t where t.id = p_id)
  when 'task' then (
    select jsonb_build_object('org', k.org_id, 'priority', k.priority, 'status', k.status, 'project', k.project_id,
      'assignee', (select coalesce(jsonb_agg(a.user_id), '[]') from public.task_assignees a where a.task_id = k.id),
      'team', (select coalesce(jsonb_agg(distinct tm.team_id), '[]') from public.task_assignees a
               join public.team_members tm on tm.user_id = a.user_id and tm.org_id = k.org_id where a.task_id = k.id),
      'label', (select coalesce(jsonb_agg(l.label_id), '[]') from public.task_labels l where l.task_id = k.id),
      'project_owner', (select p.owner_id from public.projects p where p.id = k.project_id),
      'title', k.title, 'description', k.description, 'ref', k.title)
    from public.tasks k where k.id = p_id)
  when 'project' then (
    select jsonb_build_object('org', p.org_id, 'project', p.id, 'project_owner', p.owner_id, 'title', p.title,
      'description', p.description, 'ref', p.title)
    from public.projects p where p.id = p_id)
  end;
$$;

create or replace function public.automation_render(p_text text, f jsonb, p_rule text)
returns text language sql stable security definer set search_path = '' as $$
  select replace(replace(replace(replace(replace(replace(replace(replace(coalesce(p_text, ''),
    '{ref}', coalesce(f->>'ref', '')),
    '{title}', coalesce(f->>'title', '')),
    '{requester}', coalesce(f->>'requester_name', '')),
    '{assignee}', coalesce((select string_agg(p.full_name, ', ' order by p.full_name) from public.profiles p
                            where p.id::text = any (public.automation_values(f->'assignee'))), '')),
    '{priority}', coalesce(f->>'priority', '')),
    '{status}', replace(coalesce(f->>'status', ''), '_', ' ')),
    '{project}', coalesce((select title from public.projects where id = (f->>'project')::uuid), '')),
    '{rule}', coalesce(p_rule, ''));
$$;

create or replace function public.automation_on_comment()
returns trigger language plpgsql security definer set search_path = '' as $$
declare t public.tickets;
begin
  if new.is_internal then return null; end if;
  select * into t from public.tickets where id = new.ticket_id;
  perform public.automation_dispatch(t.org_id, 'comment_added', 'ticket', t.id, jsonb_build_object('by',
    case when new.contact_id is not null or new.author_id = t.requester_id then 'requester'
         when exists (select 1 from public.memberships where org_id = t.org_id and user_id = new.author_id and role <> 'requester') then 'staff'
         else 'other' end));
  return null;
end $$;

-- ═════════════════════════════════════════════ autopilot: similar resolved tickets
-- As in 20261224000120_autopilot.sql, null-safe. A reply to a contact may only learn from that contact's own past requests:
-- other people's tickets, colleagues' included, must not end up in a mail that leaves the company.
create or replace function public.autopilot_similar(p_ticket uuid, p_limit integer default 5)
returns table (id uuid, number integer, title text, description text, resolution text, rank real)
language sql stable set search_path = '' as $$
  with q as (
    select x.id, x.org_id, x.contact_id,
           to_tsquery('simple'::regconfig, array_to_string(array(select w || ':*' from unnest(k.terms[1:24]) w), ' | ')) tsq
    from public.tickets x
    cross join lateral (select public.kb_terms(x.title || ' ' || x.description) terms) k
    where x.id = p_ticket and cardinality(k.terms) > 0
  )
  select s.id, s.number, s.title, left(s.description, 1500), r.body, ts_rank(v.doc, q.tsq)::real
  from q
  join public.tickets s on s.org_id = q.org_id and s.id <> q.id and s.status in ('resolved', 'closed')
    and (q.contact_id is null or s.contact_id = q.contact_id)
  cross join lateral (select to_tsvector('simple'::regconfig, public.kb_fold(s.title || ' ' || s.description)) doc) v
  join lateral (
    select c.body from public.ticket_comments c
    where c.ticket_id = s.id and not c.is_internal and c.contact_id is null and c.author_id is distinct from s.requester_id
    order by c.created_at desc limit 1
  ) r on true
  where v.doc @@ q.tsq
  order by 6 desc, s.resolved_at desc nulls last
  limit least(greatest(coalesce(p_limit, 5), 1), 5);
$$;

-- ═════════════════════════════════════════════ autopilot: auto mode
-- 'none': looked at, nothing in the knowledge base relates to it (no draft). Each ticket is looked at once, so it never blocks the queue.
alter table public.autopilot_runs
  drop constraint autopilot_runs_outcome_check,
  add constraint autopilot_runs_outcome_check check (outcome in ('drafted', 'sent', 'auto_sent', 'discarded', 'none')),
  alter column draft drop not null,
  add constraint autopilot_runs_has_draft check (draft is not null or outcome = 'none');

-- Tickets waiting for their one automatic answer: the first of every workspace, then the second of each… and among equals the
-- workspace served longest ago, so a flooded workspace never delays the others.
create function public.autopilot_due(p_limit integer)
returns table (id uuid, org_id uuid, title text, description text, status public.ticket_status, requester_id uuid, contact_id uuid, assignee_id uuid, min_confidence real, author uuid)
language sql stable security definer set search_path = '' as $$
  select t.id, t.org_id, t.title, t.description, t.status, t.requester_id, t.contact_id, t.assignee_id, s.min_confidence, coalesce(t.assignee_id, s.updated_by)
  from public.autopilot_settings s
  cross join lateral (select max(r.created_at) as at from public.autopilot_runs r where r.org_id = s.org_id) served
  cross join lateral (
    select x.*, row_number() over (order by x.created_at, x.id) as turn from public.tickets x
    where x.org_id = s.org_id and x.status in ('new', 'queued', 'assigned') and x.first_response_at is null and x.created_at >= now() - interval '2 days'
      and not exists (select 1 from public.autopilot_runs r where r.ticket_id = x.id)
    order by x.created_at, x.id limit 100) t
  where s.mode = 'auto_reply' and public.org_has(s.org_id, 'autopilot')
  order by t.turn, served.at nulls first, s.org_id limit least(greatest(p_limit, 1), 500);
$$;
revoke execute on function public.autopilot_due(integer) from public, anon, authenticated;
grant execute on function public.autopilot_due(integer) to service_role;

-- As in 20261224000120_autopilot.sql, except: nothing is sent by itself to a contact who never proved the address is theirs. Null, and the
-- draft stays for a person to read.
create or replace function public.autopilot_auto_send(p_run uuid, p_author uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r public.autopilot_runs; v_comment uuid; v_prev text := coalesce(current_setting('pf.automation', true), '');
begin
  select * into r from public.autopilot_runs where id = p_run and outcome = 'drafted' for update;
  if not found then return null; end if;
  if exists (select 1 from public.tickets t join public.contacts c on c.id = t.contact_id where t.id = r.ticket_id and c.verified_at is null) then return null; end if;
  if not exists (select 1 from public.memberships m where m.org_id = r.org_id and m.user_id = p_author and m.role <> 'requester') then
    raise exception 'autopilot author must be staff of the ticket''s organization';
  end if;
  perform set_config('pf.automation', 'Autopilot', true);
  insert into public.ticket_comments (ticket_id, author_id, body) values (r.ticket_id, p_author, r.draft) returning id into v_comment;
  perform set_config('pf.automation', v_prev, true);
  update public.autopilot_runs set outcome = 'auto_sent', decided_at = now(), comment_id = v_comment where id = p_run;
  return v_comment;
end $$;

-- ═════════════════════════════════════════════ what a contact may do (internal helpers; callers have checked who it is)
-- The contact behind an address; a merged duplicate leads to the contact it was merged into.
create function public.contact_by_email(p_org uuid, p_email text)
returns public.contacts language sql stable security definer set search_path = '' as $$
  select k.* from public.contacts c join public.contacts k on k.id = coalesce(c.merged_into, c.id)
  where c.org_id = p_org and c.email = lower(btrim(p_email));
$$;

create function public.contact_status(p_ticket uuid, p_contact uuid, p_to public.ticket_status)
returns void language plpgsql security definer set search_path = '' as $$
declare v_sys text := coalesce(current_setting('pf.system', true), '');
begin
  perform set_config('pf.contact', p_contact::text, true);
  perform set_config('pf.system', 'on', true);
  update public.tickets set status = p_to where id = p_ticket and status <> p_to;
  perform set_config('pf.contact', '', true);
  perform set_config('pf.system', v_sys, true);
end $$;

-- A contact's message. It puts a waiting, solved or recently closed request back to work, unless an approval holds it.
create function public.contact_comment(t public.tickets, p_contact uuid, p_body text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_body text := left(btrim(coalesce(p_body, '')), 20000);
begin
  if v_body = '' then raise exception 'Write a message first'; end if;
  if t.status = 'cancelled' then raise exception 'this request was cancelled: send a new one'; end if;
  if t.status = 'closed' and t.closed_at < now() - interval '14 days' then
    raise exception 'closed more than 14 days ago: open a new ticket instead';
  end if;
  insert into public.ticket_comments (ticket_id, contact_id, body) values (t.id, p_contact, v_body) returning id into v_id;
  if t.status in ('pending_user', 'resolved', 'closed') and public.approval_gate(t) is null then
    perform public.contact_status(t.id, p_contact, 'in_progress');
  end if;
  return v_id;
end $$;
revoke execute on function public.contact_by_email(uuid, text), public.contact_status(uuid, uuid, public.ticket_status),
  public.contact_comment(public.tickets, uuid, text) from public, anon, authenticated;

create function public.contact_ticket_create(p_org uuid, p_email text, p_name text, p_title text, p_body text, p_source text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  c public.contacts;
  v_title text := left(btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g')), 200);
  v_sys text := coalesce(current_setting('pf.system', true), '');
  v_id uuid;
begin
  perform public.contact_upsert(p_org, p_email, p_name);
  c := public.contact_by_email(p_org, p_email);
  if c.is_blocked then return null; end if;
  if char_length(v_title) < 3 then v_title := left('Request from ' || coalesce(nullif(c.full_name, ''), c.email), 200); end if;
  perform set_config('pf.system', 'on', true);
  insert into public.tickets (org_id, contact_id, title, description, source)
  values (p_org, c.id, v_title, left(btrim(coalesce(p_body, '')), 20000), coalesce(p_source, 'email')) returning id into v_id;
  perform set_config('pf.system', v_sys, true);
  return v_id;
end $$;

create function public.contact_ticket_reply(p_org uuid, p_ticket uuid, p_email text, p_body text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare t public.tickets; c public.contacts := public.contact_by_email(p_org, p_email);
begin
  select * into t from public.tickets where id = p_ticket and org_id = p_org for update;
  if t.id is null or c.id is null or t.contact_id is distinct from c.id then raise exception 'this address does not own the ticket'; end if;
  if c.is_blocked then return null; end if;
  return public.contact_comment(t, c.id, p_body);
end $$;
revoke execute on function public.contact_ticket_create(uuid, text, text, text, text, text),
  public.contact_ticket_reply(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.contact_ticket_create(uuid, text, text, text, text, text),
  public.contact_ticket_reply(uuid, uuid, text, text) to service_role;

-- ═════════════════════════════════════════════ staff: file for someone else, merge duplicates
-- create_ticket_with_fields() for a member or a contact. Security invoker: the caller's RLS and the ticket triggers decide.
create function public.create_ticket_for(
  p_org uuid, p_requester uuid, p_contact uuid, p_title text, p_description text, p_priority public.priority,
  p_application uuid, p_type uuid, p_fields jsonb
) returns uuid language plpgsql set search_path = '' as $$
declare v_id uuid;
begin
  insert into public.tickets (org_id, requester_id, contact_id, title, description, priority, application_id, intervention_type_id)
  values (p_org, p_requester, p_contact, p_title, coalesce(p_description, ''), coalesce(p_priority, 'normal'), p_application, p_type)
  returning id into v_id;
  perform public.set_ticket_fields(v_id, p_fields);
  return v_id;
end $$;
revoke execute on function public.create_ticket_for(uuid, uuid, uuid, text, text, public.priority, uuid, uuid, jsonb) from public, anon;
grant execute on function public.create_ticket_for(uuid, uuid, uuid, text, text, public.priority, uuid, uuid, jsonb) to authenticated;

-- p_drop's requests, messages and files move to p_keep. Its address stays as an alias, so later mail from it still finds the person.
create function public.contact_merge(p_keep uuid, p_drop uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare k public.contacts; d public.contacts; v_sys text := coalesce(current_setting('pf.system', true), '');
begin
  perform 1 from public.contacts where id in (p_keep, p_drop) order by id for update;
  select * into k from public.contacts where id = p_keep;
  select * into d from public.contacts where id = p_drop;
  if k.id is null or d.id is null or k.org_id <> d.org_id or not public.is_staff(k.org_id) then raise exception 'Contact not found'; end if;
  if k.id = d.id then raise exception 'Choose two different contacts'; end if;
  if k.merged_into is not null or d.merged_into is not null then raise exception 'This contact was already merged'; end if;
  perform set_config('pf.system', 'on', true);
  update public.tickets set contact_id = k.id where contact_id = d.id;
  update public.ticket_comments set contact_id = k.id where contact_id = d.id;
  update public.ticket_events set contact_id = k.id where contact_id = d.id;
  update public.attachments set contact_id = k.id where contact_id = d.id;
  perform set_config('pf.system', v_sys, true);
  update public.contact_links set revoked_at = now() where contact_id = d.id and revoked_at is null;
  update public.contacts set merged_into = k.id where id = d.id or merged_into = d.id;
  update public.contacts set full_name = coalesce(nullif(k.full_name, ''), d.full_name), company = coalesce(nullif(k.company, ''), d.company),
    is_blocked = k.is_blocked or d.is_blocked where id = k.id;
end $$;
revoke execute on function public.contact_merge(uuid, uuid) from public, anon;
grant execute on function public.contact_merge(uuid, uuid) to authenticated;

-- ═════════════════════════════════════════════ public traffic: rate limits shared by every API instance
create table public.portal_hits (
  key text not null check (char_length(key) <= 120), -- '<action>:<hash of the address>' or '<action>:<org>'; never a raw IP or email
  bucket timestamptz not null,
  used integer not null default 1,
  primary key (key, bucket)
);
create index on public.portal_hits (bucket);
alter table public.portal_hits enable row level security;
revoke all on public.portal_hits from anon, authenticated;

create function public.portal_allow(p_key text, p_limit integer, p_window_s integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  insert into public.portal_hits as h (key, bucket) values (p_key, to_timestamp(floor(extract(epoch from now()) / p_window_s) * p_window_s))
  on conflict (key, bucket) do update set used = h.used + 1 returning used into n;
  if random() < 0.01 then delete from public.portal_hits where bucket < now() - interval '2 days'; end if;
  return n <= p_limit;
end $$;

-- ═════════════════════════════════════════════ public reads
create function public.portal_by_slug(p_slug text)
returns public.portal_settings language sql stable security definer set search_path = '' as $$
  select s.* from public.portal_settings s where s.slug = p_slug and s.enabled and public.org_has(s.org_id, 'portal');
$$;

-- What the public page needs, and nothing else about the workspace. Null when there is no such portal.
create function public.portal_info(p_slug text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('org_id', s.org_id, 'name', o.name, 'accent', s.accent, 'logo', s.logo, 'welcome', s.welcome, 'welcome_fr', s.welcome_fr,
    'domains', to_jsonb(s.widget_domains), 'branding', public.org_has(s.org_id, 'branding'),
    'articles', exists (select 1 from public.kb_articles a where a.org_id = s.org_id and a.is_public and a.status = 'published' and a.audience = 'everyone'),
    'fields', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'label', d.label, 'label_fr', d.label_fr, 'help', d.help, 'type', d.type,
        'options', d.options, 'required', d.required) order by d.position, d.created_at)
      from public.field_defs d where d.id = any (s.field_ids) and d.org_id = s.org_id and d.is_active and d.type <> 'user'), '[]'))
  from public.portal_settings s join public.organizations o on o.id = s.org_id
  where s.slug = p_slug and s.enabled and public.org_has(s.org_id, 'portal');
$$;

-- Search over public articles (same ranking as kb_search); without words, the most read ones.
create function public.portal_search(p_slug text, p_query text, p_lang text)
returns table (slug text, title text, summary text, snippet text)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_org uuid := (public.portal_by_slug(p_slug)).org_id;
  v_terms text[] := public.kb_terms(left(p_query, 500));
  v_q tsquery;
begin
  if cardinality(v_terms) = 0 then
    return query select b.slug, b.title, b.summary, ''::text from (
      select distinct on (a.group_id) a.* from public.kb_articles a
      where a.org_id = v_org and a.is_public and a.status = 'published' and a.audience = 'everyone' order by a.group_id, (a.lang = p_lang) desc) b
      order by b.view_count desc, b.updated_at desc limit 6;
    return;
  end if;
  v_q := to_tsquery('simple'::regconfig, array_to_string(array(select x || ':*' from unnest(v_terms[1:24]) x), ' | '));
  return query
    select b.slug, b.title, b.summary, ts_headline('simple'::regconfig, public.kb_plain(b.body), v_q,
      'StartSel="", StopSel="", MaxWords=26, MinWords=10, MaxFragments=1')
    from (
      select distinct on (a.group_id) a.*, ts_rank(a.search, v_q) as score from public.kb_articles a
      where a.org_id = v_org and a.is_public and a.status = 'published' and a.audience = 'everyone' and a.search @@ v_q
      order by a.group_id, (a.lang = p_lang) desc, ts_rank(a.search, v_q) desc) b
    order by b.score desc, b.updated_at desc limit 6;
end $$;

create function public.portal_article(p_slug text, p_article text, p_lang text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.kb_articles; b public.kb_articles;
begin
  select x.* into a from public.kb_articles x where x.org_id = (public.portal_by_slug(p_slug)).org_id and x.slug = p_article
    and x.is_public and x.status = 'published' and x.audience = 'everyone';
  if a.id is null then return null; end if;
  -- the reader's language when that version is public too
  select x.* into b from public.kb_articles x where x.org_id = a.org_id and x.group_id = a.group_id and x.lang = p_lang
    and x.is_public and x.status = 'published' and x.audience = 'everyone';
  if b.id is not null then a := b; end if;
  update public.kb_articles set view_count = view_count + 1 where id = a.id;
  return jsonb_build_object('title', a.title, 'body', a.body, 'updated_at', a.updated_at, 'lang', a.lang);
end $$;

-- ═════════════════════════════════════════════ public writes
-- A new request. Returns the ticket, or null when it was dropped (blocked contact, double click): the API answers the same either way.
create function public.portal_submit(p_slug text, p_email text, p_name text, p_title text, p_body text, p_fields jsonb, p_lang text, p_source text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  s public.portal_settings := public.portal_by_slug(p_slug);
  c public.contacts;
  d public.field_defs;
  v jsonb;
  v_id uuid;
begin
  if s.org_id is null then raise exception 'This page is not available'; end if;
  for d in select * from public.field_defs x where x.id = any (s.field_ids) and x.org_id = s.org_id and x.is_active and x.required and x.type <> 'user' loop
    if coalesce(p_fields->(d.id::text), 'null') in ('null', '""', '[]', 'false') then raise exception 'Fill in every required field'; end if;
  end loop;
  c := public.contact_by_email(s.org_id, p_email);
  if exists (select 1 from public.tickets where contact_id = c.id and title = btrim(p_title) and description = btrim(p_body)
             and created_at > now() - interval '10 minutes') then return null; end if;
  if c.id is null then c.id := public.contact_upsert(s.org_id, p_email, p_name); end if;
  update public.contacts set lang = p_lang where id = c.id and p_lang in ('en', 'fr');
  v_id := public.contact_ticket_create(s.org_id, p_email, p_name, p_title, p_body, p_source);
  if v_id is null then return null; end if;
  for d in select * from public.field_defs x where x.id = any (s.field_ids) and x.org_id = s.org_id and x.is_active and x.type <> 'user' loop
    v := p_fields->(d.id::text);
    continue when coalesce(v, 'null') in ('null', '""', '[]', 'false');
    insert into public.ticket_field_values (ticket_id, field_id, value) values (v_id, d.id, v); -- field_value_check validates it
  end loop;
  return v_id;
end $$;

-- Mail the contact a link to their requests. Says nothing about whether the address is known.
create function public.portal_send_link(p_slug text, p_email text, p_lang text)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.contacts := public.contact_by_email((public.portal_by_slug(p_slug)).org_id, p_email);
begin
  if c.id is null or c.is_blocked then return; end if;
  perform public.mail_enqueue(c.org_id, c.email, 'notification', p_lang, jsonb_build_object(
    'title', case when p_lang = 'fr' then 'Votre lien pour suivre vos demandes' else 'Your link to follow your requests' end,
    'body', case when p_lang = 'fr' then 'Ce lien fonctionne pendant 30 jours. Toute personne qui l’a peut lire vos demandes : ne le partagez pas.'
                 else 'This link works for 30 days. Anyone who has it can read your requests, so keep it to yourself.' end,
    'path', public.contact_link(c.id)), null);
end $$;

-- Who holds a secret link. Raises when it is unknown, expired, revoked, for another workspace, or the contact is blocked.
create function public.portal_contact(p_slug text, p_token text)
returns public.contacts language plpgsql security definer set search_path = '' as $$
declare c public.contacts; v_link uuid;
begin
  select l.id into v_link from public.contact_links l
  where l.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') and l.revoked_at is null and l.expires_at > now()
    and l.org_id = (public.portal_by_slug(p_slug)).org_id;
  select k.* into c from public.contact_links l join public.contacts k on k.id = l.contact_id where l.id = v_link and not k.is_blocked;
  if c.id is null then raise exception 'This link no longer works. Ask for a new one.' using errcode = '28000'; end if;
  if c.verified_at is null then update public.contacts set verified_at = now() where id = c.id; end if; -- the link only ever went to this address
  update public.contact_links set last_used_at = now() where id = v_link and (last_used_at is null or last_used_at < now() - interval '5 minutes');
  return c;
end $$;

create function public.portal_status(p public.ticket_status)
returns text language sql immutable set search_path = '' as $$
  select case p when 'in_progress' then 'working' when 'pending_user' then 'waiting' when 'resolved' then 'solved'
    when 'closed' then 'closed' when 'cancelled' then 'cancelled' else 'received' end;
$$;

create function public.portal_tickets(p_slug text, p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.contacts := public.portal_contact(p_slug, p_token);
begin
  return jsonb_build_object('email', c.email, 'name', c.full_name, 'tickets', coalesce((
    select jsonb_agg(jsonb_build_object('id', t.id, 'number', t.number, 'title', t.title, 'status', public.portal_status(t.status),
      'created_at', t.created_at) order by t.created_at desc)
    from (select * from public.tickets where contact_id = c.id order by created_at desc limit 100) t), '[]'));
end $$;

-- One request with its public thread. Internal notes, staff files that weren't shared, the history and full names stay out.
create function public.portal_ticket(p_slug text, p_token text, p_ticket uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.contacts := public.portal_contact(p_slug, p_token); t public.tickets;
begin
  select * into t from public.tickets where id = p_ticket and contact_id = c.id;
  if t.id is null then raise exception 'We could not find this request'; end if;
  return jsonb_build_object('id', t.id, 'number', t.number, 'title', t.title, 'description', t.description,
    'status', public.portal_status(t.status), 'created_at', t.created_at, 'rating', t.rating, 'rating_comment', t.rating_comment,
    'can_reply', t.status <> 'cancelled' and coalesce(t.status <> 'closed' or t.closed_at > now() - interval '14 days', false),
    'thread', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'mine', m.contact_id is not null, 'body', m.body, 'at', m.created_at,
        'name', case when m.automation is null then split_part(p.full_name, ' ', 1) end) order by m.created_at)
      from public.ticket_comments m left join public.profiles p on p.id = m.author_id where m.ticket_id = t.id and not m.is_internal), '[]'),
    'files', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.filename, 'size', a.size_bytes, 'mine', a.contact_id is not null)
        order by a.created_at)
      from public.attachments a where a.entity_type = 'ticket' and a.entity_id = t.id and (a.contact_id is not null or a.shared)), '[]'));
end $$;

create function public.portal_reply(p_slug text, p_token text, p_ticket uuid, p_body text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare c public.contacts := public.portal_contact(p_slug, p_token); t public.tickets;
begin
  select * into t from public.tickets where id = p_ticket and contact_id = c.id for update;
  if t.id is null then raise exception 'We could not find this request'; end if;
  return public.contact_comment(t, c.id, p_body);
end $$;

-- "It's solved": closes the request and keeps the rating. Rating again within 14 days just updates it.
create function public.portal_rate(p_slug text, p_token text, p_ticket uuid, p_rating integer, p_comment text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  c public.contacts := public.portal_contact(p_slug, p_token);
  t public.tickets;
  v_sys text := coalesce(current_setting('pf.system', true), '');
begin
  select * into t from public.tickets where id = p_ticket and contact_id = c.id for update;
  if t.id is null then raise exception 'We could not find this request'; end if;
  if t.status not in ('resolved', 'closed') or t.closed_at < now() - interval '14 days' then raise exception 'You can rate a request once it is solved'; end if;
  if p_rating is null or p_rating not between 1 and 5 then raise exception 'Choose between 1 and 5 stars'; end if;
  if t.status = 'resolved' then
    if public.approval_gate(t) is not null then raise exception 'This request is on hold. Reply to it instead.'; end if;
    perform public.contact_status(t.id, c.id, 'closed');
  end if;
  perform set_config('pf.system', 'on', true);
  update public.tickets set rating = p_rating, rating_comment = left(nullif(btrim(p_comment), ''), 1000) where id = t.id;
  perform set_config('pf.system', v_sys, true);
end $$;

-- Record a file the API has checked and stored for a contact.
create function public.portal_file_add(p_ticket uuid, p_path text, p_name text, p_size bigint, p_mime text)
returns void language plpgsql security definer set search_path = '' as $$
declare t public.tickets; v_max bigint;
begin
  select * into t from public.tickets where id = p_ticket and contact_id is not null;
  if t.id is null then raise exception 'We could not find this request'; end if;
  v_max := public.org_limit(t.org_id, 'storage_bytes');
  if v_max is not null and (select coalesce(sum(size_bytes), 0) from public.attachments where org_id = t.org_id) + p_size > v_max then
    raise exception 'This file could not be stored';
  end if;
  insert into public.attachments (org_id, entity_type, entity_id, storage_path, filename, size_bytes, mime_type, uploaded_by, contact_id)
  values (t.org_id, 'ticket', t.id, p_path, p_name, p_size, p_mime, null, t.contact_id);
end $$;

-- Where a file the contact may open is stored.
create function public.portal_file(p_slug text, p_token text, p_file uuid)
returns table (path text, name text) language plpgsql security definer set search_path = '' as $$
declare c public.contacts := public.portal_contact(p_slug, p_token);
begin
  return query select a.storage_path, a.filename from public.attachments a join public.tickets t on a.entity_type = 'ticket' and t.id = a.entity_id
    where a.id = p_file and t.contact_id = c.id and (a.contact_id is not null or a.shared);
end $$;

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('portal_allow', 'portal_by_slug', 'portal_info', 'portal_search', 'portal_article', 'portal_submit',
             'portal_send_link', 'portal_contact', 'portal_status', 'portal_tickets', 'portal_ticket', 'portal_reply', 'portal_rate', 'portal_file_add', 'portal_file') loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
