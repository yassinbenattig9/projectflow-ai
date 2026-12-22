-- Knowledge base and self-service: categories, articles with version history, helpful votes,
-- full-text search, and deflections (a requester solved their problem from an article instead of filing a ticket).
-- Search is security invoker: RLS on kb_articles decides what each caller can find.
-- @exposes: kb_record_view

create type public.kb_status as enum ('draft', 'published', 'archived');
create type public.kb_audience as enum ('staff', 'everyone');

-- ───────────────────────────────────────────── search helpers
-- shortcut: accent folding with translate() instead of the unaccent extension (not available in the test harness);
-- switch to unaccent when articles are written in languages beyond Latin-1.
create or replace function public.kb_fold(p text)
returns text language sql immutable parallel safe set search_path = '' as $$
  select translate(lower(coalesce(p, '')), 'àáâäãåçèéêëìíîïñòóôöõùúûüýÿœæ', 'aaaaaaceeeeiiiinooooouuuuyyoa');
$$;

-- title weighs most, then summary and tags, then the body
create or replace function public.kb_document(p_title text, p_summary text, p_tags text[], p_body text)
returns tsvector language sql immutable parallel safe set search_path = '' as $$
  select setweight(to_tsvector('simple'::regconfig, public.kb_fold(p_title)), 'A')
      || setweight(to_tsvector('simple'::regconfig, public.kb_fold(coalesce(p_summary, '') || ' ' || coalesce(array_to_string(p_tags, ' '), ''))), 'B')
      || setweight(to_tsvector('simple'::regconfig, public.kb_fold(p_body)), 'C');
$$;

-- ───────────────────────────────────────────── tables
create table public.kb_categories (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 2 and 80),
  description text not null default '' check (char_length(description) <= 300),
  position integer not null default 0,
  created_at timestamptz not null default now(),
  unique (org_id, name)
);

create table public.kb_articles (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  category_id uuid references public.kb_categories (id) on delete set null,
  title text not null check (char_length(title) between 3 and 200),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 120),
  summary text not null default '' check (char_length(summary) <= 400),
  body text not null default '' check (char_length(body) <= 100000),
  tags text[] not null default '{}' check (cardinality(tags) <= 12),
  status public.kb_status not null default 'draft',
  audience public.kb_audience not null default 'everyone',
  author_id uuid not null references public.profiles (id),
  updated_by uuid references public.profiles (id),
  view_count integer not null default 0,
  helpful_yes integer not null default 0,
  helpful_no integer not null default 0,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  search tsvector generated always as (public.kb_document(title, summary, tags, body)) stored,
  lang text not null default 'en' check (lang in ('en', 'fr')),
  group_id uuid not null, -- translations of one article share it; it defaults to the first article's id
  unique (org_id, slug),
  unique (org_id, group_id, lang)
);
create index on public.kb_articles (org_id, status, updated_at desc);
create index on public.kb_articles (category_id);
create index on public.kb_articles (author_id);
create index on public.kb_articles (updated_by);
create index on public.kb_articles using gin (search);

-- one row per save of a published article: the content as it was before that save
create table public.kb_article_versions (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations (id) on delete cascade,
  article_id uuid not null references public.kb_articles (id) on delete cascade,
  version integer not null,
  title text not null,
  summary text not null,
  body text not null,
  tags text[] not null,
  category_id uuid,
  edited_by uuid references public.profiles (id),
  saved_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (article_id, version)
);
create index on public.kb_article_versions (org_id);
create index on public.kb_article_versions (edited_by);

create table public.kb_votes (
  article_id uuid not null references public.kb_articles (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  org_id uuid not null references public.organizations (id) on delete cascade,
  helpful boolean not null,
  comment text check (char_length(comment) <= 1000), -- "what was missing?" after a no
  created_at timestamptz not null default now(),
  primary key (article_id, user_id)
);
create index on public.kb_votes (user_id);
create index on public.kb_votes (org_id);

create table public.kb_deflections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  query text not null check (char_length(query) between 1 and 4000),
  article_ids uuid[] not null default '{}' check (cardinality(article_ids) <= 5),
  created_at timestamptz not null default now()
);
create index on public.kb_deflections (org_id, created_at desc);
create index on public.kb_deflections (user_id);

