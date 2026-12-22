-- ProjectFlow AI — files: attachments on tickets, ticket comments, tasks, projects, KB articles and project docs,
-- stored in a private Supabase Storage bucket, plus per-project Markdown documents with version history.
-- Visibility always follows the parent: a file is readable exactly when the thing it is attached to is.
-- No security-definer function is exposed: the helpers below run as the caller, so the parents' own RLS decides.

-- ───────────────────────────────────────────── storage bucket (private, 25 MB, common office/image/pdf/text/zip types)
-- (inserted once; the update below keeps an existing bucket's list in step)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values (
  'attachments', 'attachments', false, 26214400, array[
    'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/heic', 'image/heif',
    'application/pdf', 'text/plain', 'text/csv', 'text/markdown', 'application/json',
    'application/zip', 'application/x-zip-compressed',
    'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.oasis.opendocument.text', 'application/vnd.oasis.opendocument.spreadsheet',
    'application/vnd.oasis.opendocument.presentation'])
on conflict (id) do update set allowed_mime_types = excluded.allowed_mime_types, file_size_limit = excluded.file_size_limit;

-- ───────────────────────────────────────────── project docs
create table public.project_docs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  parent_id uuid references public.project_docs (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  body text not null default '' check (char_length(body) <= 100000),
  created_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete set null default auth.uid(),
  updated_at timestamptz not null default now(),
  check (parent_id is distinct from id)
);
create index on public.project_docs (project_id, parent_id, title);
create index on public.project_docs (parent_id);
create index on public.project_docs (org_id);
create index on public.project_docs (created_by);
create index on public.project_docs (updated_by);

create table public.project_doc_versions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  doc_id uuid not null references public.project_docs (id) on delete cascade,
  title text not null,
  body text not null,
  edited_by uuid references public.profiles (id) on delete set null, -- who wrote this version
  edited_at timestamptz not null,                                   -- when it was written
  created_at timestamptz not null default now()                     -- when it was replaced
);
create index on public.project_doc_versions (doc_id, created_at desc);
create index on public.project_doc_versions (org_id);
create index on public.project_doc_versions (edited_by);

-- ───────────────────────────────────────────── attachments
create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  entity_type text not null check (entity_type in ('ticket', 'task', 'project', 'kb_article', 'comment', 'doc')),
  entity_id uuid not null,
  storage_path text not null unique
    check (starts_with(storage_path, org_id::text || '/' || entity_type || '/' || entity_id::text || '/') and storage_path !~ '\.\.'),
  filename text not null check (char_length(btrim(filename)) between 1 and 255),
  size_bytes bigint not null check (size_bytes between 1 and 26214400),
  mime_type text not null check (char_length(mime_type) between 1 and 255),
  uploaded_by uuid not null default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now()
);
create index on public.attachments (entity_type, entity_id, created_at);
create index on public.attachments (org_id, created_at desc);
create index on public.attachments (uploaded_by);

