-- Importer: CSV, Trello, Jira. Keeps original dates and authors, is idempotent by source key, can be undone, and stays silent.
-- @exposes: importing, import_start, import_batch, import_finish, import_undo

-- ═════════════════════════════════════════════ tables (clients read the history and report; only the functions below write)
create table public.imports (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  source text not null check (source in ('csv', 'trello', 'jira')),
  kind text not null check (kind in ('tickets', 'tasks', 'contacts', 'board')),
  file_name text not null check (char_length(file_name) between 1 and 255),
  file_hash text not null check (char_length(file_hash) between 1 and 64),
  settings jsonb not null default '{}' check (pg_column_size(settings) <= 200000),
  total integer not null check (total between 1 and 60000),
  status text not null default 'running' check (status in ('running', 'done', 'undone')),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index on public.imports (org_id, created_at desc);
create index on public.imports (created_by);

-- source key → what it became. The idempotency map, and the list of what an import created.
create table public.import_items (
  org_id uuid not null references public.organizations (id) on delete cascade,
  source text not null,
  entity text not null check (entity in ('project', 'ticket', 'task', 'contact', 'ticket_comment', 'task_comment', 'checklist', 'label')),
  source_key text not null check (char_length(source_key) between 1 and 600),
  entity_id uuid not null,
  import_id uuid not null references public.imports (id) on delete cascade,
  checksum text not null default '',
  stamp text,                     -- the row as the import left it (updated_at, or a content hash)
  stamp_at timestamptz not null default clock_timestamp(),
  primary key (org_id, source, entity, source_key)
);
create index on public.import_items (import_id);
create index on public.import_items (entity_id);

create table public.import_rows (
  import_id uuid not null references public.imports (id) on delete cascade,
  org_id uuid not null references public.organizations (id) on delete cascade,
  entity text not null,
  source_key text not null,
  title text not null default '',
  outcome text not null check (outcome in ('imported', 'updated', 'skipped')),
  reason text,
  notes jsonb not null default '[]',   -- what was not carried over
  entity_id uuid,
  n bigint generated always as identity,
  primary key (import_id, entity, source_key)
);
create index on public.import_rows (org_id);
create index on public.import_rows (import_id, n);

-- A row here means "the current transaction is an import". Only the definer functions can write it, so unlike a
-- setting (set_config) no client can fake it. It is removed before the transaction commits.
create table public.import_tx (
  xact xid8 primary key,
  org_id uuid not null references public.organizations (id) on delete cascade
);
create index on public.import_tx (org_id);

alter table public.imports enable row level security;
alter table public.import_items enable row level security;
alter table public.import_rows enable row level security;
alter table public.import_tx enable row level security;
revoke all on public.imports, public.import_items, public.import_rows, public.import_tx from anon, authenticated;
grant select on public.imports, public.import_rows to authenticated;
create policy imports_read on public.imports for select to authenticated using (public.is_lead(org_id));
create policy import_rows_read on public.import_rows for select to authenticated using (public.is_lead(org_id));
create trigger audit after insert or update or delete on public.imports for each row execute function public.audit_row('id', 'settings');

create function public.importing() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.import_tx where xact = pg_current_xact_id_if_assigned());
$$;
revoke execute on function public.importing() from public, anon;
grant execute on function public.importing() to authenticated, service_role;

-- ═════════════════════════════════════════════ silence: nothing about old items goes out
-- Side effects of a new row: routing, SLA events, "new reply", automations.
drop trigger tickets_ai on public.tickets;
create trigger tickets_ai after insert on public.tickets for each row when (not public.importing()) execute function public.tickets_after_insert();
drop trigger tickets_au on public.tickets;
create trigger tickets_au after update on public.tickets for each row when (not public.importing()) execute function public.tickets_after_update();
drop trigger comments_ai on public.ticket_comments;
create trigger comments_ai after insert on public.ticket_comments for each row when (not public.importing()) execute function public.comments_after_insert();
drop trigger task_comments_ai on public.task_comments;
create trigger task_comments_ai after insert on public.task_comments for each row when (not public.importing()) execute function public.task_comments_after_insert();
drop trigger tickets_zz_automations on public.tickets;
create trigger tickets_zz_automations after insert or update on public.tickets
  for each row when (not public.importing()) execute function public.automation_on_ticket();
