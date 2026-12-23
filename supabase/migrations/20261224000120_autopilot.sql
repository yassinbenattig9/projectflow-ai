-- AI Autopilot: a drafted resolution reply for a ticket, grounded in the knowledge base and the most similar resolved
-- tickets of the same org, with the sources it used. Staff send it as a public reply in one click; in "auto_reply"
-- mode the API posts it itself on new tickets when the model is confident enough. It only ever replies: it never
-- changes a ticket's status (the state machine gives the system actor no move to pending_user) and never closes one.
-- Runs are written only by the API's service role: the confidence and sources a run shows must come from the server,
-- so a client cannot forge an "AI-checked" draft. Staff read their org's runs; leads choose the mode.

-- ═════════════════════════════════════════════ tables
create table public.autopilot_settings (
  org_id uuid primary key references public.organizations (id) on delete cascade,
  mode text not null default 'suggest' check (mode in ('off', 'suggest', 'auto_reply')),
  -- below 0.5 a reply would be sent on a coin flip
  min_confidence real not null default 0.8 check (min_confidence between 0.5 and 1),
  updated_by uuid references public.profiles (id) on delete set null, -- signs auto replies on unassigned tickets
  updated_at timestamptz not null default now()
);
create index on public.autopilot_settings (updated_by);

create or replace function public.autopilot_settings_stamp()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  new.updated_at := now();
  return new;
end $$;
create trigger stamp before insert or update on public.autopilot_settings for each row execute function public.autopilot_settings_stamp();

create table public.autopilot_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  ticket_id uuid not null references public.tickets (id) on delete cascade,
  draft text not null check (char_length(draft) between 1 and 5000),
  -- [{kind: 'article'|'ticket', id, title, ref}]: only ids the API retrieved itself
  sources jsonb not null default '[]' check (jsonb_typeof(sources) = 'array'),
  confidence real not null check (confidence between 0 and 1),
  engine text not null check (engine in ('ai', 'fallback')),
  outcome text not null default 'drafted' check (outcome in ('drafted', 'sent', 'auto_sent', 'discarded')),
  created_by uuid references public.profiles (id) on delete set null, -- null: drafted by auto mode
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  comment_id uuid references public.ticket_comments (id) on delete set null,
  created_at timestamptz not null default now()
);
create index on public.autopilot_runs (ticket_id, created_at desc);
create index on public.autopilot_runs (org_id, created_at desc);
create index on public.autopilot_runs (created_by);
create index on public.autopilot_runs (decided_by);
create index on public.autopilot_runs (comment_id);

-- a run always belongs to its ticket's org, whatever the writer passed
create or replace function public.autopilot_runs_org()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.org_id := (select t.org_id from public.tickets t where t.id = new.ticket_id);
  return new;
end $$;
create trigger org before insert on public.autopilot_runs for each row execute function public.autopilot_runs_org();

-- ═════════════════════════════════════════════ RLS
alter table public.autopilot_settings enable row level security;
alter table public.autopilot_runs enable row level security;

create policy autopilot_settings_read on public.autopilot_settings for select to authenticated using (public.is_lead(org_id));
create policy autopilot_settings_insert on public.autopilot_settings for insert to authenticated with check (public.is_lead(org_id));
create policy autopilot_settings_update on public.autopilot_settings for update to authenticated
  using (public.is_lead(org_id)) with check (public.is_lead(org_id));
revoke insert, update, delete on public.autopilot_settings from anon, authenticated;
grant insert (org_id, mode, min_confidence) on public.autopilot_settings to authenticated;
grant update (mode, min_confidence) on public.autopilot_settings to authenticated;

create policy autopilot_runs_read on public.autopilot_runs for select to authenticated using (public.is_staff(org_id));
revoke insert, update, delete on public.autopilot_runs from anon, authenticated;

-- ═════════════════════════════════════════════ retrieval
-- Up to 5 resolved or closed tickets of the same org most similar to this one, each with its last public staff reply
-- (internal notes never). Security invoker: RLS decides what the caller may see, so a requester only finds their own.
-- shortcut: the tsvector is computed per row on every call; add a stored column + GIN index on tickets past ~50k tickets per org.
create or replace function public.autopilot_similar(p_ticket uuid, p_limit integer default 5)
returns table (id uuid, number integer, title text, description text, resolution text, rank real)
language sql stable set search_path = '' as $$
  with q as (
    select x.id, x.org_id,
           to_tsquery('simple'::regconfig, array_to_string(array(select w || ':*' from unnest(k.terms[1:24]) w), ' | ')) tsq
    from public.tickets x
    cross join lateral (select public.kb_terms(x.title || ' ' || x.description) terms) k
    where x.id = p_ticket and cardinality(k.terms) > 0
  )
  select s.id, s.number, s.title, left(s.description, 1500), r.body, ts_rank(v.doc, q.tsq)::real
  from q
  join public.tickets s on s.org_id = q.org_id and s.id <> q.id and s.status in ('resolved', 'closed')
  cross join lateral (select to_tsvector('simple'::regconfig, public.kb_fold(s.title || ' ' || s.description)) doc) v
  join lateral (
    select c.body from public.ticket_comments c
    where c.ticket_id = s.id and not c.is_internal and c.author_id <> s.requester_id
    order by c.created_at desc limit 1
  ) r on true
  where v.doc @@ q.tsq
  order by 6 desc, s.resolved_at desc nulls last
  limit least(greatest(coalesce(p_limit, 5), 1), 5);
$$;
revoke execute on function public.autopilot_similar(uuid, integer) from public, anon;
grant execute on function public.autopilot_similar(uuid, integer) to authenticated, service_role;

-- ═════════════════════════════════════════════ auto mode (service role only)
-- Posts a drafted run as a public reply signed by p_author and labelled "Autopilot" in the thread, once.
create or replace function public.autopilot_auto_send(p_run uuid, p_author uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r public.autopilot_runs; v_comment uuid; v_prev text := coalesce(current_setting('pf.automation', true), '');
begin
  select * into r from public.autopilot_runs where id = p_run and outcome = 'drafted' for update;
  if not found then return null; end if;
  if not exists (select 1 from public.memberships m where m.org_id = r.org_id and m.user_id = p_author and m.role <> 'requester') then
    raise exception 'autopilot author must be staff of the ticket''s organization';
  end if;
  perform set_config('pf.automation', 'Autopilot', true);
  insert into public.ticket_comments (ticket_id, author_id, body) values (r.ticket_id, p_author, r.draft) returning id into v_comment;
  perform set_config('pf.automation', v_prev, true);
  update public.autopilot_runs set outcome = 'auto_sent', decided_at = now(), comment_id = v_comment where id = p_run;
  return v_comment;
end $$;
revoke execute on function public.autopilot_auto_send(uuid, uuid) from public, anon, authenticated;
grant execute on function public.autopilot_auto_send(uuid, uuid) to service_role;