-- ───────────────────────────────────────────── rules
create or replace function public.kb_articles_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_content boolean;
begin
  if tg_op = 'INSERT' then
    if v_uid is not null then new.author_id := v_uid; end if;
    new.updated_by := coalesce(new.updated_by, new.author_id);
    -- the slug is derived once from the title and never changes, so links keep working
    new.slug := nullif(trim(both '-' from regexp_replace(public.kb_fold(new.title), '[^a-z0-9]+', '-', 'g')), '');
    new.slug := left(coalesce(new.slug, 'article'), 100);
    if new.slug in ('new', 'c') or exists (select 1 from public.kb_articles where org_id = new.org_id and slug = new.slug) then -- 'new' and 'c' are app routes
      new.slug := new.slug || '-' || substr(md5(gen_random_uuid()::text), 1, 5);
    end if;
    new.view_count := 0; new.helpful_yes := 0; new.helpful_no := 0;
    new.group_id := coalesce(new.group_id, new.id);
    if new.group_id <> new.id and not exists (select 1 from public.kb_articles where org_id = new.org_id and group_id = new.group_id) then
      raise exception 'translation source not found' using errcode = 'P0001';
    end if;
    if new.status = 'archived' and v_uid is not null and not public.is_lead(new.org_id) then
      raise exception 'only a manager can archive an article' using errcode = 'P0001';
    end if;
    if new.status = 'published' then new.published_at := coalesce(new.published_at, now()); else new.published_at := null; end if;
    return new;
  end if;

  new.group_id := old.group_id;
  if new.status is distinct from old.status and v_uid is not null
     and 'archived' in (new.status, old.status) and not public.is_lead(old.org_id) then
    raise exception 'only a manager can archive or restore an archived article' using errcode = 'P0001';
  end if;

  v_content := (new.title, new.summary, new.body, new.tags, new.category_id)
    is distinct from (old.title, old.summary, old.body, old.tags, old.category_id);
  if v_content or new.status is distinct from old.status or new.audience is distinct from old.audience then
    new.updated_at := now();
    new.updated_by := coalesce(v_uid, new.updated_by);
  end if;
  if new.status = 'published' and old.published_at is null then new.published_at := now(); end if;

  if v_content and old.status = 'published' then
    insert into public.kb_article_versions (org_id, article_id, version, title, summary, body, tags, category_id, edited_by, saved_at)
    select old.org_id, old.id, coalesce(max(version), 0) + 1, old.title, old.summary, old.body, old.tags, old.category_id,
           old.updated_by, old.updated_at
    from public.kb_article_versions where article_id = old.id;
  end if;
  return new;
end $$;
-- a clear message instead of a unique-constraint error when a translation already exists
create or replace function public.kb_articles_lang_check()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.kb_articles where org_id = new.org_id and group_id = new.group_id and lang = new.lang and id <> new.id) then
    raise exception 'this article already exists in that language' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger kb_articles_bi before insert on public.kb_articles for each row execute function public.kb_articles_guard();
create trigger kb_articles_bu before update on public.kb_articles for each row execute function public.kb_articles_guard();
-- trigger order is alphabetical: kb_articles_bi/bu (guard, fills group_id) run before kb_articles_lang
create trigger kb_articles_lang before insert or update of lang on public.kb_articles for each row execute function public.kb_articles_lang_check();

-- admin audit log contract (public.audit_row from the admin migration): publish, archive and restore appear as status
-- updates; the body and bookkeeping columns stay out, so view and vote counters never create entries
create trigger audit after insert or update or delete on public.kb_articles for each row
  execute function public.audit_row('id', 'body', 'search', 'view_count', 'helpful_yes', 'helpful_no');

-- vote counters are recounted, never trusted from the client
create or replace function public.kb_votes_count()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_article uuid := coalesce(new.article_id, old.article_id);
begin
  update public.kb_articles a set
    helpful_yes = (select count(*) from public.kb_votes v where v.article_id = a.id and v.helpful),
    helpful_no = (select count(*) from public.kb_votes v where v.article_id = a.id and not v.helpful)
  where a.id = v_article;
  return null;
end $$;
create trigger kb_votes_count after insert or update or delete on public.kb_votes for each row execute function public.kb_votes_count();

