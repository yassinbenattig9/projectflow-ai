-- One search for the ⌘K palette: tickets (title, description, messages), tasks, projects, articles, customers and file names.
-- @exposes: search_ids, search_ticket_ids
--
-- Two layers on purpose. Row-level security hides rows before a text index can be used (@@ is not leakproof), so
-- search_ids and search_ticket_ids (definer) find ids through the indexes, already limited to what the caller may see, and
-- search_all (palette) and search_tickets (ticket list), both invoker, read those rows back under row-level security.
-- A mistake in the first layer cannot show a row.

create extension if not exists pg_trgm with schema extensions; -- finds names that look alike, through an index
create extension if not exists fuzzystrmatch with schema extensions; -- then keeps those one or two letters away

-- Words as search compares them: no accents (files named on a Mac use decomposed ones), no case, punctuation = a space.
create function public.search_words(p text)
returns text language sql immutable parallel safe set search_path = '' as $$
  select btrim(regexp_replace(public.kb_fold(normalize(coalesce(p, ''), nfc)), '[^[:alnum:]]+', ' ', 'g'));
$$;
create function public.search_vector(p text)
returns tsvector language sql immutable parallel safe set search_path = '' as $$
  select to_tsvector('simple'::regconfig, public.search_words(p));
$$;
-- The workspace is a word of the document, so the index itself leaves out the rows of every other workspace.
create function public.search_vector(p_org uuid, p text)
returns tsvector language sql immutable parallel safe set search_path = '' as $$
  select public.search_vector(p) || array_to_tsvector(array[p_org::text]);
$$;

create index tickets_search_idx on public.tickets using gin (public.search_vector(org_id, title || ' ' || description));
create index tasks_search_idx on public.tasks using gin (public.search_vector(org_id, title || ' ' || description));
create index projects_search_idx on public.projects using gin (public.search_vector(org_id, title || ' ' || description));
create index contacts_search_idx on public.contacts using gin (public.search_vector(org_id, full_name || ' ' || email || ' ' || company));
create index attachments_search_idx on public.attachments using gin (public.search_vector(org_id, filename));
-- shortcut: messages carry no org_id, so a word is looked up in every workspace, then joined to its tickets;
-- add org_id to ticket_comments when the whole platform passes a few million messages.
create index ticket_comments_search_idx on public.ticket_comments using gin (public.search_vector(body));

-- typing mistakes: names only, by groups of three letters
create index tickets_title_trgm on public.tickets using gin (public.search_words(title) extensions.gin_trgm_ops);
create index tasks_title_trgm on public.tasks using gin (public.search_words(title) extensions.gin_trgm_ops);
create index projects_title_trgm on public.projects using gin (public.search_words(title) extensions.gin_trgm_ops);
create index kb_articles_title_trgm on public.kb_articles using gin (public.search_words(title) extensions.gin_trgm_ops);
create index contacts_name_trgm on public.contacts using gin (public.search_words(full_name || ' ' || email || ' ' || company) extensions.gin_trgm_ops);
create index attachments_name_trgm on public.attachments using gin (public.search_words(filename) extensions.gin_trgm_ops);

-- The words of a query: all of them, and the last letters may be missing. Null when nothing is worth searching.
create function public.search_query(p text)
returns tsquery language sql immutable parallel safe set search_path = '' as $$
  with w as (select x from unnest(string_to_array(public.search_words(left(p, 200)), ' ')) with ordinality u(x, n) where x <> '' order by n limit 8),
  k as (select x, x = any (public.kb_terms(p)) or x ~ '[0-9]' as useful from w)
  select case when max(length(x)) >= 2 then
    to_tsquery('simple'::regconfig, string_agg(case when length(x) > 1 then x || ':*' else x end, ' & ')) end
  from k where useful or not exists (select 1 from k where useful); -- "the printer" is about the printer
$$;

-- Every word of the query (4 letters or more) starts a word of the name, or is a letter or two away from one.
create function public.search_near(p_words text, p_name text)
returns boolean language sql immutable parallel safe set search_path = '' as $$
  select not exists (select 1 from unnest(string_to_array(p_words, ' ')) w where length(w) >= 4 and not exists (
    select 1 from unnest(string_to_array(p_name, ' ')) x where starts_with(x, w)
      or extensions.levenshtein_less_equal(left(w, 60), left(x, 60), case when length(w) > 5 then 2 else 1 end) <= case when length(w) > 5 then 2 else 1 end));
$$;

