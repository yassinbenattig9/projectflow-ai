-- Tickets: custom statuses, bulk changes with undo, merge / split / link, problems, watchers and @mentions, canned replies,
-- saved views, labels, likely duplicates, satisfaction.
-- @exposes: my_watched_tickets, can_watch_ticket, tickets_bulk, tickets_undo, ticket_merge, ticket_unmerge, ticket_split, problem_resolve
-- @exposes: ticket_similar, satisfaction_report
--
-- 'pf.ticket_op' = 'bulk' | 'merge' | 'problem' | 'undo' marks these functions' own writes to tickets. Clients have no way to set it.

-- ═════════════════════════════════════════════ statuses: a workspace's own names on top of the core states
-- tickets.status stays the truth for SLA, automations, reports, the portal and the API. A row here is either the workspace's name and
-- colour for a core state (is_default) or an extra status inside one ("Waiting for parts" is pending_user).
create table public.ticket_statuses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  core public.ticket_status not null,
  is_default boolean not null default false,
  name text not null default '' check (char_length(name) <= 40),
  name_fr text not null default '' check (char_length(name_fr) <= 40),
  color text not null default 'active' check (color in ('todo', 'queued', 'active', 'waiting', 'done', 'blocked')), -- --color-dot-<color>
  position integer not null default 0,
  created_at timestamptz not null default now(),
  -- the system alone decides that a ticket is new or queued, and only its requester cancels it
  check (is_default or (btrim(name) <> '' and core in ('assigned', 'in_progress', 'pending_user', 'resolved', 'closed')))
);
create unique index ticket_statuses_default_key on public.ticket_statuses (org_id, core) where is_default;
create unique index ticket_statuses_name_key on public.ticket_statuses (org_id, lower(btrim(name))) where not is_default;
alter table public.ticket_statuses enable row level security;
revoke all on public.ticket_statuses from anon, authenticated;
grant select, delete on public.ticket_statuses to authenticated;
grant insert (org_id, core, is_default, name, name_fr, color, position), update (name, name_fr, color, position) on public.ticket_statuses to authenticated;
create policy ticket_statuses_read on public.ticket_statuses for select to authenticated using (org_id in (select public.member_orgs()));
create policy ticket_statuses_insert on public.ticket_statuses for insert to authenticated with check (public.is_lead(org_id));
create policy ticket_statuses_update on public.ticket_statuses for update to authenticated using (public.is_lead(org_id)) with check (public.is_lead(org_id));
create policy ticket_statuses_delete on public.ticket_statuses for delete to authenticated using (public.is_lead(org_id));
create trigger audit after insert or update or delete on public.ticket_statuses for each row execute function public.audit_row('id');

alter table public.tickets
  add column status_id uuid references public.ticket_statuses (id) on delete set null, -- null: the core state's own name
  add column merged_into uuid references public.tickets (id) on delete set null,
  add constraint tickets_not_merged_into_self check (merged_into <> id);
create index on public.tickets (status_id);
create index on public.tickets (merged_into);
create index tickets_org_due_idx on public.tickets (org_id, resolution_due, id);
create index tickets_org_updated_idx on public.tickets (org_id, updated_at, id);
grant update (status_id) on public.tickets to authenticated; -- who and when: tickets_before_update

-- ═════════════════════════════════════════════ watchers: they read the ticket and hear about public replies
create table public.ticket_watchers (
  org_id uuid not null,
  ticket_id uuid not null references public.tickets (id) on delete cascade,
  user_id uuid not null,
  added_by uuid default auth.uid() references public.profiles (id) on delete set null,
  merged_from uuid references public.tickets (id) on delete cascade, -- came along with this duplicate; leaves with it if the merge is undone
  created_at timestamptz not null default now(),
  primary key (ticket_id, user_id),
  foreign key (org_id, user_id) references public.memberships (org_id, user_id) on delete cascade -- members only, gone when they leave
);
create index on public.ticket_watchers (org_id, user_id);
create index on public.ticket_watchers (added_by);
create index on public.ticket_watchers (merged_from);

-- Tickets the caller watches (while a member). Runs once per statement, like my_approval_tickets().
create function public.my_watched_tickets()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select ticket_id from public.ticket_watchers where user_id = (select auth.uid());
$$;
revoke execute on function public.my_watched_tickets() from public, anon;
grant execute on function public.my_watched_tickets() to authenticated, service_role;
create policy tickets_watcher_read on public.tickets for select to authenticated using (id in (select public.my_watched_tickets()));

-- The workspace of a row that hangs off a ticket always comes from the ticket.
create function public.ticket_child_org()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.org_id := (select org_id from public.tickets where id = new.ticket_id);
  if tg_table_name = 'ticket_labels' then
    if not exists (select 1 from public.labels where id = new.label_id and org_id = new.org_id) then raise exception 'unknown label'; end if;
  elsif not exists (select 1 from public.memberships where org_id = new.org_id and user_id = new.user_id) then
    raise exception 'this person is not a member of the workspace';
  end if;
  return new;
end $$;
revoke execute on function public.ticket_child_org() from public, anon, authenticated;
create trigger ticket_child_org before insert on public.ticket_watchers for each row execute function public.ticket_child_org();
create trigger audit after insert or delete on public.ticket_watchers for each row execute function public.audit_row('ticket_id,user_id');

alter table public.ticket_watchers enable row level security;
revoke all on public.ticket_watchers from anon, authenticated;
grant select, delete on public.ticket_watchers to authenticated;
grant insert (ticket_id, user_id) on public.ticket_watchers to authenticated;
create policy ticket_watchers_read on public.ticket_watchers for select to authenticated
  using (user_id = (select auth.uid()) or public.is_staff(org_id)); -- a mention in an internal note adds a follower: the requester must not learn it
-- watching gives read access, so only staff can add someone
create policy ticket_watchers_insert on public.ticket_watchers for insert to authenticated with check (public.is_staff(org_id));
create policy ticket_watchers_delete on public.ticket_watchers for delete to authenticated
  using (user_id = (select auth.uid()) or public.is_staff(org_id));