-- counts one view of an article the caller can read
create or replace function public.kb_record_view(p_article uuid)
returns void language sql volatile security definer set search_path = '' as $$
  update public.kb_articles a set view_count = view_count + 1
  where a.id = p_article and a.status = 'published'
    and (public.is_staff(a.org_id) or (public.is_member(a.org_id) and a.audience = 'everyone'));
$$;

-- Meaningful words of a query: accent-folded, longer than 2 letters, common English and French words left out.
create or replace function public.kb_terms(p text)
returns text[] language sql immutable parallel safe set search_path = '' as $$
  select coalesce(array_agg(distinct w), '{}') from regexp_split_to_table(public.kb_fold(p), '[^a-z0-9]+') w
  where char_length(w) > 2 and w <> all (array[
    'the','and','for','with','that','this','from','have','has','had','not','but','are','was','were','can','cannot','cant',
    'when','what','how','why','does','doesnt','dont','since','into','our','your','you','they','them','its','get','got',
    'all','any','some','just','still','also','too','very','again','been','being','will','would','could','should','there',
    'les','des','une','est','pas','que','qui','dans','pour','sur','avec','mon','mes','son','ses','par','plus','depuis','aux',
    'nous','vous','ils','elle','elles','cette','mais','tout','tous','fait','faire','peux','peut','sont','avoir','etre','quand',
    'comment','pourquoi','encore','toujours','votre','vos','notre','nos','leur','leurs','ces','cet','ceci','cela',
    'toute','toutes','chaque','autre','autres','avant','apres','alors','aussi','comme','donc','entre','sans','sous','tres',
    'bien','rien','jamais','every','each','other','after','before','then','only','like','about','here','where','which','while','than']);
$$;

-- Markdown to plain text for snippets: no table rules, heading marks, list markers or link targets.
create or replace function public.kb_plain(p text)
returns text language sql immutable parallel safe set search_path = '' as $$
  select regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(coalesce(p, ''),
    '^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-*:?\s*)*\|?\s*$', ' ', 'gn'),
    '^\s{0,3}(#{1,6}\s*|>\s*|-{3,}\s*$|\*{3,}\s*$|[-*+]\s+|\d+\.\s+)', '', 'gn'),
    '!?\[([^\]]*)\]\([^)]*\)', '\1', 'g'),
    '[*_`~]+', '', 'g'),
    '[|#]+', ' ', 'g'),
    '\s+', ' ', 'g');
$$;

-- Relevance search over what the caller may read. Every word must match first; if nothing does, any meaningful
-- word (prefix match) may, so a free-text problem description still finds articles. One result per translation
-- group, in the reader's language when that version matches, and ranked a little higher than other languages.
create or replace function public.kb_search(p_org uuid, p_query text, p_limit integer default 10, p_published_only boolean default false, p_lang text default null)
returns table (id uuid, slug text, title text, summary text, category_id uuid, status public.kb_status,
               audience public.kb_audience, lang text, updated_at timestamptz, rank real, snippet text)
language plpgsql stable set search_path = '' as $$
declare
  v_terms text[] := public.kb_terms(p_query);
  v_all tsquery := websearch_to_tsquery('simple'::regconfig, public.kb_fold(p_query));
  v_any tsquery;
  v_q tsquery;
begin
  if cardinality(v_terms) > 0 then
    v_any := to_tsquery('simple'::regconfig, array_to_string(array(select x || ':*' from unnest(v_terms) x), ' | '));
  end if;
  foreach v_q in array array[v_all, v_any] loop
    continue when v_q is null or numnode(v_q) = 0;
    return query
      with hits as (
        select a.id, a.slug, a.title, a.summary, a.category_id, a.status, a.audience, a.lang, a.updated_at, a.body, a.group_id,
               (ts_rank(a.search, v_q) * case when p_lang is null or a.lang = p_lang then 1 else 0.6 end)::real as score
        from public.kb_articles a
        where a.org_id = p_org and a.search @@ v_q and a.status <> 'archived'
          and (not p_published_only or a.status = 'published')
      ), best as (
        select distinct on (h.group_id) h.* from hits h order by h.group_id, (h.lang = p_lang) desc nulls last, h.score desc
      )
      select b.id, b.slug, b.title, b.summary, b.category_id, b.status, b.audience, b.lang, b.updated_at, b.score,
             -- highlight meaningful words only, never "the" or "de"
             ts_headline('simple'::regconfig, public.kb_plain(b.body), coalesce(v_any, v_q),
               'StartSel=[[, StopSel=]], MaxWords=26, MinWords=10, MaxFragments=2, FragmentDelimiter=" … "')
      from best b
      order by b.score desc, b.updated_at desc
      limit least(greatest(coalesce(p_limit, 10), 1), 25);
    if found then return; end if;
  end loop;