-- Every ticket that matches: its number, title, description, messages, and for staff who asked (member or customer).
-- When nothing matches as typed, titles that are nearly the same (near = true).
-- my_watched_tickets() (followers) comes with migration 430: plpgsql looks it up when the search runs.
create function public.search_ticket_ids(p_org uuid, p_query text)
returns table (id uuid, near boolean)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_role text := public.my_role(p_org);
  v_staff boolean := coalesce(v_role in ('agent', 'manager', 'admin'), false);
  v_words tsquery := public.search_query(p_query);
  v_q tsquery;
  v_number integer := (regexp_match(btrim(p_query), '^(?:tck-?|#)?0*(\d{1,9})$', 'i'))[1]::integer;
  v_text text := public.search_words(left(p_query, 200));
  v_long text;
begin
  if v_role is null or v_uid is null then return; end if;
  v_q := v_words && quote_literal(p_org::text)::tsquery;
  return query
  with hit as (
    select t.id from public.tickets t where t.org_id = p_org and public.search_vector(t.org_id, t.title || ' ' || t.description) @@ v_q
    union
    select c.ticket_id from public.ticket_comments c where public.search_vector(c.body) @@ v_words and (v_staff or not c.is_internal)
    union
    select t.id from public.tickets t where t.org_id = p_org and t.number = v_number
    union
    select t.id from public.tickets t where v_staff and t.org_id = p_org and t.contact_id in (
      select c.id from public.contacts c where c.org_id = p_org and public.search_vector(c.org_id, c.full_name || ' ' || c.email || ' ' || c.company) @@ v_q)
    union
    select t.id from public.tickets t where v_staff and t.org_id = p_org and t.requester_id in (
      select m.user_id from public.memberships m join public.profiles p on p.id = m.user_id where m.org_id = p_org and public.search_vector(p.full_name) @@ v_words)
  )
  select t.id, false from hit h join public.tickets t on t.id = h.id
  where t.org_id = p_org and (v_staff or t.requester_id = v_uid or t.id in (select public.my_approval_tickets())
      or t.id in (select public.my_watched_tickets()));
  if found then return; end if;

  select w into v_long from unnest(string_to_array(v_text, ' ')) w where w ~ '[^0-9]' order by length(w) desc limit 1;
  if coalesce(length(v_long), 0) < 4 or v_number is not null then return; end if;
  perform set_config('pg_trgm.word_similarity_threshold', '0.3', true); -- two letters swapped in a 7-letter word score 0.33
  return query
  select t.id, true from public.tickets t
  where t.org_id = p_org and public.search_words(t.title) operator(extensions.%>) v_long and public.search_near(v_text, public.search_words(t.title))
    and (v_staff or t.requester_id = v_uid or t.id in (select public.my_approval_tickets())
      or t.id in (select public.my_watched_tickets()));
end $$;

-- The same, as ticket rows under row-level security. PostgREST can filter, order, page, count and embed on it like the table:
--   supabase.rpc("search_tickets", { p_org, p_query }).select("*, contacts(…)").in("status", […]).order("resolution_due")
create function public.search_tickets(p_org uuid, p_query text)
returns setof public.tickets language sql stable set search_path = '' as $$
  select t.* from public.tickets t where t.org_id = p_org and t.id in (select s.id from public.search_ticket_ids(p_org, p_query) s);
$$;

create function public.search_ids(p_org uuid, p_query text, p_lang text default null)
returns table (kind text, id uuid, pos integer)
rows 40
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_role text := public.my_role(p_org);
  v_staff boolean := coalesce(v_role in ('agent', 'manager', 'admin'), false);
  v_words tsquery := public.search_query(p_query);
  v_q tsquery;
  v_number integer := (regexp_match(btrim(p_query), '^(?:tck-?|#)?0*(\d{1,9})$', 'i'))[1]::integer;
  v_text text := public.search_words(left(p_query, 200));
  v_long text;
  v_found integer;
  v_tickets uuid[];
  v_near boolean;