-- ───────────────────────────────────────────── permission helpers (security invoker: the parents' RLS scopes them)
-- Staff see every project; a requester only the ones they own or are a member of.
create or replace function public.files_project_visible(p_project uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.projects p where p.id = p_project and (
    public.is_staff(p.org_id) or p.owner_id = (select auth.uid())
    or exists (select 1 from public.project_members m where m.project_id = p.id and m.user_id = (select auth.uid()))));
$$;

-- Can the caller see the entity a file hangs off? (Internal-note attachments: ticket_comments' RLS hides them from requesters.)
create or replace function public.files_can_read(p_org uuid, p_entity text, p_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select public.is_member(p_org) and case p_entity
    when 'ticket' then exists (select 1 from public.tickets t where t.id = p_id and t.org_id = p_org)
    when 'comment' then exists (select 1 from public.ticket_comments c join public.tickets t on t.id = c.ticket_id
                                where c.id = p_id and t.org_id = p_org)
    when 'task' then exists (select 1 from public.tasks t where t.id = p_id and t.org_id = p_org)
    when 'project' then exists (select 1 from public.projects p where p.id = p_id and p.org_id = p_org) and public.files_project_visible(p_id)
    when 'kb_article' then exists (select 1 from public.kb_articles a where a.id = p_id and a.org_id = p_org)
    when 'doc' then exists (select 1 from public.project_docs d where d.id = p_id and d.org_id = p_org)
    else false end;
$$;

-- Can the caller add a file there? Whoever can comment on or edit the parent.
create or replace function public.files_can_write(p_org uuid, p_entity text, p_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select public.files_can_read(p_org, p_entity, p_id) and case p_entity
    when 'comment' then public.is_staff(p_org)
      or exists (select 1 from public.ticket_comments c where c.id = p_id and c.author_id = (select auth.uid()))
    when 'kb_article' then public.is_staff(p_org)
    else true end; -- tickets, tasks, projects and docs: anyone who can see them can comment on or edit them
$$;

-- Storage object names are <org>/<entity>/<entity id>/<uuid>-<file name>.
create or replace function public.files_object_ok(p_name text, p_write boolean)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(case
    when array_length(f, 1) = 3
     and f[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and f[3] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then case when p_write then public.files_can_write(f[1]::uuid, f[2], f[3]::uuid)
              else public.files_can_read(f[1]::uuid, f[2], f[3]::uuid) end
  end, false)
  from (select storage.foldername(p_name) f) x;
$$;

create or replace function public.files_object_org(p_name text)
returns uuid language sql immutable set search_path = '' as $$
  select case when (storage.foldername(p_name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then (storage.foldername(p_name))[1]::uuid end;
$$;

-- ───────────────────────────────────────────── triggers
-- Size and type come from the stored object when Storage recorded them, not from what the browser claimed.
create or replace function public.attachments_fill()
returns trigger language plpgsql security definer set search_path = '' as $$
declare m jsonb;
begin
  select o.metadata into m from storage.objects o where o.bucket_id = 'attachments' and o.name = new.storage_path;
  new.size_bytes := coalesce((m->>'size')::bigint, new.size_bytes);
  new.mime_type := coalesce(nullif(m->>'mimetype', ''), new.mime_type);
  if (select auth.uid()) is not null then
    new.uploaded_by := (select auth.uid());
    new.created_at := now();
  end if;
  return new;
end $$;
create trigger attachments_fill before insert on public.attachments for each row execute function public.attachments_fill();

-- When a parent goes, its attachment rows go too (the stored objects are removed by the app, see the report).
create or replace function public.files_forget()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.attachments where entity_type = tg_argv[0] and entity_id = old.id;
  return null;
end $$;
create trigger files_forget after delete on public.tickets for each row execute function public.files_forget('ticket');
create trigger files_forget after delete on public.ticket_comments for each row execute function public.files_forget('comment');
create trigger files_forget after delete on public.tasks for each row execute function public.files_forget('task');
create trigger files_forget after delete on public.projects for each row execute function public.files_forget('project');
create trigger files_forget after delete on public.kb_articles for each row execute function public.files_forget('kb_article');
create trigger files_forget after delete on public.project_docs for each row execute function public.files_forget('doc');

-- Docs nest one level, stay in their project, keep who edited them, and keep the previous text on every save.
create or replace function public.project_docs_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    new.project_id := old.project_id;
    new.org_id := old.org_id;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  elsif (select auth.uid()) is not null then -- seeds (no signed-in user) keep the authors and dates they give
    new.created_by := (select auth.uid());
    new.updated_by := (select auth.uid());
    new.created_at := now();
    new.updated_at := now();
  end if;
  if new.parent_id is not null then
    if not exists (select 1 from public.project_docs p where p.id = new.parent_id and p.project_id = new.project_id and p.parent_id is null) then
      raise exception 'a page can only sit under a top-level page of the same project';
    end if;
    if exists (select 1 from public.project_docs c where c.parent_id = new.id) then
      raise exception 'a page with sub-pages can''t become a sub-page';
    end if;
  end if;
  if tg_op = 'UPDATE' then
    if new.title is distinct from old.title or new.body is distinct from old.body then
      insert into public.project_doc_versions (org_id, doc_id, title, body, edited_by, edited_at)
      values (old.org_id, old.id, old.title, old.body, old.updated_by, old.updated_at);
      new.updated_by := coalesce((select auth.uid()), new.updated_by);
      new.updated_at := now();
    else
      new.updated_by := old.updated_by;
      new.updated_at := old.updated_at;
    end if;
  end if;
  return new;
end $$;
create trigger project_docs_guard before insert or update on public.project_docs for each row execute function public.project_docs_guard();

-- Audit (admin's audit_log): uploads and deletions; doc pages created, renamed, edited and deleted (bodies left out).
create trigger audit after insert or delete on public.attachments for each row execute function public.audit_row('id');
create trigger audit after insert or update or delete on public.project_docs for each row execute function public.audit_row('id', 'body', 'updated_at');

-- ───────────────────────────────────────────── RLS
alter table public.project_docs enable row level security;
alter table public.project_doc_versions enable row level security;
alter table public.attachments enable row level security;

create policy project_docs_read on public.project_docs for select to authenticated
  using (public.is_member(org_id) and public.files_project_visible(project_id));
create policy project_docs_insert on public.project_docs for insert to authenticated with check (
  public.is_member(org_id) and public.files_project_visible(project_id)
  and exists (select 1 from public.projects p where p.id = project_id and p.org_id = project_docs.org_id));
create policy project_docs_update on public.project_docs for update to authenticated
  using (public.is_member(org_id) and public.files_project_visible(project_id))
  with check (public.is_member(org_id) and public.files_project_visible(project_id));
create policy project_docs_delete on public.project_docs for delete to authenticated
  using (public.is_member(org_id) and (created_by = (select auth.uid()) or public.can_manage_project(project_id)));
revoke insert, update on public.project_docs from anon, authenticated;
grant insert (org_id, project_id, parent_id, title, body) on public.project_docs to authenticated;
grant update (parent_id, title, body) on public.project_docs to authenticated;

create policy project_doc_versions_read on public.project_doc_versions for select to authenticated
  using (exists (select 1 from public.project_docs d where d.id = doc_id));
revoke insert, update, delete on public.project_doc_versions from anon, authenticated;

create policy attachments_read on public.attachments for select to authenticated
  using (public.files_can_read(org_id, entity_type, entity_id));
create policy attachments_insert on public.attachments for insert to authenticated with check (
  uploaded_by = (select auth.uid()) and public.files_can_write(org_id, entity_type, entity_id)
  and exists (select 1 from storage.objects o where o.bucket_id = 'attachments' and o.name = storage_path));
create policy attachments_delete on public.attachments for delete to authenticated using (
  (uploaded_by = (select auth.uid()) or public.is_lead(org_id)) and public.files_can_read(org_id, entity_type, entity_id));
revoke insert, update on public.attachments from anon, authenticated;
grant insert (org_id, entity_type, entity_id, storage_path, filename, size_bytes, mime_type) on public.attachments to authenticated;

-- Storage: the org folder must be one of the caller's orgs and the entity one they can see (or add to, for uploads).
-- No update policy: objects are never overwritten.
create policy attachments_read on storage.objects for select to authenticated
  using (bucket_id = 'attachments' and public.files_object_ok(name, false));
create policy attachments_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'attachments' and public.files_object_ok(name, true));
create policy attachments_delete on storage.objects for delete to authenticated using (
  bucket_id = 'attachments' and (owner = (select auth.uid()) or public.is_lead(public.files_object_org(name)))
  and public.files_object_ok(name, false));

revoke execute on function public.attachments_fill(), public.files_forget(), public.project_docs_guard() from public, anon, authenticated;
revoke execute on function public.files_project_visible(uuid), public.files_can_read(uuid, text, uuid), public.files_can_write(uuid, text, uuid),
  public.files_object_ok(text, boolean), public.files_object_org(text) from public, anon;
grant execute on function public.files_project_visible(uuid), public.files_can_read(uuid, text, uuid), public.files_can_write(uuid, text, uuid),
  public.files_object_ok(text, boolean), public.files_object_org(text) to authenticated, service_role;

-- ───────────────────────────────────────────── realtime
alter publication supabase_realtime add table public.attachments, public.project_docs;
-- deletes carry the filter columns (entity_id, project_id) so filtered subscriptions see them
alter table public.attachments replica identity full;
alter table public.project_docs replica identity full;