drop trigger comments_zz_automations on public.ticket_comments;
create trigger comments_zz_automations after insert on public.ticket_comments
  for each row when (not public.importing()) execute function public.automation_on_comment();
drop trigger tasks_zz_automations on public.tasks;
create trigger tasks_zz_automations after insert or update of status on public.tasks
  for each row when (not public.importing()) execute function public.automation_on_task();

-- Whatever else would notify or mail somebody during an import is dropped where it lands.
create function public.import_mute() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  return null;
end $$;
revoke execute on function public.import_mute() from public, anon, authenticated;
do $$
declare v text;
begin
  foreach v in array array['notifications', 'email_outbox', 'mail_outbox'] loop
    if to_regclass('public.' || v) is not null then
      execute format('create trigger aa_import_mute before insert on public.%I for each row when (public.importing()) execute function public.import_mute()', v);
    end if;
  end loop;
end $$;

-- No SLA clock on imported tickets: no deadlines, and the monitor treats open ones as already escalated.
-- Named to run after tickets_bi / tickets_bu / tickets_bu_sla.
create function public.tickets_import_sla() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.first_response_due := null;
    new.resolution_due := null;
    if new.status not in ('resolved', 'closed', 'cancelled') then new.escalated_at := now(); end if;
    if new.status = 'pending_user' then new.status_changed_at := now(); end if; -- the 7-day auto-close counts from today
  else
    new.first_response_due := old.first_response_due;
    new.resolution_due := old.resolution_due;
    new.escalated_at := old.escalated_at;
  end if;
  return new;
end $$;
revoke execute on function public.tickets_import_sla() from public, anon, authenticated;
create trigger tickets_bz_import before insert or update on public.tickets
  for each row when (public.importing()) execute function public.tickets_import_sla();

-- ═════════════════════════════════════════════ helpers (definer internals, not callable by clients)
-- A person in the source → a member of the workspace, by chosen id or by sign-in address. Never creates anyone.
create function public.import_member(p_org uuid, p jsonb) returns uuid
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select user_id from public.memberships where org_id = p_org and user_id = nullif(p->>'id', '')::uuid),
    (select m.user_id from public.memberships m join auth.users u on u.id = m.user_id
      where m.org_id = p_org and lower(u.email) = lower(btrim(p->>'email')) limit 1));
$$;