begin
  if v_role is null or v_uid is null or v_words is null then return; end if;
  v_q := v_words && quote_literal(p_org::text)::tsquery;

  select array_agg(x.id order by x.n), bool_or(x.near) into v_tickets, v_near from (
    select t.id, s.near, row_number() over (order by t.number is not distinct from v_number desc,
      t.status not in ('resolved', 'closed', 'cancelled') desc, t.created_at desc) as n
    from public.search_ticket_ids(p_org, p_query) s join public.tickets t on t.id = s.id
    order by 3 limit 10) x;

  return query
  (select 'ticket', x.id, x.n::integer from unnest(v_tickets) with ordinality x(id, n))
  union all
  (select 'task', t.id, row_number() over (order by t.status <> 'done' desc, t.created_at desc)::integer
   from public.tasks t
   where t.org_id = p_org and public.search_vector(t.org_id, t.title || ' ' || t.description) @@ v_q
     and (v_staff or public.task_visible_to(t.org_id, t.id, t.project_id, t.created_by, v_uid))
   order by 3 limit 6)
  union all
  (select 'project', p.id, row_number() over (order by p.status not in ('done', 'cancelled', 'rejected') desc, p.created_at desc)::integer
   from public.projects p where p.org_id = p_org and public.search_vector(p.org_id, p.title || ' ' || p.description) @@ v_q
   order by 3 limit 4)
  union all
  (select 'article', b.id, row_number() over (order by b.score desc, b.updated_at desc)::integer
   from (select distinct on (a.group_id) a.id, a.updated_at, ts_rank(a.search, v_words) as score
         from public.kb_articles a
         where a.org_id = p_org and a.search @@ v_words and a.status <> 'archived'
           and (v_staff or (a.status = 'published' and a.audience = 'everyone'))
         order by a.group_id, (a.lang = p_lang) desc nulls last) b
   order by 3 limit 5)
  union all
  (select 'contact', c.id, row_number() over (order by c.created_at desc)::integer
   from public.contacts c
   where v_staff and c.org_id = p_org and c.merged_into is null
     and public.search_vector(c.org_id, c.full_name || ' ' || c.email || ' ' || c.company) @@ v_q
   order by 3 limit 5)
  union all
  (select 'file', a.id, row_number() over (order by a.created_at desc)::integer
   from public.attachments a
   where a.org_id = p_org and public.search_vector(a.org_id, a.filename) @@ v_q
     -- a requester: files they sent, or on their tickets and tasks. Project files are found from the project.
     and (v_staff or a.uploaded_by = v_uid
       or exists (select 1 from public.tickets t where t.org_id = p_org and t.requester_id = v_uid
                  and t.id = coalesce((select c.ticket_id from public.ticket_comments c where c.id = a.entity_id and not c.is_internal), a.entity_id))
       or exists (select 1 from public.tasks t where t.id = a.entity_id and public.task_visible_to(t.org_id, t.id, t.project_id, t.created_by, v_uid)))
   order by 3 limit 5);
  get diagnostics v_found = row_count;
  if v_near then v_found := v_found - cardinality(v_tickets); end if;

  -- Close to nothing with the words as typed: look for names that are nearly the same ("pritner").
  select w into v_long from unnest(string_to_array(v_text, ' ')) w where w ~ '[^0-9]' order by length(w) desc limit 1;
  if v_found >= 3 or coalesce(length(v_long), 0) < 4 or v_number is not null then return; end if;
  perform set_config('pg_trgm.word_similarity_threshold', '0.3', true);

  return query
  with name as (
    select 'task' as kind, t.id, public.search_words(t.title) as name, t.status <> 'done' as is_open, t.created_at
    from public.tasks t where t.org_id = p_org and public.search_words(t.title) operator(extensions.%>) v_long
      and (v_staff or public.task_visible_to(t.org_id, t.id, t.project_id, t.created_by, v_uid))
    union all
    select 'project', p.id, public.search_words(p.title), p.status not in ('done', 'cancelled', 'rejected'), p.created_at
    from public.projects p where p.org_id = p_org and public.search_words(p.title) operator(extensions.%>) v_long
    union all
    select 'article', a.id, public.search_words(a.title), a.lang is not distinct from p_lang, a.updated_at
    from public.kb_articles a where a.org_id = p_org and public.search_words(a.title) operator(extensions.%>) v_long
      and a.status <> 'archived' and (v_staff or (a.status = 'published' and a.audience = 'everyone'))
    union all
    select 'contact', c.id, public.search_words(c.full_name || ' ' || c.email || ' ' || c.company), true, c.created_at
    from public.contacts c where v_staff and c.org_id = p_org and c.merged_into is null
      and public.search_words(c.full_name || ' ' || c.email || ' ' || c.company) operator(extensions.%>) v_long
    union all
    select 'file', a.id, public.search_words(a.filename), true, a.created_at
    from public.attachments a where a.org_id = p_org and public.search_words(a.filename) operator(extensions.%>) v_long
      and (v_staff or a.uploaded_by = v_uid)
  ), near as (
    select n.*, row_number() over (partition by n.kind order by round(extensions.word_similarity(v_text, n.name)::numeric, 1) desc, n.is_open desc, n.created_at desc) as r
    from name n
    where public.search_near(v_text, n.name)
  )
  select n.kind, n.id, (100 + n.r)::integer from near n where n.r <= 5; -- after the exact ones; search_all drops repeats