-- ═════════════════════════════════════════════ labels (the workspace's own list, shared with tasks); staff only
create table public.ticket_labels (
  org_id uuid not null references public.organizations (id) on delete cascade,
  ticket_id uuid not null references public.tickets (id) on delete cascade,
  label_id uuid not null references public.labels (id) on delete cascade,
  primary key (ticket_id, label_id)
);
create index on public.ticket_labels (label_id);
create index on public.ticket_labels (org_id);
create trigger ticket_child_org before insert on public.ticket_labels for each row execute function public.ticket_child_org();
alter table public.ticket_labels enable row level security;
revoke all on public.ticket_labels from anon, authenticated;
grant select, delete on public.ticket_labels to authenticated;
grant insert (ticket_id, label_id) on public.ticket_labels to authenticated;
create policy ticket_labels_read on public.ticket_labels for select to authenticated using (org_id in (select public.staff_orgs()));
create policy ticket_labels_insert on public.ticket_labels for insert to authenticated with check (public.is_staff(org_id));
create policy ticket_labels_delete on public.ticket_labels for delete to authenticated using (public.is_staff(org_id));

-- ═════════════════════════════════════════════ links; staff only. "ticket_id <kind> other_id": blocks it, duplicates it, is an incident of it
create table public.ticket_links (
  org_id uuid not null references public.organizations (id) on delete cascade,
  ticket_id uuid not null references public.tickets (id) on delete cascade,
  other_id uuid not null references public.tickets (id) on delete cascade,
  kind text not null check (kind in ('related', 'blocks', 'duplicate', 'incident')),
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (ticket_id, other_id, kind),
  check (ticket_id <> other_id)
);
create unique index ticket_links_pair_key on public.ticket_links (least(ticket_id, other_id), greatest(ticket_id, other_id), kind); -- one direction only
create unique index ticket_links_problem_key on public.ticket_links (ticket_id) where kind = 'incident'; -- one problem per incident
create index on public.ticket_links (other_id);
create index on public.ticket_links (org_id);
create index on public.ticket_links (created_by);

create function public.ticket_links_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_other uuid := (select org_id from public.tickets where id = new.other_id);
begin
  new.org_id := (select org_id from public.tickets where id = new.ticket_id);
  -- same answer for a ticket of another workspace and for one that does not exist
  if new.org_id is null or v_other is distinct from new.org_id then raise exception 'We could not find this ticket'; end if;
  if new.kind = 'incident' and (
       exists (select 1 from public.ticket_links where kind = 'incident' and ticket_id = new.other_id)
       or exists (select 1 from public.ticket_links where kind = 'incident' and other_id = new.ticket_id)) then
    raise exception 'A problem cannot be an incident of another problem';
  end if;
  return new;
end $$;
revoke execute on function public.ticket_links_guard() from public, anon, authenticated;
create trigger ticket_links_guard before insert on public.ticket_links for each row execute function public.ticket_links_guard();
create trigger audit after insert or delete on public.ticket_links for each row execute function public.audit_row('ticket_id,other_id');
alter table public.ticket_links enable row level security;
revoke all on public.ticket_links from anon, authenticated;
grant select, delete on public.ticket_links to authenticated;
grant insert (ticket_id, other_id, kind) on public.ticket_links to authenticated;
create policy ticket_links_read on public.ticket_links for select to authenticated using (org_id in (select public.staff_orgs()));
create policy ticket_links_insert on public.ticket_links for insert to authenticated with check (public.is_staff(org_id));
create policy ticket_links_delete on public.ticket_links for delete to authenticated using (public.is_staff(org_id));

-- ═════════════════════════════════════════════ canned replies: personal (owner_id) or shared (null: managers write, staff use)
create table public.canned_replies (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  owner_id uuid,
  title text not null check (char_length(btrim(title)) between 1 and 80),
  category text not null default '' check (char_length(category) <= 40),
  body text not null default '' check (char_length(body) <= 10000),
  body_fr text not null default '' check (char_length(body_fr) <= 10000),
  set_status public.ticket_status check (set_status in ('in_progress', 'pending_user', 'resolved')),
  set_status_id uuid references public.ticket_statuses (id) on delete set null,
  set_priority public.priority,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (btrim(body) <> '' or btrim(body_fr) <> ''),
  foreign key (org_id, owner_id) references public.memberships (org_id, user_id) on delete cascade
);
create index on public.canned_replies (org_id, owner_id);
create index on public.canned_replies (set_status_id);
create function public.canned_replies_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.set_status_id is not null
     and not exists (select 1 from public.ticket_statuses where id = new.set_status_id and org_id = new.org_id and core = new.set_status) then
    raise exception 'unknown status';
  end if;
  return new;
end $$;
revoke execute on function public.canned_replies_guard() from public, anon, authenticated;
create trigger canned_replies_guard before insert or update of set_status, set_status_id on public.canned_replies
  for each row execute function public.canned_replies_guard();
create trigger canned_replies_touch before update on public.canned_replies for each row execute function public.touch_updated_at();
create trigger audit after insert or update or delete on public.canned_replies for each row execute function public.audit_row('id', 'updated_at');
alter table public.canned_replies enable row level security;
revoke all on public.canned_replies from anon, authenticated;
grant select, delete on public.canned_replies to authenticated;
grant insert (org_id, owner_id, title, category, body, body_fr, set_status, set_status_id, set_priority),
  update (owner_id, title, category, body, body_fr, set_status, set_status_id, set_priority) on public.canned_replies to authenticated;
create policy canned_replies_read on public.canned_replies for select to authenticated
  using (org_id in (select public.staff_orgs()) and (owner_id is null or owner_id = (select auth.uid())));
create policy canned_replies_insert on public.canned_replies for insert to authenticated
  with check ((owner_id = (select auth.uid()) and public.is_staff(org_id)) or (owner_id is null and public.is_lead(org_id)));
create policy canned_replies_update on public.canned_replies for update to authenticated
  using ((owner_id = (select auth.uid()) and public.is_staff(org_id)) or (owner_id is null and public.is_lead(org_id)))
  with check ((owner_id = (select auth.uid()) and public.is_staff(org_id)) or (owner_id is null and public.is_lead(org_id)));
create policy canned_replies_delete on public.canned_replies for delete to authenticated
  using ((owner_id = (select auth.uid()) and public.is_staff(org_id)) or (owner_id is null and public.is_lead(org_id)));

-- ═════════════════════════════════════════════ saved views of the ticket list
create table public.ticket_views (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  filters jsonb not null default '{}' check (jsonb_typeof(filters) = 'object' and pg_column_size(filters) <= 4000),
  shared boolean not null default false,
  created_at timestamptz not null default now()
);
create index on public.ticket_views (org_id, shared);
create index on public.ticket_views (owner_id);
alter table public.ticket_views enable row level security;
revoke all on public.ticket_views from anon, authenticated;
grant select, delete on public.ticket_views to authenticated;
grant insert (org_id, name, filters, shared), update (name, filters, shared) on public.ticket_views to authenticated;
create policy ticket_views_read on public.ticket_views for select to authenticated
  using (org_id in (select public.staff_orgs()) and (shared or owner_id = (select auth.uid())));
create policy ticket_views_insert on public.ticket_views for insert to authenticated
  with check (owner_id = (select auth.uid()) and public.is_staff(org_id));
create policy ticket_views_update on public.ticket_views for update to authenticated
  using (owner_id = (select auth.uid()) and public.is_staff(org_id)) with check (owner_id = (select auth.uid()) and public.is_staff(org_id));
-- leads may tidy up a view shared with everyone
create policy ticket_views_delete on public.ticket_views for delete to authenticated
  using ((owner_id = (select auth.uid()) and public.is_staff(org_id)) or (shared and public.is_lead(org_id)));

-- ═════════════════════════════════════════════ who may move a ticket where
-- As in 20261224000340_lifecycle.sql, plus: staff answer and close the loop in one step (assigned → resolved, taking an unowned ticket on
-- the way), a manager closes any open ticket from the list or its page (tickets_bulk; not through the API or a rule), and the doors for merge and problem.
create or replace function public.ticket_transition_allowed(p_from public.ticket_status, p_to public.ticket_status, p_actor text)
returns boolean language sql stable set search_path = '' as $$
  -- coalesce: an unset setting is null, and a null answer would read as "allowed"
  select coalesce(case p_actor
    when 'system' then (p_from, p_to) in (
      ('new','assigned'), ('new','queued'), ('queued','assigned'), ('pending_user','closed'), ('resolved','closed'))
      or (p_to = 'queued' and p_from in ('assigned', 'in_progress', 'pending_user') and current_setting('pf.lifecycle', true) = 'on')
      or (current_setting('pf.ticket_op', true) = 'merge' and (p_to = 'closed' or (p_to = 'in_progress' and p_from in ('pending_user', 'resolved', 'closed'))))
      or (current_setting('pf.ticket_op', true) = 'problem' and p_to = 'resolved' and p_from in ('new', 'queued', 'assigned', 'in_progress', 'pending_user'))
    when 'staff' then (p_from, p_to) in (
      ('new','assigned'), ('queued','assigned'), ('assigned','in_progress'), ('in_progress','pending_user'),
      ('pending_user','in_progress'), ('in_progress','resolved'), ('assigned','queued'), ('in_progress','queued'),
      ('assigned','pending_user'), ('assigned','resolved'), ('pending_user','resolved'),
      ('new','in_progress'), ('new','pending_user'), ('new','resolved'),
      ('queued','in_progress'), ('queued','pending_user'), ('queued','resolved'))
    when 'lead' then current_setting('pf.ticket_op', true) = 'bulk' and p_to = 'closed' and p_from in ('new', 'queued', 'assigned', 'in_progress', 'pending_user')
    when 'requester' then (p_from, p_to) in (
      ('pending_user','in_progress'), ('resolved','closed'), ('resolved','in_progress'), ('closed','in_progress'),
      ('new','cancelled'), ('queued','cancelled'), ('assigned','cancelled'))
    end, false);
$$;

-- As in 20261224000320_contacts.sql, plus custom statuses, merged tickets, owners for work that starts, and exact undo.
create or replace function public.tickets_before_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_actor text;
  v_staff boolean := public.is_staff(old.org_id);
  v_lead boolean := public.is_lead(old.org_id);
  v_requester boolean := coalesce(old.requester_id = auth.uid(), false); -- never null: a null would skip the checks below
  v_contact boolean := coalesce(old.contact_id::text = current_setting('pf.contact', true), false);
  v_core public.ticket_status;
begin
  if old.org_id <> new.org_id or old.requester_id is distinct from new.requester_id or old.number <> new.number
     or (old.contact_id is distinct from new.contact_id and not public.is_system()) then -- system: contact_merge
    raise exception 'immutable ticket fields';
  end if;
  if public.is_system() and current_setting('pf.ticket_op', true) = 'undo' then return new; end if; -- tickets_undo puts back what was there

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
    -- a custom status is a status: its owner or a manager only. A move to another core state drops the old name by itself, for anyone.
    if new.status_id is distinct from old.status_id and not (new.status_id is null and new.status is distinct from old.status)
       and not (old.merged_into is null and (v_lead or (v_staff and coalesce(new.assignee_id = auth.uid(), false)))) then
      raise exception 'only the assigned engineer or a manager can edit ticket details';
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

  -- a custom status names its own core state, so the approval gate and every "update of status" trigger see the move
  if new.status_id is not null and new.status_id is distinct from old.status_id then
    select core into v_core from public.ticket_statuses where id = new.status_id and org_id = new.org_id and not is_default;
    if v_core is distinct from new.status then raise exception 'unknown status'; end if;
  elsif new.status is distinct from old.status then
    new.status_id := null;
  end if;

  if new.status is distinct from old.status and old.merged_into is not null then
    -- an answer to a merged ticket reopens the one it was merged into (comments_after_insert), never this one
    if v_contact or v_requester then new.status := old.status; new.status_id := old.status_id; return new; end if;
    raise exception 'this ticket was merged into another one';
  end if;

  if new.status is distinct from old.status then
    v_actor := case
      when v_contact and public.ticket_transition_allowed(old.status, new.status, 'requester') then 'requester'
      when public.is_system() then 'system'
      when v_requester and public.ticket_transition_allowed(old.status, new.status, 'requester') then 'requester'
      when v_staff and (v_lead or old.assignee_id = auth.uid() or new.assignee_id = auth.uid()) then 'staff'
      else 'none' end;
    if not (public.ticket_transition_allowed(old.status, new.status, v_actor)
            or (v_lead and (public.ticket_transition_allowed(old.status, new.status, 'requester')
                            or public.ticket_transition_allowed(old.status, new.status, 'lead')))) then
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
      if new.assignee_id is null then new.status := 'queued'; new.status_id := null; end if; -- closed before anyone had it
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
  if new.assignee_id is null and (new.status = 'assigned'
       or (old.status in ('new', 'queued') and new.status in ('in_progress', 'pending_user', 'resolved') and not public.is_system())) then
    raise exception 'an assigned ticket needs an owner';
  end if;
  return new;
end $$;

-- undo restores the deadlines as they were: nothing to recount
drop trigger tickets_bu_sla on public.tickets;
create trigger tickets_bu_sla before update on public.tickets for each row
  when (coalesce(current_setting('pf.ticket_op', true), '') <> 'undo') execute function public.tickets_sla_hours();

-- The tickets merged into this one, at any depth, itself first. Security invoker: callers get the ones they can read.
create function public.ticket_family(p_ticket uuid)
returns setof uuid language sql stable set search_path = '' as $$
  with recursive f as (
    select id from public.tickets where id = p_ticket
    union select t.id from public.tickets t join f on t.merged_into = f.id)
  select id from f;
$$;
revoke execute on function public.ticket_family(uuid) from public, anon;
grant execute on function public.ticket_family(uuid) to authenticated, service_role;

-- As in 20261224000320_contacts.sql, plus watchers, people whose duplicate was merged here, and silence for merge and undo.
create or replace function public.tickets_after_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_who uuid := auth.uid();
  v_op text := coalesce(current_setting('pf.ticket_op', true), '');
  v_actor uuid := case when not public.is_system() or v_op in ('merge', 'problem', 'undo') then auth.uid() end;
  v_contact uuid;
  -- a merged ticket's requester has just been told in a message; an undo tells nobody
  v_quiet boolean := v_op = 'undo' or (v_op = 'merge' and new.status = 'closed');
  l record;
begin
  if new.status is distinct from old.status then
    if new.contact_id::text = current_setting('pf.contact', true) and public.ticket_transition_allowed(old.status, new.status, 'requester') then
      v_contact := new.contact_id;
    end if;
    insert into public.ticket_events (ticket_id, actor_id, contact_id, type, from_value, to_value)
    values (new.id, v_actor, v_contact, 'status', old.status::text, new.status::text);
    if not v_quiet then
      if new.requester_id is distinct from v_who then
        perform public.notify(new.org_id, new.requester_id, 'ticket_status',
          'TCK-' || new.number || ' is now ' || replace(new.status::text, '_', ' '), new.title, 'ticket', new.id);
      end if;
      if new.assignee_id is not null and new.assignee_id is distinct from v_who and new.status in ('in_progress', 'closed', 'cancelled') then
        perform public.notify(new.org_id, new.assignee_id, 'ticket_status',
          'TCK-' || new.number || ' is now ' || replace(new.status::text, '_', ' '), new.title, 'ticket', new.id);
      end if;
      if new.status = 'resolved' then
        if new.contact_id is not null then
          perform public.contact_mail(new, 'ticket_resolved', 'resolved:' || new.id || ':' || new.reopen_count);
        end if;
        for l in select user_id from public.ticket_watchers where ticket_id = new.id
                 and user_id is distinct from v_who and user_id is distinct from new.requester_id and user_id is distinct from new.assignee_id loop
          perform public.notify(new.org_id, l.user_id, 'ticket_watch', 'TCK-' || new.number || ' is now resolved', new.title, 'ticket', new.id);
        end loop;
        -- people whose own request was merged into this one: the promise made when it was merged. Someone with several hears about one.
        for l in select distinct on (t.requester_id, t.contact_id) t as ticket from public.tickets t
                 where t.id in (select public.ticket_family(new.id)) and t.id <> new.id
                   and (t.requester_id, t.contact_id) is distinct from (new.requester_id, new.contact_id)
                 order by t.requester_id, t.contact_id, t.number loop
          if (l.ticket).contact_id is not null then
            perform public.contact_mail(l.ticket, 'ticket_resolved', 'resolved:' || (l.ticket).id || ':' || new.reopen_count);
          elsif (l.ticket).requester_id is distinct from v_who then
            perform public.notify(new.org_id, (l.ticket).requester_id, 'ticket_status',
              'TCK-' || (l.ticket).number || ' is now resolved', (l.ticket).title, 'ticket', (l.ticket).id);
          end if;
        end loop;
      end if;
    end if;
  end if;
  if new.assignee_id is distinct from old.assignee_id and new.assignee_id is not null then
    insert into public.ticket_events (ticket_id, actor_id, type, from_value, to_value)
    values (new.id, v_actor, 'assigned', old.assignee_id::text, new.assignee_id::text);
    if v_op <> 'undo' and (new.assignee_id is distinct from v_who or old.status in ('new', 'queued')) then
      perform public.notify(new.org_id, new.assignee_id, 'ticket_assigned', 'New ticket TCK-' || new.number, new.title, 'ticket', new.id);
    end if;
  end if;
  if new.priority is distinct from old.priority then
    insert into public.ticket_events (ticket_id, actor_id, type, from_value, to_value)
    values (new.id, v_actor, 'priority', old.priority::text, new.priority::text);
  end if;
  if v_op = 'undo' then return null; end if; -- a ticket put back in the queue must not be routed away at once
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

-- ═════════════════════════════════════════════ comments: mentions and watchers
alter table public.ticket_comments add column mentions uuid[] not null default '{}' check (cardinality(mentions) <= 20);
grant insert (mentions) on public.ticket_comments to authenticated;

-- As in 20261224000320_contacts.sql, plus: only staff count as a first response, mentions add a watcher, watchers hear about it, and an
-- answer on a merged ticket reaches the one it was merged into. An internal note reaches staff only.
create or replace function public.comments_after_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  t public.tickets;
  k public.tickets; -- the ticket this one was merged into, at the end of the chain
  v_prev text := coalesce(current_setting('pf.system', true), '');
  v_op text := coalesce(current_setting('pf.ticket_op', true), '');
  v_from_requester boolean;
  v_staff boolean;
  v_told uuid[] := array[new.author_id];
  v_name text;
  r record;
begin
  select * into t from public.tickets where id = new.ticket_id;
  v_from_requester := new.contact_id is not null or coalesce(new.author_id = t.requester_id, false);
  v_staff := exists (select 1 from public.memberships where org_id = t.org_id and user_id = new.author_id and role <> 'requester');
  if t.merged_into is not null then
    with recursive up as (
      select x.id, x.merged_into from public.tickets x where x.id = t.id
      union select x.id, x.merged_into from public.tickets x join up on x.id = up.merged_into)
    select x.* into k from public.tickets x join up on up.id = x.id where up.merged_into is null;
    if not v_from_requester and new.automation is null then raise exception 'this ticket was merged into another one'; end if;
  end if;
  insert into public.ticket_events (ticket_id, actor_id, contact_id, type, to_value)
  values (new.ticket_id, new.author_id, new.contact_id, case when new.is_internal then 'note' else 'comment' end, null);

  if not new.is_internal and not v_from_requester then
    if v_staff and t.first_response_at is null then
      perform set_config('pf.system', 'on', true);
      update public.tickets set first_response_at = now() where id = t.id;
      perform set_config('pf.system', v_prev, true);
    end if;
    perform public.notify(t.org_id, t.requester_id, 'ticket_comment', 'New reply on TCK-' || t.number, left(new.body, 140), 'ticket', t.id);
    v_told := v_told || t.requester_id;
    if t.contact_id is not null then
      perform public.contact_mail(t, 'ticket_reply', 'reply:' || new.id, jsonb_build_object('body', new.body,
        'author', (select split_part(full_name, ' ', 1) from public.profiles where id = new.author_id))); -- first name only outside the company
    end if;
    if not v_staff and t.assignee_id is not null and t.assignee_id <> all (v_told) then -- a colleague the requester brought in, an approver
      perform public.notify(t.org_id, t.assignee_id, 'ticket_comment', 'New reply on TCK-' || t.number, left(new.body, 140), 'ticket', t.id);
      v_told := v_told || t.assignee_id;
    end if;
  elsif v_from_requester and not new.is_internal then
    if k.id is not null then
      perform public.notify(k.org_id, k.assignee_id, 'ticket_comment', 'Requester replied on TCK-' || k.number, left(new.body, 140), 'ticket', k.id);
      v_told := v_told || k.assignee_id;
      if public.approval_gate(k) is null and (k.status = 'resolved' or (k.status = 'closed' and k.closed_at > now() - interval '14 days')
           or (k.status = 'pending_user' and (k.requester_id, k.contact_id) is not distinct from (t.requester_id, t.contact_id))) then
        perform set_config('pf.system', 'on', true);
        perform set_config('pf.ticket_op', 'merge', true);
        update public.tickets set status = 'in_progress' where id = k.id;
        perform set_config('pf.ticket_op', v_op, true);
        perform set_config('pf.system', v_prev, true);
      end if;
    else
      perform public.notify(t.org_id, t.assignee_id, 'ticket_comment', 'Requester replied on TCK-' || t.number, left(new.body, 140), 'ticket', t.id);
      v_told := v_told || t.assignee_id;
    end if;
  end if;

  if cardinality(new.mentions) > 0 then
    v_name := coalesce((select full_name from public.profiles where id = new.author_id), 'Someone');
    for r in
      select m.user_id from public.memberships m
      where m.org_id = t.org_id and m.user_id = any (new.mentions) and m.user_id <> all (array_remove(v_told, null))
        and (m.role <> 'requester' or (not new.is_internal and (v_staff or v_from_requester))) -- a mention opens the ticket: not for an onlooker to hand out
    loop
      insert into public.ticket_watchers (ticket_id, user_id, added_by) values (t.id, r.user_id, new.author_id) on conflict do nothing;
      perform public.notify(t.org_id, r.user_id, 'ticket_mention', v_name || ' mentioned you on TCK-' || t.number, left(new.body, 140), 'ticket', t.id);
      v_told := v_told || r.user_id;
    end loop;
  end if;

  for r in
    select w.user_id from public.ticket_watchers w join public.memberships m on m.org_id = w.org_id and m.user_id = w.user_id
    where w.ticket_id = coalesce(k.id, t.id) and w.user_id <> all (array_remove(v_told, null))
      and (not new.is_internal or m.role <> 'requester')
      -- a non-staff watcher of the kept ticket does not read what others wrote on a merged one
      and (k.id is null or m.role <> 'requester')
  loop
    perform public.notify(t.org_id, r.user_id, 'ticket_watch',
      case when new.is_internal then 'New note on TCK-' else 'New reply on TCK-' end || coalesce(k.number, t.number), left(new.body, 140), 'ticket', coalesce(k.id, t.id));
  end loop;
  return null;
end $$;

-- A reply and what goes with it (status, priority) in one transaction: if the move is refused, nothing is sent.
-- Security invoker: the caller's RLS and the ticket triggers decide. Staff who answer a ticket nobody owns take it.
create function public.ticket_reply(p_ticket uuid, p_body text, p_internal boolean default false, p_id uuid default null, p_mentions uuid[] default '{}',
  p_status public.ticket_status default null, p_status_id uuid default null, p_priority public.priority default null)
returns uuid language plpgsql set search_path = '' as $$
declare v_id uuid := coalesce(p_id, gen_random_uuid());
begin
  insert into public.ticket_comments (id, ticket_id, author_id, body, is_internal, mentions)
  values (v_id, p_ticket, auth.uid(), btrim(p_body), coalesce(p_internal, false), coalesce(p_mentions, '{}'));
  if p_status is not null or p_priority is not null then
    update public.tickets set status = coalesce(p_status, status), status_id = case when p_status is null then status_id else p_status_id end,
      priority = coalesce(p_priority, priority),
      assignee_id = case when assignee_id is null and p_status in ('in_progress', 'pending_user', 'resolved') and public.is_staff(org_id)
                         then auth.uid() else assignee_id end
    where id = p_ticket;
    if not found then raise exception 'We could not find this ticket'; end if;
  end if;
  return v_id;
end $$;
revoke execute on function public.ticket_reply(uuid, text, boolean, uuid, uuid[], public.ticket_status, uuid, public.priority) from public, anon;
grant execute on function public.ticket_reply(uuid, text, boolean, uuid, uuid[], public.ticket_status, uuid, public.priority) to authenticated;

-- ═════════════════════════════════════════════ bulk changes, merge and undo
-- What a change replaced, so it can be put back. No client access: written and read by the functions below.
create table public.ticket_batches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('bulk', 'merge')),
  items jsonb not null, -- [{id, before, after, label_added?, label_removed?, comment?}]
  created_at timestamptz not null default now()
);
create index on public.ticket_batches (org_id);
create index on public.ticket_batches (user_id, created_at);
create index on public.ticket_batches using gin (items jsonb_path_ops) where kind = 'merge';
alter table public.ticket_batches enable row level security;
revoke all on public.ticket_batches from anon, authenticated;