create function public.import_stamp(p_entity text, p_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case p_entity
    when 'ticket' then (select updated_at::text from public.tickets where id = p_id)
    when 'task' then (select updated_at::text from public.tasks where id = p_id)
    when 'project' then (select updated_at::text from public.projects where id = p_id)
    when 'contact' then (select md5(full_name || '|' || company || '|' || is_blocked::text) from public.contacts where id = p_id)
    when 'ticket_comment' then (select md5(body) from public.ticket_comments where id = p_id)
    when 'task_comment' then (select md5(body) from public.task_comments where id = p_id)
    when 'checklist' then (select md5(title || '|' || done::text) from public.task_checklist_items where id = p_id)
    when 'label' then (select md5(name || '|' || color) from public.labels where id = p_id)
  end;
$$;

-- Has anybody worked on it since the import wrote it?
create function public.import_edited(p_entity text, p_id uuid, p_stamp text, p_at timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.import_stamp(p_entity, p_id) is distinct from p_stamp
    or exists (select 1 from public.attachments a where a.entity_id = p_id and a.created_at > p_at)
    or case p_entity
      when 'ticket' then
           exists (select 1 from public.ticket_events e where e.ticket_id = p_id and e.created_at > p_at)
        or exists (select 1 from public.ticket_comments c where c.ticket_id = p_id
                    and not exists (select 1 from public.import_items i where i.entity_id = c.id))
        or exists (select 1 from public.time_entries e where e.ticket_id = p_id)
        or exists (select 1 from public.ticket_approvals a where a.ticket_id = p_id)
        or exists (select 1 from public.tasks k where k.ticket_id = p_id)
      when 'task' then
           exists (select 1 from public.task_events e where e.task_id = p_id and e.created_at > p_at)
        or exists (select 1 from public.task_comments c where c.task_id = p_id
                    and (c.edited_at is not null or not exists (select 1 from public.import_items i where i.entity_id = c.id)))
        or exists (select 1 from public.time_entries e where e.task_id = p_id)
      when 'project' then
           exists (select 1 from public.tasks k where k.project_id = p_id)   -- anything still inside keeps the project
        or exists (select 1 from public.milestones m where m.project_id = p_id)
        or exists (select 1 from public.project_docs d where d.project_id = p_id)
      when 'contact' then exists (select 1 from public.tickets t where t.contact_id = p_id)
      when 'label' then exists (select 1 from public.task_labels l where l.label_id = p_id)
      else false
    end;
$$;

-- The name on an imported comment is what the file said: the person never wrote it here. imported_by says who vouched for it.
alter table public.task_comments add column imported_by uuid references public.profiles (id);
create index on public.task_comments (imported_by) where imported_by is not null;

-- Comments and checklist lines are added by key, so a re-run adds only the new ones.
create function public.import_children(p_import public.imports, p_entity text, p_id uuid, p_key text, p_row jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare c jsonb; v_key text; v_author uuid; v_new uuid; v_body text; v_name text; v_at timestamptz; v_kind text; n integer := 0;
  v_org uuid := p_import.org_id;
begin
  v_kind := p_entity || '_comment';
  for c in select * from jsonb_array_elements(coalesce(p_row->'comments', '[]')) loop
    v_key := left(p_key || '/' || (c->>'key'), 600);
    continue when exists (select 1 from public.import_items where org_id = v_org and source = p_import.source and entity = v_kind and source_key = v_key);
    v_author := public.import_member(v_org, c->'author');
    v_name := nullif(btrim(c->'author'->>'name'), '');
    v_body := c->>'body';
    if v_author is null then  -- not a member: the original name stays on the comment, under the importer's account
      v_author := p_import.created_by;
      v_body := '[' || coalesce(v_name, '?') || '] ' || v_body;
    end if;
    v_at := coalesce((c->>'created_at')::timestamptz, now());
    if p_entity = 'ticket' then
      insert into public.ticket_comments (ticket_id, author_id, body, is_internal, created_at, imported_by)
      values (p_id, v_author, v_body, coalesce((c->>'internal')::boolean, false), v_at, auth.uid()) returning id into v_new;
    else
      insert into public.task_comments (org_id, task_id, author_id, body, created_at, imported_by)
      values (v_org, p_id, v_author, v_body, v_at, auth.uid()) returning id into v_new;
    end if;
    insert into public.import_items (org_id, source, entity, source_key, entity_id, import_id, stamp)
    values (v_org, p_import.source, v_kind, v_key, v_new, p_import.id, public.import_stamp(v_kind, v_new));
    n := n + 1;
  end loop;

  if p_entity = 'task' then
    for c in select * from jsonb_array_elements(coalesce(p_row->'checklist', '[]')) loop
      v_key := left(p_key || '/' || (c->>'key'), 600);
      continue when exists (select 1 from public.import_items where org_id = v_org and source = p_import.source and entity = 'checklist' and source_key = v_key);
      insert into public.task_checklist_items (org_id, task_id, title, done, rank)
      values (v_org, p_id, c->>'title', coalesce((c->>'done')::boolean, false), coalesce((c->>'rank')::double precision, n))
      returning id into v_new;
      insert into public.import_items (org_id, source, entity, source_key, entity_id, import_id, stamp)
      values (v_org, p_import.source, 'checklist', v_key, v_new, p_import.id, public.import_stamp('checklist', v_new));
      n := n + 1;
    end loop;
  end if;
  return n;
end $$;

-- One item. Raises on bad data; the caller turns that into a "skipped" line without losing the rest of the batch.
create function public.import_one(p_import public.imports, p_row jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid := p_import.org_id;
  v_entity text := p_row->>'entity';
  v_key text := left(p_row->>'key', 600);
  v_sum text := md5((p_row - 'comments' - 'checklist' - 'notes')::text);
  v_item public.import_items;
  v_id uuid;
  v_outcome text := 'imported';
  v_reason text;
  v_notes jsonb := coalesce(p_row->'notes', '[]');
  v_edited boolean := false;
  v_added integer := 0;
  v_title text := btrim(coalesce(p_row->>'title', ''));
  v_desc text := coalesce(p_row->>'description', '');
  v_created timestamptz := coalesce((p_row->>'created_at')::timestamptz, now());
  v_updated timestamptz := coalesce((p_row->>'updated_at')::timestamptz, (p_row->>'created_at')::timestamptz, now());
  v_resolved timestamptz := (p_row->>'resolved_at')::timestamptz;
  v_priority public.priority := coalesce((p_row->>'priority')::public.priority, 'normal');
  v_status text := p_row->>'status';
  v_requester uuid;
  v_contact uuid;
  v_assignee uuid;
  v_project uuid;
  v_email text;
  v_limit bigint;
  p jsonb;
  l jsonb;
  v_label uuid;
begin
  if v_key is null or v_key = '' or v_entity not in ('project', 'ticket', 'task', 'contact') then raise exception 'Unreadable row'; end if;

  select * into v_item from public.import_items
    where org_id = v_org and source = p_import.source and entity = v_entity and source_key = v_key;
  if v_item.entity_id is not null and public.import_stamp(v_entity, v_item.entity_id) is null then
    delete from public.import_items where org_id = v_org and source = p_import.source and entity = v_entity and source_key = v_key;
    v_item := null; -- deleted in ProjectFlow since: bringing it back is not a duplicate
  end if;
  v_id := v_item.entity_id;

  if v_id is not null then
    -- two different CSV files can both number their rows 1, 2, 3: never overwrite one with the other
    if p_import.source = 'csv' and v_entity in ('ticket', 'task') and exists (
      select 1 from (select title, created_at from public.tickets where id = v_id union all select title, created_at from public.tasks where id = v_id) x
      where x.title <> v_title and (p_row->>'created_at' is null or x.created_at <> v_created)
    ) then
      raise exception 'Same ID as a different item from an earlier import';
    end if;
    v_edited := case v_entity when 'contact' then public.import_stamp(v_entity, v_id) is distinct from v_item.stamp
      when 'project' then public.import_stamp(v_entity, v_id) is distinct from v_item.stamp
      else public.import_edited(v_entity, v_id, v_item.stamp, v_item.stamp_at) end;
  end if;

  if v_entity = 'contact' then
    v_email := lower(btrim(p_row->>'email'));
    if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+$' then raise exception 'Missing or invalid email address'; end if;
    if v_id is null then
      select id into v_id from public.contacts where org_id = v_org and email = v_email;
      if v_id is not null then
        return jsonb_build_object('outcome', 'skipped', 'reason', 'A contact with this address already exists', 'id', v_id, 'notes', v_notes);
      end if;
      insert into public.contacts (org_id, email, full_name, company, created_at)
      values (v_org, v_email, left(coalesce(p_row->>'full_name', ''), 120), left(coalesce(p_row->>'company', ''), 120), v_created)
      returning id into v_id;
    elsif v_item.checksum = v_sum then v_outcome := 'skipped'; v_reason := 'Already imported';
    elsif v_edited then v_outcome := 'skipped'; v_reason := 'Edited in ProjectFlow since the last import: left as it is';
    else
      update public.contacts set full_name = left(coalesce(p_row->>'full_name', ''), 120), company = left(coalesce(p_row->>'company', ''), 120) where id = v_id;
      v_outcome := 'updated';
    end if;

  elsif v_entity = 'project' then
    if char_length(v_title) < 3 then v_title := rpad(v_title, 3, '·'); end if;
    if v_id is null then
      v_limit := public.org_limit(v_org, 'projects');
      if v_limit is not null and (select count(*) from public.projects where org_id = v_org and status::text not in ('done', 'rejected', 'cancelled')) >= v_limit then
        raise exception 'The project limit of your plan is reached';
      end if;
      insert into public.projects (org_id, owner_id, title, description, status, created_at, updated_at)
      values (v_org, p_import.created_by, left(v_title, 200), v_desc, 'in_progress', v_created, v_updated)
      returning id into v_id;
    elsif v_item.checksum = v_sum then v_outcome := 'skipped'; v_reason := 'Already imported';
    elsif v_edited then v_outcome := 'skipped'; v_reason := 'Edited in ProjectFlow since the last import: left as it is';
    else
      update public.projects set title = left(v_title, 200), description = v_desc where id = v_id;
      v_outcome := 'updated';
    end if;

  else
    v_assignee := null;
    for p in select * from jsonb_array_elements(coalesce(p_row->'assignees', '[]')) loop
      if public.import_member(v_org, p) is null and v_item.entity_id is null then
        v_notes := v_notes || to_jsonb('Assignee not in this workspace: ' || coalesce(p->>'name', p->>'email', '?'));
      end if;
    end loop;

    if v_entity = 'ticket' then
      select m.user_id into v_assignee from jsonb_array_elements(coalesce(p_row->'assignees', '[]')) a(j)
        join public.memberships m on m.org_id = v_org and m.user_id = public.import_member(v_org, a.j) and m.role <> 'requester' limit 1;
      v_status := coalesce(v_status, 'new');
      -- unassigned work stays "new": the queue drainer only picks up "queued", so nothing is handed out by the import
      if v_assignee is null and v_status in ('new', 'queued', 'assigned', 'in_progress') then v_status := 'new';
      elsif v_status in ('new', 'queued') then v_status := 'assigned';
      end if;
      if v_status = 'resolved' and coalesce(v_resolved, v_updated) < now() - interval '72 hours' then v_status := 'closed'; end if;
      if v_status in ('resolved', 'closed') then v_resolved := coalesce(v_resolved, v_updated); end if;
      if char_length(v_title) < 3 then raise exception 'The title is missing or shorter than 3 characters'; end if;
    else
      v_status := coalesce(v_status, 'todo');
      if v_title = '' then raise exception 'The title is missing or shorter than 3 characters'; end if;
      if p_row->>'project_key' is not null then
        select entity_id into v_project from public.import_items
          where org_id = v_org and source = p_import.source and entity = 'project' and source_key = p_row->>'project_key';
        if v_project is null or not exists (select 1 from public.projects where id = v_project) then raise exception 'Its project was not imported'; end if;
      elsif p_row->>'project_id' is not null then
        select id into v_project from public.projects where id = (p_row->>'project_id')::uuid and org_id = v_org;
        if v_project is null then raise exception 'Its project was not imported'; end if;
      end if;
    end if;

    if v_id is null and v_entity = 'ticket' then
      v_requester := public.import_member(v_org, p_row->'requester');
      if v_requester is null then
        v_email := lower(btrim(p_row->'requester'->>'email'));
        if v_email ~ '^[^@\s]+@[^@\s]+$' and length(v_email) <= 254 then
          if not exists (select 1 from public.contacts where org_id = v_org and email = v_email) then
            v_contact := public.contact_upsert(v_org, v_email, p_row->'requester'->>'name');
            insert into public.import_items (org_id, source, entity, source_key, entity_id, import_id, stamp)
            values (v_org, p_import.source, 'contact', v_email, v_contact, p_import.id, public.import_stamp('contact', v_contact))
            on conflict (org_id, source, entity, source_key) do update set entity_id = excluded.entity_id, import_id = excluded.import_id, stamp = excluded.stamp;
          else
            v_contact := public.contact_upsert(v_org, v_email, '');
          end if;
        else
          v_requester := p_import.created_by;
          if nullif(btrim(p_row->'requester'->>'name'), '') is not null then
            v_desc := left('[' || btrim(p_row->'requester'->>'name') || '] ' || v_desc, 20000);
            v_notes := v_notes || to_jsonb('Requester has no member account or email, name kept in the description: ' || (p_row->'requester'->>'name'));
          end if;
        end if;
      end if;
      insert into public.tickets (org_id, requester_id, contact_id, title, description, status, priority, assignee_id, created_at, updated_at, resolved_at, closed_at)
      values (v_org, v_requester, v_contact, v_title, v_desc, v_status::public.ticket_status, v_priority, v_assignee, v_created, v_updated,
              v_resolved, case when v_status = 'closed' then v_resolved end)
      returning id into v_id;
      insert into public.ticket_events (ticket_id, actor_id, type, to_value, created_at) values (v_id, v_requester, 'created', v_status, v_created);

    elsif v_id is null then
      insert into public.tasks (org_id, project_id, title, description, status, priority, due_date, start_date, estimate_hours, rank, created_by, created_at, updated_at)
      values (v_org, v_project, v_title, v_desc, v_status::public.task_status, v_priority, (p_row->>'due_date')::date, (p_row->>'start_date')::date,
              (p_row->>'estimate_hours')::real, coalesce((p_row->>'rank')::double precision, extract(epoch from v_created)), p_import.created_by, v_created, v_updated)
      returning id into v_id;
      insert into public.task_assignees (task_id, user_id)
        select distinct v_id, public.import_member(v_org, a.j) from jsonb_array_elements(coalesce(p_row->'assignees', '[]')) a(j)
        where public.import_member(v_org, a.j) is not null on conflict do nothing;
      for l in select * from jsonb_array_elements(coalesce(p_row->'labels', '[]')) loop
        select id into v_label from public.labels where org_id = v_org and lower(btrim(name)) = lower(btrim(l->>'name'));
        if v_label is null then
          insert into public.labels (org_id, name, color) values (v_org, btrim(l->>'name'), coalesce(l->>'color', 'slate')) returning id into v_label;
          insert into public.import_items (org_id, source, entity, source_key, entity_id, import_id, stamp)
          values (v_org, p_import.source, 'label', lower(btrim(l->>'name')), v_label, p_import.id, public.import_stamp('label', v_label))
          on conflict (org_id, source, entity, source_key) do update set entity_id = excluded.entity_id, import_id = excluded.import_id, stamp = excluded.stamp;
        end if;
        insert into public.task_labels (task_id, label_id, org_id) values (v_id, v_label, v_org) on conflict do nothing;
      end loop;

    elsif v_item.checksum = v_sum then v_outcome := 'skipped'; v_reason := 'Already imported';
    elsif v_edited then v_outcome := 'skipped'; v_reason := 'Edited in ProjectFlow since the last import: left as it is';
    elsif v_entity = 'ticket' then
      -- the description keeps its "[name] " line; assignee and requester are not moved by a re-run
      update public.tickets t set title = v_title,
        description = case when t.description like '[%] ' || v_desc then t.description else v_desc end,
        priority = v_priority,
        status = case when t.status::text = v_status or t.status in ('closed', 'cancelled') then t.status else v_status::public.ticket_status end,
        resolved_at = coalesce(v_resolved, t.resolved_at)
      where t.id = v_id;
      v_outcome := 'updated';
    else
      update public.tasks set title = v_title, description = v_desc, status = v_status::public.task_status, priority = v_priority,
        due_date = (p_row->>'due_date')::date where id = v_id;
      v_outcome := 'updated';
    end if;

    v_added := public.import_children(p_import, v_entity, v_id, v_key, p_row);
    if v_added > 0 and v_outcome = 'skipped' then v_outcome := 'updated'; v_reason := 'New comments or checklist lines added'; end if;

    -- automations that run on a timer: mark old items as already handled for every rule that exists today
    insert into public.automation_marks (rule_id, org_id, entity_id, mark)
      select r.id, v_org, v_id, 'idle:' || extract(epoch from greatest(t.created_at,
               (select max(c.created_at) from public.ticket_comments c where c.ticket_id = t.id)))::bigint::text
        from public.automation_rules r join public.tickets t on t.id = v_id
        where r.org_id = v_org and r.trigger->>'type' = 'ticket_idle'
      union all
      select r.id, v_org, v_id, 'overdue:' || k.due_date::text
        from public.automation_rules r join public.tasks k on k.id = v_id
        where r.org_id = v_org and r.trigger->>'type' = 'task_overdue' and k.due_date is not null
    on conflict do nothing;
  end if;

  if v_item.entity_id is null then
    insert into public.import_items (org_id, source, entity, source_key, entity_id, import_id, checksum, stamp)
    values (v_org, p_import.source, v_entity, v_key, v_id, p_import.id, v_sum, public.import_stamp(v_entity, v_id));
  elsif not v_edited then
    update public.import_items set checksum = v_sum, stamp = public.import_stamp(v_entity, v_id), stamp_at = clock_timestamp()
    where org_id = v_org and source = p_import.source and entity = v_entity and source_key = v_key;
  end if;
  return jsonb_build_object('outcome', v_outcome, 'reason', v_reason, 'id', v_id, 'notes', v_notes);
end $$;

revoke execute on function public.import_member(uuid, jsonb), public.import_stamp(text, uuid), public.import_edited(text, uuid, text, timestamptz),
  public.import_children(public.imports, text, uuid, text, jsonb), public.import_one(public.imports, jsonb) from public, anon, authenticated;

-- ═════════════════════════════════════════════ what the app calls
create function public.import_check(p_org uuid) returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.is_lead(p_org), false) then raise exception 'Only admins and managers can import'; end if;
  if not public.org_has(p_org, 'import') then raise exception 'Import is not part of your plan'; end if;
end $$;
revoke execute on function public.import_check(uuid) from public, anon, authenticated;

-- Same file again while unfinished (closed tab) = the same import, so the report and the undo stay whole.
create function public.import_start(p_org uuid, p_source text, p_kind text, p_file_name text, p_file_hash text, p_total integer, p_settings jsonb default '{}')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform public.import_check(p_org);
  if p_total is null or p_total < 1 then raise exception 'There is nothing to import in this file'; end if;
  if p_total > 60000 then raise exception 'This file is too large: split it into files of 10,000 rows'; end if;
  select id into v_id from public.imports
    where org_id = p_org and source = p_source and kind = p_kind and file_hash = p_file_hash and status = 'running'
    order by created_at desc limit 1;
  if v_id is not null then
    update public.imports set settings = coalesce(p_settings, '{}'), total = p_total where id = v_id;
    return v_id;
  end if;
  insert into public.imports (org_id, source, kind, file_name, file_hash, settings, total, created_by)
  values (p_org, p_source, p_kind, left(p_file_name, 255), p_file_hash, coalesce(p_settings, '{}'), p_total, auth.uid())
  returning id into v_id;
  return v_id;
end $$;

create function public.import_batch(p_import uuid, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v public.imports; r jsonb; res jsonb; out jsonb := '[]';
  v_sys text := coalesce(current_setting('pf.system', true), '');
begin
  select * into v from public.imports where id = p_import;
  if v.id is null then raise exception 'Import not found'; end if;
  perform public.import_check(v.org_id);
  if v.status <> 'running' then raise exception 'This import is already finished'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 200 then raise exception 'Send at most 200 rows at a time'; end if;
  perform pg_advisory_xact_lock(hashtextextended('import:' || v.org_id::text, 0)); -- two tabs can't both create the same key
  v.created_by := auth.uid();

  insert into public.import_tx (xact, org_id) values (pg_current_xact_id(), v.org_id) on conflict do nothing;
  perform set_config('pf.system', 'on', true); -- original dates and states, written for other people
  for r in select * from jsonb_array_elements(p_rows) loop
    begin
      res := public.import_one(v, r);
    exception when others then
      res := jsonb_build_object('outcome', 'skipped', 'reason', sqlerrm, 'notes', coalesce(r->'notes', '[]'));
    end;
    insert into public.import_rows as x (import_id, org_id, entity, source_key, title, outcome, reason, notes, entity_id)
    values (v.id, v.org_id, coalesce(r->>'entity', '?'), left(coalesce(r->>'key', '?'), 600),
            left(coalesce(nullif(r->>'title', ''), r->>'email', ''), 200), res->>'outcome', res->>'reason', coalesce(res->'notes', '[]'), (res->>'id')::uuid)
    on conflict (import_id, entity, source_key) do update
      set outcome = excluded.outcome, reason = excluded.reason, notes = excluded.notes, entity_id = excluded.entity_id, title = excluded.title
      where x.outcome = 'skipped' or excluded.outcome <> 'skipped'; -- resuming keeps "imported", not "already imported"
    out := out || jsonb_build_array(jsonb_build_object('key', r->>'key', 'outcome', res->>'outcome', 'reason', res->>'reason'));
  end loop;
  perform set_config('pf.system', v_sys, true);
  delete from public.import_tx where xact = pg_current_xact_id();
  return out;
end $$;

create function public.import_finish(p_import uuid) returns void language plpgsql security definer set search_path = '' as $$
declare v_org uuid;
begin
  select org_id into v_org from public.imports where id = p_import;
  if v_org is null then raise exception 'Import not found'; end if;
  perform public.import_check(v_org);
  update public.imports set status = 'done', finished_at = now() where id = p_import and status = 'running';
end $$;

-- Removes what this import created and nobody has touched since. p_dry runs the same deletes and rolls them back, so the count is exact.
create function public.import_undo(p_import uuid, p_dry boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v public.imports; i public.import_items; v_removed jsonb := '{}'; v_kept jsonb := '{}'; v_parent uuid; v_gone boolean;
  v_sys text := coalesce(current_setting('pf.system', true), '');
begin
  select * into v from public.imports where id = p_import;
  if v.id is null then raise exception 'Import not found'; end if;
  if not coalesce(public.is_lead(v.org_id), false) then raise exception 'Only admins and managers can import'; end if;
  if v.status = 'undone' then raise exception 'This import was already undone'; end if;
  perform pg_advisory_xact_lock(hashtextextended('import:' || v.org_id::text, 0));
  begin
    insert into public.import_tx (xact, org_id) values (pg_current_xact_id(), v.org_id) on conflict do nothing;
    perform set_config('pf.system', 'on', true);
    -- children first: what this import added to items that stay. Then items, then what only they used.
    for i in select * from public.import_items where import_id = p_import
      order by array_position(array['ticket_comment', 'task_comment', 'checklist', 'ticket', 'task', 'project', 'contact', 'label'], entity)
    loop
      v_parent := case i.entity
        when 'ticket_comment' then (select ticket_id from public.ticket_comments where id = i.entity_id)
        when 'task_comment' then (select task_id from public.task_comments where id = i.entity_id)
        when 'checklist' then (select task_id from public.task_checklist_items where id = i.entity_id) end;
      -- lines of an item this import also created go (or stay) with that item
      continue when v_parent is not null and exists (select 1 from public.import_items where import_id = p_import and entity_id = v_parent);
      v_gone := public.import_stamp(i.entity, i.entity_id) is null;
      if not v_gone and public.import_edited(i.entity, i.entity_id, i.stamp, i.stamp_at) then
        v_kept := jsonb_set(v_kept, array[i.entity], to_jsonb(coalesce((v_kept->>i.entity)::int, 0) + 1));
        continue;
      end if;
      if not v_gone then
        case i.entity
          when 'ticket' then delete from public.tickets where id = i.entity_id;
          when 'task' then delete from public.tasks where id = i.entity_id;
          when 'project' then delete from public.projects where id = i.entity_id;
          when 'contact' then delete from public.contacts where id = i.entity_id;
          when 'ticket_comment' then delete from public.ticket_comments where id = i.entity_id;
          when 'task_comment' then delete from public.task_comments where id = i.entity_id;
          when 'checklist' then delete from public.task_checklist_items where id = i.entity_id;
          when 'label' then delete from public.labels where id = i.entity_id;
        end case;
        v_removed := jsonb_set(v_removed, array[i.entity], to_jsonb(coalesce((v_removed->>i.entity)::int, 0) + 1));
      end if;
      delete from public.import_items where org_id = i.org_id and source = i.source and entity = i.entity and source_key = i.source_key;
    end loop;
    -- forget the lines that left with their parent
    delete from public.import_items x where x.import_id = p_import and x.entity in ('ticket_comment', 'task_comment', 'checklist')
      and public.import_stamp(x.entity, x.entity_id) is null;
    update public.imports set status = 'undone', finished_at = now() where id = p_import;
    perform set_config('pf.system', v_sys, true);
    delete from public.import_tx where xact = pg_current_xact_id();
    if p_dry then raise exception using errcode = 'PFDRY', message = 'dry run'; end if;
  exception when sqlstate 'PFDRY' then null; -- everything above is rolled back, the counts stay
  end;
  return jsonb_build_object('removed', v_removed, 'kept', v_kept);
end $$;

revoke execute on function public.import_start(uuid, text, text, text, text, integer, jsonb), public.import_batch(uuid, jsonb),
  public.import_finish(uuid), public.import_undo(uuid, boolean) from public, anon;
grant execute on function public.import_start(uuid, text, text, text, text, integer, jsonb), public.import_batch(uuid, jsonb),
  public.import_finish(uuid), public.import_undo(uuid, boolean) to authenticated;