end $$;

-- ───────────────────────────────────────────── row level security
alter table public.kb_categories enable row level security;
alter table public.kb_articles enable row level security;
alter table public.kb_article_versions enable row level security;
alter table public.kb_votes enable row level security;
alter table public.kb_deflections enable row level security;

create policy kb_categories_read on public.kb_categories for select to authenticated using (public.is_member(org_id));
create policy kb_categories_insert on public.kb_categories for insert to authenticated with check (public.is_lead(org_id));
create policy kb_categories_update on public.kb_categories for update to authenticated
  using (public.is_lead(org_id)) with check (public.is_lead(org_id));
create policy kb_categories_delete on public.kb_categories for delete to authenticated using (public.is_lead(org_id));

-- requesters read published articles meant for everyone; staff read everything in their org
create policy kb_articles_read on public.kb_articles for select to authenticated using (
  public.is_staff(org_id) or (status = 'published' and audience = 'everyone' and public.is_member(org_id)));
create policy kb_articles_insert on public.kb_articles for insert to authenticated
  with check (public.is_staff(org_id) and author_id = (select auth.uid()));
create policy kb_articles_update on public.kb_articles for update to authenticated
  using (public.is_staff(org_id)) with check (public.is_staff(org_id));

create policy kb_versions_read on public.kb_article_versions for select to authenticated using (public.is_staff(org_id));

-- your own vote; leads and the article's author also read the feedback
create policy kb_votes_read on public.kb_votes for select to authenticated using (
  user_id = (select auth.uid()) or public.is_lead(org_id)
  or exists (select 1 from public.kb_articles a where a.id = article_id and a.author_id = (select auth.uid())));
create policy kb_votes_insert on public.kb_votes for insert to authenticated with check (
  user_id = (select auth.uid())
  and exists (select 1 from public.kb_articles a where a.id = article_id and a.org_id = kb_votes.org_id and a.status = 'published'));
create policy kb_votes_update on public.kb_votes for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy kb_votes_delete on public.kb_votes for delete to authenticated using (user_id = (select auth.uid()));

create policy kb_deflections_read on public.kb_deflections for select to authenticated
  using (user_id = (select auth.uid()) or public.is_lead(org_id));
create policy kb_deflections_insert on public.kb_deflections for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_member(org_id));

-- ───────────────────────────────────────────── privileges
revoke all on public.kb_categories, public.kb_articles, public.kb_article_versions, public.kb_votes, public.kb_deflections from anon;
revoke insert, update, delete on public.kb_articles, public.kb_article_versions, public.kb_votes, public.kb_deflections from authenticated;
grant select on public.kb_categories, public.kb_articles, public.kb_article_versions, public.kb_votes, public.kb_deflections to authenticated;
grant insert, update, delete on public.kb_categories to authenticated;
-- counters, slug, authorship and timestamps stay server-controlled
grant insert (org_id, category_id, title, summary, body, tags, status, audience, lang, group_id) on public.kb_articles to authenticated;
grant update (category_id, title, summary, body, tags, status, audience, lang) on public.kb_articles to authenticated;
grant insert (article_id, org_id, helpful, comment) on public.kb_votes to authenticated;
grant update (helpful, comment) on public.kb_votes to authenticated;
grant delete on public.kb_votes to authenticated;
grant insert (org_id, query, article_ids) on public.kb_deflections to authenticated;

revoke execute on function public.kb_articles_guard(), public.kb_articles_lang_check(), public.kb_votes_count() from public, anon, authenticated;
revoke execute on function public.kb_record_view(uuid), public.kb_search(uuid, text, integer, boolean, text) from public, anon;
grant execute on function public.kb_record_view(uuid), public.kb_search(uuid, text, integer, boolean, text) to authenticated, service_role;