end $$;

-- What the palette shows. `place` says where the words were found when the title doesn't have them.
create function public.search_all(p_org uuid, p_query text, p_lang text default null)
returns table (kind text, id uuid, title text, number integer, status text, person text, at timestamptz, place text, snippet text, parent text, parent_id uuid, slug text)
language sql stable set search_path = '' as $$
  with ids as materialized (select s.kind, s.id, min(s.pos) as pos from public.search_ids(p_org, p_query, p_lang) s group by 1, 2),
  q as (select public.search_query(p_query) as words),
  found as (
    select i.kind, i.id, i.pos, t.title, t.number, t.status::text as status, coalesce(p.full_name, nullif(c.full_name, ''), c.email) as person, t.created_at as at,
      case when public.search_vector(t.title) @@ q.words then null
           when m.is_internal then 'note' when m.id is not null then 'message'
           when public.search_vector(t.title || ' ' || t.description) @@ q.words then 'description' end as place,
      coalesce(m.body, t.description) as body, null::text as parent, null::uuid as parent_id, null::text as slug
    from ids i cross join q
    cross join lateral (select x.* from public.tickets x where x.id = i.id limit 1) t -- limit: one lookup per id, whatever the planner guesses
    left join public.profiles p on p.id = t.requester_id
    left join public.contacts c on c.id = t.contact_id
    left join lateral (select x.id, x.body, x.is_internal from public.ticket_comments x
      where x.ticket_id = t.id and public.search_vector(x.body) @@ q.words and not public.search_vector(t.title || ' ' || t.description) @@ q.words
      order by x.created_at desc limit 1) m on true
    where i.kind = 'ticket'
    union all
    select i.kind, i.id, i.pos, t.title, null, t.status::text, p.title, t.created_at, null, null, null, null, null
    from ids i join public.tasks t on t.id = i.id left join public.projects p on p.id = t.project_id where i.kind = 'task'
    union all
    select i.kind, i.id, i.pos, p.title, null, p.status::text, o.full_name, p.created_at, null, null, null, null, null
    from ids i join public.projects p on p.id = i.id left join public.profiles o on o.id = p.owner_id where i.kind = 'project'
    union all
    select i.kind, i.id, i.pos, a.title, null, a.status::text, null, a.updated_at, null, null, null, null, a.slug
    from ids i join public.kb_articles a on a.id = i.id where i.kind = 'article'
    union all
    select i.kind, i.id, i.pos, coalesce(nullif(c.full_name, ''), c.email), null, null, coalesce(nullif(c.company, ''), c.email), c.created_at, null, null, null, null, null
    from ids i join public.contacts c on c.id = i.id where i.kind = 'contact'
    union all
    select i.kind, i.id, i.pos, a.filename, null, null, u.full_name, a.created_at, null, null,
      case a.entity_type when 'comment' then 'ticket' else a.entity_type end,
      case a.entity_type when 'comment' then (select c.ticket_id from public.ticket_comments c where c.id = a.entity_id)
        when 'doc' then (select d.project_id from public.project_docs d where d.id = a.entity_id) else a.entity_id end,
      case a.entity_type when 'kb_article' then (select k.slug from public.kb_articles k where k.id = a.entity_id) when 'doc' then a.entity_id::text end
    from ids i join public.attachments a on a.id = i.id left join public.profiles u on u.id = a.uploaded_by where i.kind = 'file'
  )
  select f.kind, f.id, f.title, f.number, f.status, f.person, f.at, f.place,
    -- the text around the longest word; kb_fold keeps every letter in its place
    case when f.place is not null then btrim(regexp_replace(substr(f.body, greatest(1, position(
      (select w from unnest(string_to_array(public.search_words(p_query), ' ')) w order by length(w) desc limit 1) in public.kb_fold(f.body)) - 30), 120), '\s+', ' ', 'g')) end,
    f.parent, f.parent_id, f.slug
  from found f
  order by array_position(array['ticket', 'task', 'project', 'article', 'contact', 'file'], f.kind), f.pos;
$$;

revoke execute on function public.search_ids(uuid, text, text), public.search_all(uuid, text, text),
  public.search_ticket_ids(uuid, text), public.search_tickets(uuid, text) from public, anon;
grant execute on function public.search_ids(uuid, text, text), public.search_all(uuid, text, text),
  public.search_ticket_ids(uuid, text), public.search_tickets(uuid, text) to authenticated;