create function public.ticket_snapshot(t public.tickets)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('status', t.status, 'status_id', t.status_id, 'assignee_id', t.assignee_id, 'priority', t.priority, 'merged_into', t.merged_into,
    'first_response_due', t.first_response_due, 'resolution_due', t.resolution_due, 'resolved_at', t.resolved_at, 'closed_at', t.closed_at,
    'escalated_at', t.escalated_at, 'reopen_count', t.reopen_count, 'released_by', t.released_by, 'status_changed_at', t.status_changed_at);
$$;

-- p_patch: any of status (+ status_id), assignee_id (null: back to the queue), priority, add_label, remove_label.
-- Runs as the caller for the ticket triggers, ticket by ticket: one that is refused does not stop the others.
-- → {batch, done: [id], failed: [{id, number, error}]}
create function public.tickets_bulk(p_ids uuid[], p_patch jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t public.tickets; n public.tickets; v_item jsonb; v_label uuid;
  v_items jsonb := '[]'; v_failed jsonb := '[]'; v_org uuid; v_batch uuid;
begin
  if coalesce(cardinality(p_ids), 0) not between 1 and 200 then raise exception 'choose between 1 and 200 tickets'; end if;
  perform set_config('pf.ticket_op', 'bulk', true);
  for t in select x.* from public.tickets x where x.id = any (p_ids) and x.org_id in (select public.staff_orgs()) order by x.id for update loop
    v_org := coalesce(v_org, t.org_id);
    if t.org_id <> v_org then raise exception 'We could not find this ticket'; end if;
    begin
      if p_patch ? 'status' or p_patch ? 'assignee_id' or p_patch ? 'priority' then
        update public.tickets set
          status = case when p_patch ? 'status' then (p_patch->>'status')::public.ticket_status
                        when p_patch ? 'assignee_id' and p_patch->>'assignee_id' is null then 'queued' else status end,
          status_id = case when p_patch ? 'status' then (p_patch->>'status_id')::uuid else status_id end,
          assignee_id = case when p_patch->>'assignee_id' is not null then (p_patch->>'assignee_id')::uuid
                             when p_patch->>'status' in ('in_progress', 'pending_user', 'resolved') then coalesce(assignee_id, auth.uid()) else assignee_id end,
          priority = coalesce((p_patch->>'priority')::public.priority, priority)
        where id = t.id;
      end if;
      v_item := jsonb_build_object('id', t.id, 'before', public.ticket_snapshot(t));
      if p_patch ? 'add_label' then
        insert into public.ticket_labels (ticket_id, label_id) values (t.id, (p_patch->>'add_label')::uuid) on conflict do nothing returning label_id into v_label;
        if found then v_item := v_item || jsonb_build_object('label_added', v_label); end if;
      end if;
      if p_patch ? 'remove_label' then
        delete from public.ticket_labels where ticket_id = t.id and label_id = (p_patch->>'remove_label')::uuid returning label_id into v_label;
        if found then v_item := v_item || jsonb_build_object('label_removed', v_label); end if;
      end if;
      select * into n from public.tickets where id = t.id;
      v_items := v_items || jsonb_build_array(v_item || jsonb_build_object('after', public.ticket_snapshot(n)));
    exception when raise_exception then
      v_failed := v_failed || jsonb_build_array(jsonb_build_object('id', t.id, 'number', t.number, 'error', sqlerrm));
    end;
  end loop;
  perform set_config('pf.ticket_op', '', true);
  if v_org is null then raise exception 'We could not find this ticket'; end if;
  delete from public.ticket_batches where user_id = auth.uid() and created_at < now() - case kind when 'merge' then interval '90 days' else interval '1 day' end;
  if v_items <> '[]' then
    insert into public.ticket_batches (org_id, user_id, kind, items) values (v_org, auth.uid(), 'bulk', v_items) returning id into v_batch;
  end if;
  return jsonb_build_object('batch', v_batch, 'done', (select coalesce(jsonb_agg(i->'id'), '[]') from jsonb_array_elements(v_items) i), 'failed', v_failed);
end $$;

-- Puts the tickets of a batch back (one of them with p_only), unless someone has changed them since. Notices and mail that have not left are dropped.
-- → {done: [id], failed: [{id, number, error}]}
create function public.ticket_restore(b public.ticket_batches, p_only uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  i jsonb; t public.tickets; o public.tickets; v_done uuid[] := '{}'; v_failed jsonb := '[]';
  v_sys text := coalesce(current_setting('pf.system', true), '');
begin
  for i in select x from jsonb_array_elements(b.items) x where p_only is null or x->>'id' = p_only::text loop
    select * into t from public.tickets where id = (i->>'id')::uuid for update;
    continue when t.id is null;
    o := jsonb_populate_record(t, i->'before');
    if (t.status, t.status_id, t.assignee_id, t.priority, t.merged_into) is distinct from (select (x.status, x.status_id, x.assignee_id, x.priority, x.merged_into)
          from jsonb_populate_record(t, i->'after') x)
       or (o.assignee_id is not null and not exists (select 1 from public.memberships where org_id = t.org_id and user_id = o.assignee_id and role <> 'requester'))
       or (o.status_id is not null and not exists (select 1 from public.ticket_statuses where id = o.status_id)) then
      v_failed := v_failed || jsonb_build_array(jsonb_build_object('id', t.id, 'number', t.number, 'error', 'it was changed since'));
      continue;
    end if;
    -- undo writes as the system, which the approval gate lets through: ask it here
    if o.status is distinct from t.status and o.status in ('in_progress', 'resolved', 'closed') and public.approval_gate(t) is not null then
      v_failed := v_failed || jsonb_build_array(jsonb_build_object('id', t.id, 'number', t.number, 'error', 'it is waiting for an approval'));
      continue;
    end if;
    if (i->'before') is distinct from (i->'after') then
      perform set_config('pf.system', 'on', true);
      perform set_config('pf.ticket_op', 'undo', true);
      update public.tickets set status = o.status, status_id = o.status_id, assignee_id = o.assignee_id, priority = o.priority, merged_into = o.merged_into,
        first_response_due = o.first_response_due, resolution_due = o.resolution_due, resolved_at = o.resolved_at, closed_at = o.closed_at,
        escalated_at = o.escalated_at, reopen_count = o.reopen_count, released_by = o.released_by, status_changed_at = o.status_changed_at
      where id = t.id;
      perform set_config('pf.ticket_op', '', true);
      perform set_config('pf.system', v_sys, true);
    end if;
    if i ? 'label_added' then delete from public.ticket_labels where ticket_id = t.id and label_id = (i->>'label_added')::uuid; end if;
    if i ? 'label_removed' and exists (select 1 from public.labels where id = (i->>'label_removed')::uuid) then
      insert into public.ticket_labels (ticket_id, label_id) values (t.id, (i->>'label_removed')::uuid) on conflict do nothing;
    end if;
    delete from public.ticket_watchers where merged_from = t.id;
    -- everything one transaction wrote carries the same instant
    delete from public.notifications where org_id = t.org_id and entity_type = 'ticket' and entity_id = t.id and created_at = b.created_at;
    delete from public.mail_outbox where org_id = t.org_id and ticket_id = t.id and created_at = b.created_at and status = 'queued';
    -- the "handled together" message goes too, unless its mail is already out
    if i ? 'comment' and not exists (select 1 from public.mail_outbox where org_id = t.org_id and dedupe = 'reply:' || (i->>'comment')) then
      delete from public.ticket_comments where id = (i->>'comment')::uuid;
    end if;
    v_done := v_done || t.id;
  end loop;
  return jsonb_build_object('done', to_jsonb(v_done), 'failed', v_failed);
end $$;
revoke execute on function public.ticket_snapshot(public.tickets), public.ticket_restore(public.ticket_batches, uuid) from public, anon, authenticated;

create function public.tickets_undo(p_batch uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.ticket_batches; v jsonb;
begin
  delete from public.ticket_batches where id = p_batch and user_id = auth.uid() and created_at > now() - interval '1 day' returning * into b;
  if b.id is null or not public.is_staff(b.org_id) then raise exception 'This change can no longer be undone'; end if;
  v := public.ticket_restore(b, null);
  return v;
end $$;

-- p_drops close and point to p_keep, which then shows their conversation, files and history (ticket_family): nothing is copied, so nothing
-- internal can become public and each requester keeps seeing exactly their own thread. Each is told once, by p_message.
create function public.ticket_merge(p_keep uuid, p_drops uuid[], p_message text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  k public.tickets; d public.tickets; n public.tickets; v_items jsonb := '[]'; v_batch uuid; v_comment uuid; v_body text; v_count integer := 0;
  v_sys text := coalesce(current_setting('pf.system', true), '');
begin
  if coalesce(cardinality(p_drops), 0) not between 1 and 50 then raise exception 'choose between 1 and 50 tickets to merge'; end if;
  perform 1 from public.tickets where id = p_keep or id = any (p_drops) order by id for update;
  select * into k from public.tickets where id = p_keep and org_id in (select public.staff_orgs());
  if k.id is null then raise exception 'We could not find this ticket'; end if;
  if k.merged_into is not null then raise exception 'this ticket was merged into another one'; end if;
  if k.id = any (p_drops) then raise exception 'choose two different tickets'; end if;
  if k.status in ('closed', 'cancelled') then raise exception 'merge into a ticket that is still open'; end if;
  for d in select * from public.tickets where id = any (p_drops) order by number loop
    if d.org_id <> k.org_id then raise exception 'We could not find this ticket'; end if;
    if d.merged_into is not null then raise exception 'this ticket was merged into another one'; end if;
    if d.status = 'cancelled' then raise exception 'a cancelled ticket cannot be merged'; end if;
    if public.approval_gate(d) = 'pending' then raise exception 'one of these tickets is waiting for an approval: decide it before merging'; end if;
    v_comment := null;
    if d.status <> 'closed' then
      v_body := coalesce(nullif(btrim(p_message), ''), case when (select lang from public.contacts where id = d.contact_id) = 'fr'
        then 'Votre demande est maintenant traitée avec TCK-' || lpad(k.number::text, greatest(4, length(k.number::text)), '0') || '. Nous vous préviendrons dès que ce sera résolu.'
        else 'Your request is now handled together with TCK-' || lpad(k.number::text, greatest(4, length(k.number::text)), '0') || '. We will let you know when it is solved.' end);
      insert into public.ticket_comments (ticket_id, author_id, body) values (d.id, auth.uid(), left(v_body, 20000)) returning id into v_comment;
    end if;
    perform set_config('pf.system', 'on', true);
    perform set_config('pf.ticket_op', 'merge', true);
    update public.tickets set status = 'closed', merged_into = k.id where id = d.id returning * into n;
    perform set_config('pf.ticket_op', '', true);
    perform set_config('pf.system', v_sys, true);
    insert into public.ticket_events (ticket_id, actor_id, type, to_value) values (d.id, auth.uid(), 'merged', k.number::text);
    -- staff who followed the duplicate follow the kept one; others only when it is the same person's request, since watching gives access
    insert into public.ticket_watchers (ticket_id, user_id, added_by, merged_from)
    select k.id, w.user_id, auth.uid(), d.id from public.ticket_watchers w join public.memberships m on m.org_id = w.org_id and m.user_id = w.user_id
    where w.ticket_id = d.id and (m.role <> 'requester' or (d.requester_id, d.contact_id) is not distinct from (k.requester_id, k.contact_id))
    on conflict do nothing;
    v_items := v_items || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('id', d.id, 'comment', v_comment))
      || jsonb_build_object('before', public.ticket_snapshot(d), 'after', public.ticket_snapshot(n)));
    v_count := v_count + 1;
  end loop;
  if v_count <> (select count(distinct x) from unnest(p_drops) x) then raise exception 'We could not find this ticket'; end if;
  insert into public.ticket_batches (org_id, user_id, kind, items) values (k.org_id, auth.uid(), 'merge', v_items) returning id into v_batch;
  return v_batch;
end $$;

-- Separates a merged ticket again, for as long as the merge is on record (90 days).
create function public.ticket_unmerge(p_ticket uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare b public.ticket_batches; v jsonb;
begin
  if not exists (select 1 from public.tickets where id = p_ticket and merged_into is not null and org_id in (select public.staff_orgs())) then
    raise exception 'We could not find this ticket';
  end if;
  select * into b from public.ticket_batches where kind = 'merge' and items @> jsonb_build_array(jsonb_build_object('id', p_ticket))
    order by created_at desc limit 1;
  if b.id is null then raise exception 'This change can no longer be undone'; end if;
  v := public.ticket_restore(b, p_ticket);
  if v->'done' = '[]' then raise exception 'This change can no longer be undone'; end if;
end $$;

-- A message becomes a ticket of its own, linked to the first. A note stays among staff: its ticket belongs to whoever splits it, never to the requester.
create function public.ticket_split(p_comment uuid, p_title text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare c public.ticket_comments; t public.tickets; v_id uuid;
begin
  select * into c from public.ticket_comments where id = p_comment;
  select * into t from public.tickets where id = c.ticket_id and org_id in (select public.staff_orgs());
  if t.id is null then raise exception 'We could not find this message'; end if;
  -- opened for whoever wrote it, so nobody is credited with words that aren't theirs; a note stays with the team
  insert into public.tickets (org_id, requester_id, contact_id, title, description, priority, application_id)
  values (t.org_id, case when c.is_internal then auth.uid() else coalesce(c.author_id, t.requester_id) end, case when not c.is_internal and c.author_id is null then t.contact_id end,
    left(btrim(p_title), 200), c.body, t.priority, t.application_id)
  returning id into v_id;
  insert into public.ticket_links (ticket_id, other_id, kind) values (v_id, t.id, 'related');
  return v_id;
end $$;

-- Solves a problem and every open incident of it, each requester told with the same message. Its owner or a manager.
-- → {done: number of incidents, skipped: [number of the tickets an approval holds]}
create function public.problem_resolve(p_problem uuid, p_message text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p public.tickets; t public.tickets; v_done integer := 0; v_skipped integer[] := '{}'; v_body text := left(btrim(coalesce(p_message, '')), 20000);
  v_sys text := coalesce(current_setting('pf.system', true), '');
begin
  select * into p from public.tickets where id = p_problem and org_id in (select public.staff_orgs());
  if p.id is null then raise exception 'We could not find this ticket'; end if;
  if not (public.is_lead(p.org_id) or coalesce(p.assignee_id = auth.uid(), false)) then
    raise exception 'only the assigned engineer or a manager can resolve a problem';
  end if;
  if v_body = '' then raise exception 'Write a message first'; end if;
  for t in
    select x.* from public.tickets x
    where x.merged_into is null and x.status in ('new', 'queued', 'assigned', 'in_progress', 'pending_user')
      and (x.id = p.id or x.id in (select ticket_id from public.ticket_links where other_id = p.id and kind = 'incident'))
    order by x.id for update
  loop
    if public.approval_gate(t) is not null then v_skipped := v_skipped || t.number; continue; end if;
    insert into public.ticket_comments (ticket_id, author_id, body) values (t.id, auth.uid(), v_body);
    perform set_config('pf.system', 'on', true);
    perform set_config('pf.ticket_op', 'problem', true);
    update public.tickets set status = 'resolved', assignee_id = coalesce(assignee_id, auth.uid()) where id = t.id;
    perform set_config('pf.ticket_op', '', true);
    perform set_config('pf.system', v_sys, true);
    if t.id <> p.id then v_done := v_done + 1; end if;
  end loop;
  return jsonb_build_object('done', v_done, 'skipped', to_jsonb(v_skipped));
end $$;

-- ═════════════════════════════════════════════ likely duplicates (search itself: search_tickets in 20261224000420_search.sql)
-- Tickets that look like the same request: at least two words, and half of the first six, in common. Staff see the workspace's, a requester their own open ones.
create function public.ticket_similar(p_org uuid, p_text text, p_ticket uuid default null)
returns table (id uuid, number integer, title text, status public.ticket_status, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_staff boolean := public.is_staff(p_org);
  v_terms text[] := (public.kb_terms(left(p_text, 1000)))[1:24];
  v_q tsquery;
begin
  if not public.is_member(p_org) or cardinality(v_terms) < 2 then return; end if;
  v_q := to_tsquery('simple'::regconfig, array_to_string(v_terms, ' | ')) && quote_literal(p_org::text)::tsquery;
  return query
    select s.id, s.number, s.title, s.status, s.created_at from (
      select x.*, (select count(*) from unnest(v_terms) w where public.search_vector(x.title || ' ' || x.description) @@ to_tsquery('simple'::regconfig, w)) as hits,
        (select count(*) from unnest(v_terms) w where public.search_vector(x.title) @@ to_tsquery('simple'::regconfig, w)) as in_title
      from public.tickets x
      where x.org_id = p_org and x.id is distinct from p_ticket and x.merged_into is null
        and x.status in ('new', 'queued', 'assigned', 'in_progress', 'pending_user')
        and public.search_vector(x.org_id, x.title || ' ' || x.description) @@ v_q
        and (v_staff or x.requester_id = auth.uid())
        and not exists (select 1 from public.ticket_links l where p_ticket is not null and p_ticket in (l.ticket_id, l.other_id) and x.id in (l.ticket_id, l.other_id))
    ) s
    where s.hits >= 2 and s.in_title >= 1 and s.hits >= least(cardinality(v_terms), 6) / 2.0
    order by s.in_title desc, s.hits desc, s.created_at desc limit 3;
end $$;

-- ═════════════════════════════════════════════ satisfaction: by agent over a period (when the ticket was closed). An agent sees their own.
create function public.satisfaction_report(p_org uuid, p_from timestamptz, p_to timestamptz)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_lead boolean := public.is_lead(p_org);
begin
  if not public.is_staff(p_org) then raise exception 'only support staff can see ratings'; end if;
  return (
    with t as (
      select * from public.tickets where org_id = p_org and status = 'closed' and closed_at >= p_from and closed_at < p_to and merged_into is null
        and resolved_at is not null and (v_lead or assignee_id = auth.uid()))
    select jsonb_build_object(
      'closed', count(*), 'rated', count(rating), 'avg', round(avg(rating), 2), 'good', count(*) filter (where rating >= 4),
      'agents', (select coalesce(jsonb_agg(a order by a.rated desc), '[]') from (
        select assignee_id as id, count(*) as closed, count(rating) as rated, round(avg(rating), 2) as avg, count(*) filter (where rating >= 4) as good
        from t group by assignee_id having count(rating) > 0) a),
      'ratings', (select coalesce(jsonb_agg(r), '[]') from (
        select id, number, title, rating, rating_comment as comment, assignee_id, closed_at from t where rating is not null
        order by (rating_comment is null), closed_at desc limit 100) r))
    from t);
end $$;

revoke execute on function public.tickets_bulk(uuid[], jsonb), public.tickets_undo(uuid), public.ticket_merge(uuid, uuid[], text), public.ticket_unmerge(uuid),
  public.ticket_split(uuid, text), public.problem_resolve(uuid, text), public.ticket_similar(uuid, text, uuid),
  public.satisfaction_report(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.tickets_bulk(uuid[], jsonb), public.tickets_undo(uuid), public.ticket_merge(uuid, uuid[], text), public.ticket_unmerge(uuid),
  public.ticket_split(uuid, text), public.problem_resolve(uuid, text), public.ticket_similar(uuid, text, uuid),
  public.satisfaction_report(uuid, timestamptz, timestamptz) to authenticated;

-- ═════════════════════════════════════════════ presence ("Sarah is replying"): private realtime channels, staff who can open the ticket
create function public.can_watch_ticket(p_topic text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case when p_topic ~ '^ticket:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then exists (select 1 from public.tickets where id = substr(p_topic, 8)::uuid and org_id in (select public.staff_orgs())) else false end;
$$;
revoke execute on function public.can_watch_ticket(text) from public, anon;
grant execute on function public.can_watch_ticket(text) to authenticated;
do $$
begin
  if to_regclass('realtime.messages') is null then return; end if; -- the test database has no realtime service
  execute 'create policy ticket_presence_read on realtime.messages for select to authenticated
    using (extension = ''presence'' and (select public.can_watch_ticket(realtime.topic())))';
  execute 'create policy ticket_presence_write on realtime.messages for insert to authenticated
    with check (extension = ''presence'' and (select public.can_watch_ticket(realtime.topic())))';
end $$;
