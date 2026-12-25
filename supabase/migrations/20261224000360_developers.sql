-- Developer platform: API keys, the public REST API's database side, outgoing webhooks (also Slack and Microsoft Teams).
-- @exposes: create_api_key, revoke_api_key
--
-- REST: apps/api/src/routes/v1.ts → api_auth(sha256 of the key) → api_request(key, resource, action, args). api_request is
-- the ONE place that scopes: every row is read by pf_api.read(), whose single query says `where x.org_id = <the key's
-- workspace>`, and every id a caller sends is resolved through it first. It then acts as the key's creator with RLS,
-- column grants and triggers in force, so the state machine, history and audit log see a real person.
-- Webhooks: triggers named aa_webhooks queue webhook_deliveries in the writing transaction; apps/api/src/jobs/webhooks.ts sends them.

-- Helpers only. PostgREST serves `public`, so nothing in here is callable by a client. Never add it to the exposed schemas.
create schema pf_api;
grant usage on schema pf_api to authenticated, service_role;

-- ═════════════════════════════════════════════ API keys
create table public.api_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 60),
  prefix text not null,                    -- the first characters, so people can tell keys apart
  key_hash text not null unique,           -- sha-256 of 256 random bits: nothing to brute-force, so no salt or slow hash
  scopes text[] not null check (cardinality(scopes) between 1 and 10 and scopes <@ array['tickets:read', 'tickets:write', 'tasks:read', 'tasks:write',
    'projects:read', 'projects:write', 'contacts:read', 'contacts:write', 'people:read', 'time:read']),
  expires_at timestamptz,
  last_used_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null, -- who the key acts as; it stops working when they are no longer a lead
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references public.profiles (id) on delete set null
);
create index on public.api_keys (org_id, created_at desc);
create index on public.api_keys (created_by);
create index on public.api_keys (revoked_by);
alter table public.api_keys enable row level security;
revoke all on public.api_keys from anon, authenticated;
grant select (id, org_id, name, prefix, scopes, expires_at, last_used_at, created_by, created_at, revoked_at, revoked_by) on public.api_keys to authenticated;
create policy api_keys_read on public.api_keys for select to authenticated using (public.my_role(org_id) = 'admin');
create trigger audit after insert or update or delete on public.api_keys for each row execute function public.audit_row('id', 'key_hash', 'last_used_at');

-- Returns {id, key}. The key is in this answer and nowhere else.
create function public.create_api_key(p_org uuid, p_name text, p_scopes text[], p_expires timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_key text := 'pfk_' || translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=', '-_');
  v_id uuid;
begin
  if public.my_role(p_org) is distinct from 'admin' then raise exception 'Only admins can manage API keys'; end if;
  if not public.org_has(p_org, 'api') then raise exception 'Your plan does not include the API. Upgrade to create keys.'; end if;
  if p_expires <= now() then raise exception 'Choose an expiry date in the future'; end if;
  perform 1 from public.organizations where id = p_org for update; -- two tabs can't both pass the count
  if (select count(*) from public.api_keys where org_id = p_org and revoked_at is null and (expires_at is null or expires_at > now())) >= 20 then
    raise exception 'A workspace can have 20 active API keys. Revoke one you no longer use.';
  end if;
  insert into public.api_keys (org_id, name, prefix, key_hash, scopes, expires_at, created_by)
  values (p_org, btrim(p_name), left(v_key, 12), encode(sha256(convert_to(v_key, 'UTF8')), 'hex'),
          array(select distinct s from unnest(p_scopes) s order by s), p_expires, auth.uid())
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'key', v_key);
end $$;

create function public.revoke_api_key(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare k public.api_keys;
begin
  select * into k from public.api_keys where id = p_id;
  if k.id is null or public.my_role(k.org_id) is distinct from 'admin' then raise exception 'API key not found'; end if;
  update public.api_keys set revoked_at = now(), revoked_by = auth.uid() where id = p_id and revoked_at is null;
end $$;
revoke execute on function public.create_api_key(uuid, text, text[], timestamptz), public.revoke_api_key(uuid) from public, anon;
grant execute on function public.create_api_key(uuid, text, text[], timestamptz), public.revoke_api_key(uuid) to authenticated;

-- 120 requests a minute per key, counted like every other limit (consume_quota). Change the row to tune it.
insert into public.quota_limits (kind, per_window, window_s) values ('api', 120, 60);

-- Checks a key and counts the request. {error} or {key_id, scopes, allowed, limit, remaining, reset}.
create function public.api_auth(p_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare k public.api_keys; q jsonb; l public.quota_limits; v_win timestamptz;
begin
  select * into k from public.api_keys where key_hash = p_hash;
  if k.id is null then return '{"error": "unknown"}'; end if;
  if k.revoked_at is not null then return '{"error": "revoked"}'; end if;
  if k.expires_at <= now() then return '{"error": "expired"}'; end if;
  if not exists (select 1 from public.memberships where org_id = k.org_id and user_id = k.created_by and role in ('manager', 'admin')) then
    return '{"error": "owner"}';
  end if;
  if not public.org_has(k.org_id, 'api') then return '{"error": "plan"}'; end if;
  q := public.consume_quota(k.id, 'api');
  select * into l from public.quota_limits where kind = 'api';
  v_win := to_timestamp(floor(extract(epoch from now()) / l.window_s) * l.window_s); -- the same window as consume_quota
  if k.last_used_at is null or k.last_used_at < now() - interval '1 minute' then
    update public.api_keys set last_used_at = now() where id = k.id;
  end if;
  return jsonb_build_object('key_id', k.id, 'scopes', to_jsonb(k.scopes), 'allowed', q->'allowed', 'limit', l.per_window,
    'remaining', greatest(0, l.per_window - coalesce((select used from public.quota_usage
      where kind = 'api' and subject = k.id and scope = 'window' and bucket = v_win), 0)),
    'reset', greatest(1, ceil(extract(epoch from v_win + make_interval(secs => l.window_s) - now())))::integer);
end $$;
revoke execute on function public.api_auth(text) from public, anon, authenticated;
grant execute on function public.api_auth(text) to service_role;

-- A POST repeated with the same Idempotency-Key returns the first answer. The row is written in the transaction of the
-- write itself: a failed request leaves nothing behind, and a concurrent repeat waits for the first one.
create table public.api_idempotency (
  key_id uuid not null references public.api_keys (id) on delete cascade,
  idem_key text not null check (char_length(idem_key) between 1 and 200),
  org_id uuid not null references public.organizations (id) on delete cascade,
  request_hash text not null,
  response jsonb,
  created_at timestamptz not null default now(),
  primary key (key_id, idem_key)
);
create index on public.api_idempotency (org_id);
create index on public.api_idempotency (created_at);
alter table public.api_idempotency enable row level security; -- server only: no policy, no grants
revoke all on public.api_idempotency from anon, authenticated;

-- ═════════════════════════════════════════════ what the outside world sees of a row (REST answers and webhook payloads)
create function pf_api.iso(p timestamptz) returns text language sql stable set search_path = '' as $$
  select to_char(p at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
$$;

create function pf_api.ticket(t public.tickets) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', t.id, 'number', t.number,
    'reference', 'TCK-' || case when t.number < 10000 then lpad(t.number::text, 4, '0') else t.number::text end,
    'title', t.title, 'description', t.description, 'status', t.status, 'priority', t.priority,
    'application_id', t.application_id, 'intervention_type_id', t.intervention_type_id,
    'requester_id', t.requester_id, 'contact_id', t.contact_id, 'assignee_id', t.assignee_id, 'rating', t.rating,
    'first_response_due', pf_api.iso(t.first_response_due), 'resolution_due', pf_api.iso(t.resolution_due),
    'first_response_at', pf_api.iso(t.first_response_at), 'resolved_at', pf_api.iso(t.resolved_at), 'closed_at', pf_api.iso(t.closed_at),
    'created_at', pf_api.iso(t.created_at), 'updated_at', pf_api.iso(t.updated_at));
$$;

create function pf_api.comment(c public.ticket_comments) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'ticket_id', c.ticket_id, 'author_id', c.author_id, 'contact_id', c.contact_id, 'body', c.body, 'internal', c.is_internal,
    'imported', c.imported_by is not null, 'created_at', pf_api.iso(c.created_at));
$$;

create function pf_api.task(t public.tasks) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', t.id, 'title', t.title, 'description', t.description, 'status', t.status, 'priority', t.priority,
    'project_id', t.project_id, 'ticket_id', t.ticket_id,
    'assignee_ids', coalesce((select jsonb_agg(a.user_id order by a.user_id) from public.task_assignees a where a.task_id = t.id), '[]'),
    'estimate_hours', t.estimate_hours, 'start_date', t.start_date, 'due_date', t.due_date, 'created_by', t.created_by,
    'created_at', pf_api.iso(t.created_at), 'updated_at', pf_api.iso(t.updated_at));
$$;

create function pf_api.project(p public.projects) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'title', p.title, 'description', p.description, 'domain', p.domain, 'status', p.status,
    'owner_id', p.owner_id, 'start_date', p.start_date, 'target_date', p.target_date,
    'created_at', pf_api.iso(p.created_at), 'updated_at', pf_api.iso(p.updated_at));
$$;

create function pf_api.approval(a public.ticket_approvals) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', a.id, 'ticket_id', a.ticket_id, 'step', a.step, 'approver_id', a.approver_id, 'requested_by', a.requested_by,
    'decision', a.decision, 'comment', a.comment, 'requested_at', pf_api.iso(a.requested_at), 'decided_at', pf_api.iso(a.decided_at));
$$;

-- The old values of what changed, null when nothing the outside world sees did.
create function pf_api.changed(p_old jsonb, p_new jsonb) returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_object_agg(k, p_old->k) from jsonb_object_keys(p_new) k where k <> 'updated_at' and p_old->k is distinct from p_new->k;
$$;

-- ═════════════════════════════════════════════ reading: one query, one workspace filter
-- p_args: id, limit, after_at + after_id (the cursor) and the resource's filters. {data: [...], next: {at, id} | null}.
create function pf_api.read(p_org uuid, p_resource text, p_args jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_from text; v_json text; v_filter text := ''; v_out jsonb;
  v_limit integer := least(greatest(coalesce((p_args->>'limit')::integer, 25), 1), 100);
begin
  case p_resource
    when 'tickets' then
      v_from := 'public.tickets'; v_json := 'pf_api.ticket(x)';
      v_filter := $f$ and ($2->>'status' is null or x.status::text = any (string_to_array($2->>'status', ',')))
        and ($2->>'priority' is null or x.priority::text = $2->>'priority')
        and ($2->>'assignee_id' is null or x.assignee_id = ($2->>'assignee_id')::uuid)
        and ($2->>'requester_id' is null or x.requester_id = ($2->>'requester_id')::uuid)
        and ($2->>'contact_id' is null or x.contact_id = ($2->>'contact_id')::uuid)
        and ($2->>'updated_since' is null or x.updated_at >= ($2->>'updated_since')::timestamptz)$f$;
    when 'comments' then
      v_from := '(select c.*, t.org_id from public.ticket_comments c join public.tickets t on t.id = c.ticket_id)';
      v_json := '(select pf_api.comment(c) from public.ticket_comments c where c.id = x.id)';
      v_filter := $f$ and ($2->>'ticket_id' is null or x.ticket_id = ($2->>'ticket_id')::uuid)$f$;
    when 'tasks' then
      v_from := 'public.tasks'; v_json := 'pf_api.task(x)';
      v_filter := $f$ and ($2->>'status' is null or x.status::text = any (string_to_array($2->>'status', ',')))
        and ($2->>'project_id' is null or x.project_id = ($2->>'project_id')::uuid)
        and ($2->>'ticket_id' is null or x.ticket_id = ($2->>'ticket_id')::uuid)
        and ($2->>'assignee_id' is null or exists (select 1 from public.task_assignees a where a.task_id = x.id and a.user_id = ($2->>'assignee_id')::uuid))
        and ($2->>'updated_since' is null or x.updated_at >= ($2->>'updated_since')::timestamptz)$f$;
    when 'projects' then
      v_from := 'public.projects'; v_json := 'pf_api.project(x)';
      v_filter := $f$ and ($2->>'status' is null or x.status::text = any (string_to_array($2->>'status', ',')))
        and ($2->>'updated_since' is null or x.updated_at >= ($2->>'updated_since')::timestamptz)$f$;
    when 'contacts' then
      v_from := '(select * from public.contacts where merged_into is null)';
      v_json := $j$jsonb_build_object('id', x.id, 'email', x.email, 'full_name', x.full_name, 'company', x.company, 'blocked', x.is_blocked,
        'created_at', pf_api.iso(x.created_at))$j$;
      v_filter := $f$ and ($2->>'email' is null or x.email = lower($2->>'email'))$f$;
    when 'people' then
      v_from := '(select m.org_id, m.role, m.availability, p.id, p.full_name, p.title, p.created_at, pf_api.member_email(m.org_id, m.user_id) as email
        from public.memberships m join public.profiles p on p.id = m.user_id)';
      v_json := $j$jsonb_build_object('id', x.id, 'full_name', x.full_name, 'title', x.title, 'email', x.email, 'role', x.role, 'availability', x.availability)$j$;
      v_filter := $f$ and ($2->>'email' is null or lower(x.email) = lower($2->>'email'))$f$;
    when 'time_entries' then
      v_from := '(select e.*, c.name as category from public.time_entries e left join public.time_categories c on c.id = e.category_id)';
      v_json := $j$jsonb_build_object('id', x.id, 'user_id', x.user_id, 'task_id', x.task_id, 'ticket_id', x.ticket_id, 'category', x.category,
        'work_date', x.work_date, 'started_at', pf_api.iso(x.started_at), 'ended_at', pf_api.iso(x.ended_at), 'minutes', x.minutes, 'note', x.note,
        'billable', x.billable, 'created_at', pf_api.iso(x.created_at), 'updated_at', pf_api.iso(x.updated_at))$j$;
      v_filter := $f$ and ($2->>'user_id' is null or x.user_id = ($2->>'user_id')::uuid)
        and ($2->>'task_id' is null or x.task_id = ($2->>'task_id')::uuid)
        and ($2->>'ticket_id' is null or x.ticket_id = ($2->>'ticket_id')::uuid)
        and ($2->>'from' is null or x.work_date >= ($2->>'from')::date)
        and ($2->>'to' is null or x.work_date <= ($2->>'to')::date)$f$;
  end case;

  execute format($q$
    with page as (
      select %s as j, x.created_at as at, x.id, row_number() over (order by x.created_at desc, x.id desc) as n
      from %s x
      where x.org_id = $1 -- the workspace of the key, for every resource
        and ($2->>'id' is null or x.id = ($2->>'id')::uuid)
        and ($2->>'after_id' is null or (x.created_at, x.id) < (($2->>'after_at')::timestamptz, ($2->>'after_id')::uuid))
        %s
      order by x.created_at desc, x.id desc limit $3 + 1
    )
    select jsonb_build_object('data', coalesce(jsonb_agg(j order by n) filter (where n <= $3), '[]'),
      'next', case when count(*) > $3 then (select jsonb_build_object('at', at::text, 'id', id) from page where n = $3) end) from page$q$,
    v_json, v_from, v_filter) into v_out using p_org, p_args, v_limit;
  return v_out;
end $$;

-- Sign-in addresses live in auth.users. Same rule as the members page: only leads see them.
create function pf_api.member_email(p_org uuid, p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select u.email from auth.users u join public.memberships m on m.user_id = u.id
  where m.org_id = p_org and m.user_id = p_user and public.is_lead(p_org);
$$;

-- ═════════════════════════════════════════════ acting: the only entry point of the REST API after api_auth
-- Errors: PF404 not found, PF403 refused, PF409 idempotency clash, PF422 bad reference; business rules raise P0001 as in the app.
-- Security invoker on purpose: a definer function may not switch role, and the switch is what puts RLS in force.
create function public.api_request(p_key uuid, p_resource text, p_action text, p_args jsonb default '{}', p_idem text default null, p_hash text default null)
returns jsonb language plpgsql set search_path = '' as $$
declare
  a jsonb := coalesce(p_args, '{}');
  k public.api_keys;
  i public.api_idempotency;
  p public.projects;
  r record;
  v_id uuid := (a->>'id')::uuid;
  v_n integer := 1;
  v_claims text := coalesce(current_setting('request.jwt.claims', true), '');
  v_out jsonb;
begin
  select * into k from public.api_keys where id = p_key and revoked_at is null and created_by is not null;
  if k.id is null then raise exception using errcode = 'PF403', message = 'This API key no longer works'; end if;

  if p_idem is not null then
    insert into public.api_idempotency (key_id, idem_key, org_id, request_hash) values (k.id, p_idem, k.org_id, p_hash) on conflict do nothing;
    if not found then
      select * into i from public.api_idempotency where key_id = k.id and idem_key = p_idem;
      if i.request_hash <> p_hash then
        raise exception using errcode = 'PF409', message = 'This Idempotency-Key was already used for a different request';
      end if;
      return i.response || '{"replayed": true}';
    end if;
  end if;

  -- "contact": {email, full_name} finds or creates the contact; only the server may do that
  if p_resource = 'tickets' and p_action = 'create' and a ? 'contact' then
    v_id := public.contact_upsert(k.org_id, a#>>'{contact,email}', a#>>'{contact,full_name}');
    a := a || jsonb_build_object('contact_id', (select coalesce(merged_into, id) from public.contacts where id = v_id)); -- a merged address leads to its person
  end if;

  -- from here on we are the key's creator, with nothing but their rights
  perform set_config('request.jwt.claims', jsonb_build_object('sub', k.created_by, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  if auth.uid() is distinct from k.created_by or public.is_system() or not public.is_lead(k.org_id) then
    raise exception using errcode = 'PF403', message = 'This API key no longer works';
  end if;

  -- every id in the request must be a row of this workspace; another workspace's id looks exactly like one that does not exist
  for r in
    select v.arg, v.resource, x.id from (values ('id', p_resource), ('ticket_id', 'tickets'), ('project_id', 'projects'), ('contact_id', 'contacts'),
      ('requester_id', 'people'), ('assignee_id', 'people'), ('user_id', 'people'), ('task_id', 'tasks')) v(arg, resource)
    cross join lateral (select a->>v.arg as id) x where x.id is not null
    union all select 'assignee_ids', 'people', e.id from jsonb_array_elements_text(coalesce(nullif(a->'assignee_ids', 'null'), '[]')) e(id)
  loop
    if pf_api.read(k.org_id, r.resource, jsonb_build_object('id', r.id))->'data' = '[]' then
      if r.arg = 'id' or (p_resource = 'comments' and r.arg = 'ticket_id') then
        raise exception using errcode = 'PF404', message = 'No ' || case r.resource when 'people' then 'person' when 'time_entries' then 'time entry' else rtrim(r.resource, 's') end || ' with this id in the workspace';
      end if;
      raise exception using errcode = 'PF422', message = r.arg || ': not found in this workspace';
    end if;
  end loop;

  if p_action in ('list', 'get') then
    v_out := pf_api.read(k.org_id, p_resource, a);
  else
    case p_resource || '.' || p_action
      when 'tickets.create' then
        if exists (select 1 from public.contacts where id = (a->>'contact_id')::uuid and is_blocked) then
          raise exception using errcode = 'PF422', message = 'contact: this contact is blocked in the workspace';
        end if;
        insert into public.tickets (org_id, requester_id, contact_id, title, description, priority, application_id, intervention_type_id)
        values (k.org_id, (a->>'requester_id')::uuid, (a->>'contact_id')::uuid, a->>'title', coalesce(a->>'description', ''),
          coalesce(a->>'priority', 'normal')::public.priority, (a->>'application_id')::uuid, (a->>'intervention_type_id')::uuid) returning id into v_id;
      when 'tickets.update' then
        update public.tickets set
          status = coalesce((a->>'status')::public.ticket_status, status),
          priority = coalesce((a->>'priority')::public.priority, priority),
          assignee_id = case when a ? 'assignee_id' then (a->>'assignee_id')::uuid else assignee_id end
        where id = v_id;
        get diagnostics v_n = row_count;
      when 'comments.create' then
        insert into public.ticket_comments (ticket_id, author_id, body, is_internal)
        values ((a->>'ticket_id')::uuid, k.created_by, a->>'body', coalesce((a->>'internal')::boolean, false)) returning id into v_id;
      when 'tasks.create' then
        insert into public.tasks (org_id, created_by, project_id, ticket_id, title, description, status, priority, estimate_hours, start_date, due_date, rank)
        values (k.org_id, k.created_by, (a->>'project_id')::uuid, (a->>'ticket_id')::uuid, a->>'title', coalesce(a->>'description', ''),
          coalesce(a->>'status', 'todo')::public.task_status, coalesce(a->>'priority', 'normal')::public.priority, (a->>'estimate_hours')::real,
          (a->>'start_date')::date, (a->>'due_date')::date,
          (select coalesce(max(x.rank), 0) + 1000 from public.tasks x where x.org_id = k.org_id)) -- at the end of its column
        returning id into v_id;
      when 'tasks.update' then
        if a ? 'project_id' then perform public.set_task_project(array[v_id], (a->>'project_id')::uuid); end if;
        update public.tasks set
          title = coalesce(a->>'title', title), description = coalesce(a->>'description', description),
          status = coalesce((a->>'status')::public.task_status, status), priority = coalesce((a->>'priority')::public.priority, priority),
          ticket_id = case when a ? 'ticket_id' then (a->>'ticket_id')::uuid else ticket_id end,
          estimate_hours = case when a ? 'estimate_hours' then (a->>'estimate_hours')::real else estimate_hours end,
          start_date = case when a ? 'start_date' then (a->>'start_date')::date else start_date end,
          due_date = case when a ? 'due_date' then (a->>'due_date')::date else due_date end
        where id = v_id;
        get diagnostics v_n = row_count;
      when 'projects.create' then
        insert into public.projects (org_id, owner_id, title, description, domain)
        values (k.org_id, k.created_by, a->>'title', coalesce(a->>'description', ''), a->>'domain') returning id into v_id;
      when 'projects.update' then
        if a ? 'status' then perform public.set_project_status(v_id, a->>'status'); end if;
        if a ?| array['start_date', 'target_date'] then
          select * into p from public.projects where id = v_id;
          perform public.update_project_plan(v_id, case when a ? 'start_date' then (a->>'start_date')::date else p.start_date end,
            case when a ? 'target_date' then (a->>'target_date')::date else p.target_date end, p.health_override, p.health_note);
        end if;
      when 'contacts.create' then
        insert into public.contacts (org_id, email, full_name, company)
        values (k.org_id, lower(a->>'email'), coalesce(a->>'full_name', ''), coalesce(a->>'company', '')) returning id into v_id;
      when 'contacts.update' then
        update public.contacts set full_name = coalesce(a->>'full_name', full_name), company = coalesce(a->>'company', company),
          is_blocked = coalesce((a->>'blocked')::boolean, is_blocked) where id = v_id;
        get diagnostics v_n = row_count;
    end case;
    if v_n = 0 then raise exception using errcode = 'PF403', message = 'The key''s creator may not change this record'; end if;
    if p_resource = 'tasks' and jsonb_typeof(a->'assignee_ids') = 'array' then
      delete from public.task_assignees where task_id = v_id and not a->'assignee_ids' ? user_id::text;
      insert into public.task_assignees (task_id, user_id) select v_id, u::uuid from jsonb_array_elements_text(a->'assignee_ids') u on conflict do nothing;
    end if;
    v_out := pf_api.read(k.org_id, p_resource, jsonb_build_object('id', v_id));
  end if;

  perform set_config('role', 'service_role', true);
  perform set_config('request.jwt.claims', v_claims, true);
  if p_idem is not null then update public.api_idempotency set response = v_out where key_id = k.id and idem_key = p_idem; end if;
  return v_out;
end $$;
revoke execute on function public.api_request(uuid, text, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.api_request(uuid, text, text, jsonb, text, text) to service_role;

-- keyset pages: newest first
create index if not exists contacts_org_created_idx on public.contacts (org_id, created_at desc);
create index if not exists time_entries_org_created_idx on public.time_entries (org_id, created_at desc);

-- ═════════════════════════════════════════════ webhooks: endpoints
create table public.webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  kind text not null default 'webhook' check (kind in ('webhook', 'slack', 'teams')),
  name text not null check (char_length(btrim(name)) between 2 and 60),
  url_hint text not null check (char_length(url_hint) <= 200), -- what people see
  url_enc text not null,     -- the address, sealed by the API (AES-256-GCM): a Slack or Teams address is itself a secret
  secret_enc text,           -- the signing secret, sealed too (kind = webhook)
  events text[] not null check (cardinality(events) between 1 and 20 and events <@ array['ticket.created', 'ticket.updated', 'ticket.resolved',
    'ticket.commented', 'task.created', 'task.updated', 'task.completed', 'project.status_changed', 'approval.requested', 'approval.decided']),
  include_internal boolean not null default false, -- internal notes stay inside unless an admin says otherwise
  is_active boolean not null default true,
  disabled_reason text check (disabled_reason in ('paused', 'failing')),
  last_success_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index on public.webhook_endpoints (org_id);
create index on public.webhook_endpoints (created_by);
alter table public.webhook_endpoints enable row level security;
revoke all on public.webhook_endpoints from anon, authenticated;
grant select (id, org_id, kind, name, url_hint, events, include_internal, is_active, disabled_reason, last_success_at, created_by, created_at),
  delete on public.webhook_endpoints to authenticated; -- created and changed through the API, which checks and seals the address
create policy webhook_endpoints_read on public.webhook_endpoints for select to authenticated using (public.my_role(org_id) = 'admin');
create policy webhook_endpoints_delete on public.webhook_endpoints for delete to authenticated using (public.my_role(org_id) = 'admin');
create trigger audit after insert or update or delete on public.webhook_endpoints for each row
  execute function public.audit_row('id', 'url_enc', 'secret_enc', 'last_success_at');

create table public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  endpoint_id uuid not null references public.webhook_endpoints (id) on delete cascade,
  event_id uuid not null,    -- the same for every endpoint, retry and redelivery: receivers use it to ignore repeats
  event_type text not null,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'delivered', 'failed')),
  manual boolean not null default false, -- a test or a redelivery: tried once
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  response_status integer,
  response_body text check (char_length(response_body) <= 1000),
  error text check (char_length(error) <= 300),
  duration_ms integer,
  created_at timestamptz not null default clock_timestamp(),
  delivered_at timestamptz
);
create index on public.webhook_deliveries (endpoint_id, created_at desc);
create index on public.webhook_deliveries (endpoint_id, next_attempt_at) where status = 'pending';
create index on public.webhook_deliveries (org_id, created_at desc);
create index on public.webhook_deliveries (created_at);
alter table public.webhook_deliveries enable row level security;
revoke all on public.webhook_deliveries from anon, authenticated;
grant select on public.webhook_deliveries to authenticated;
create policy webhook_deliveries_read on public.webhook_deliveries for select to authenticated using (public.my_role(org_id) = 'admin');

-- Creates (p_id null) or changes an endpoint for an admin. p holds only the fields to set. Returns the id.
create function public.webhook_save(p_user uuid, p_org uuid, p_id uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_events text[] := case when p ? 'events' then array(select distinct jsonb_array_elements_text(p->'events') order by 1) end;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'service_role')::text, true); -- the audit log names the admin
  if not exists (select 1 from public.memberships where org_id = p_org and user_id = p_user and role = 'admin') then
    raise exception 'Only admins can manage webhooks';
  end if;
  if not public.org_has(p_org, 'webhooks') then raise exception 'Your plan does not include webhooks. Upgrade to add one.'; end if;
  if p_id is null then
    perform 1 from public.organizations where id = p_org for update;
    if (select count(*) from public.webhook_endpoints where org_id = p_org) >= 10 then
      raise exception 'A workspace can have 10 webhooks. Delete one you no longer use.';
    end if;
    insert into public.webhook_endpoints (org_id, kind, name, url_hint, url_enc, secret_enc, events, include_internal, created_by)
    values (p_org, p->>'kind', btrim(p->>'name'), p->>'url_hint', p->>'url_enc', p->>'secret_enc', v_events, coalesce((p->>'include_internal')::boolean, false), p_user)
    returning id into v_id;
    return v_id;
  end if;
  update public.webhook_endpoints set
    name = coalesce(btrim(p->>'name'), name), url_hint = coalesce(p->>'url_hint', url_hint), url_enc = coalesce(p->>'url_enc', url_enc),
    secret_enc = coalesce(p->>'secret_enc', secret_enc), events = coalesce(v_events, events),
    include_internal = coalesce((p->>'include_internal')::boolean, include_internal),
    is_active = coalesce((p->>'is_active')::boolean, is_active),
    disabled_reason = case (p->>'is_active')::boolean when true then null when false then 'paused' else disabled_reason end
  where id = p_id and org_id = p_org returning id into v_id;
  if v_id is null then raise exception 'Webhook not found'; end if;
  -- opting out also stops the internal notes that are still waiting to go
  if p->>'include_internal' = 'false' then
    delete from public.webhook_deliveries where endpoint_id = v_id and status = 'pending' and payload#>>'{data,comment,internal}' = 'true';
  end if;
  return v_id;
end $$;

-- "Send test" (p_delivery null) or "Redeliver" (a copy of that delivery). Returns the new delivery's id; the API sends it at once.
create function public.webhook_queue(p_user uuid, p_endpoint uuid, p_delivery uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare e public.webhook_endpoints; d public.webhook_deliveries; v_event uuid := gen_random_uuid(); v_id uuid;
begin
  select * into e from public.webhook_endpoints where id = p_endpoint;
  if e.id is null or not exists (select 1 from public.memberships where org_id = e.org_id and user_id = p_user and role = 'admin') then
    raise exception 'Webhook not found';
  end if;
  if (select count(*) from public.webhook_deliveries where org_id = e.org_id and manual and created_at > now() - interval '1 minute') >= 10 then
    raise exception 'Too many tests in a row. Wait a minute and try again.';
  end if;
  if p_delivery is null then
    d.event_id := v_event; d.event_type := 'test';
    d.payload := jsonb_build_object('id', v_event, 'type', 'test', 'created_at', pf_api.iso(clock_timestamp()), 'workspace_id', e.org_id,
      'data', jsonb_build_object('workspace', (select name from public.organizations where id = e.org_id)));
  else
    select * into d from public.webhook_deliveries where id = p_delivery and endpoint_id = e.id;
    if d.id is null then raise exception 'Delivery not found'; end if;
    if d.payload#>>'{data,comment,internal}' = 'true' and not e.include_internal then
      raise exception 'This event is an internal note, and this webhook no longer receives them';
    end if;
  end if;
  insert into public.webhook_deliveries (org_id, endpoint_id, event_id, event_type, payload, manual, next_attempt_at)
  values (e.org_id, e.id, d.event_id, d.event_type, d.payload, true, now() + interval '1 minute') returning id into v_id; -- the job takes it if the API dies first
  return v_id;
end $$;

-- ═════════════════════════════════════════════ webhooks: events
create function pf_api.emit(p_org uuid, p_type text, p_data jsonb)
returns void language sql security definer set search_path = '' as $$
  with ev as materialized (select gen_random_uuid() as id)
  insert into public.webhook_deliveries (org_id, endpoint_id, event_id, event_type, payload)
  select p_org, e.id, ev.id, p_type,
    jsonb_build_object('id', ev.id, 'type', p_type, 'created_at', pf_api.iso(clock_timestamp()), 'workspace_id', p_org, 'data', p_data)
  from ev, public.webhook_endpoints e
  where e.org_id = p_org and e.is_active and p_type = any (e.events) and public.org_has(p_org, 'webhooks')
    and (e.include_internal or coalesce(p_data#>>'{comment,internal}', 'false') = 'false')
    -- a chat channel hears about changes people act on, not about every edited description or moved deadline
    and (e.kind = 'webhook' or p_type not like '%.updated' or p_data->'previous' ?| array['status', 'priority', 'assignee_id', 'assignee_ids', 'due_date']);
$$;

create function public.webhooks_on_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_org uuid; t public.tickets; o jsonb; n jsonb; d jsonb;
begin
  if tg_table_name = 'ticket_comments' then
    select * into t from public.tickets where id = new.ticket_id;
    v_org := t.org_id;
  else
    v_org := new.org_id;
  end if;
  if not exists (select 1 from public.webhook_endpoints where org_id = v_org and is_active) or public.importing() then return null; end if;

  case tg_table_name
    when 'tickets' then
      n := pf_api.ticket(new);
      if tg_op = 'INSERT' then
        perform pf_api.emit(v_org, 'ticket.created', jsonb_build_object('ticket', n));
      else
        d := pf_api.changed(pf_api.ticket(old), n);
        if d is not null then perform pf_api.emit(v_org, 'ticket.updated', jsonb_build_object('ticket', n, 'previous', d)); end if;
        if new.status = 'resolved' and old.status <> 'resolved' then perform pf_api.emit(v_org, 'ticket.resolved', jsonb_build_object('ticket', n)); end if;
      end if;
    when 'ticket_comments' then
      perform pf_api.emit(v_org, 'ticket.commented', jsonb_build_object('ticket', pf_api.ticket(t), 'comment', pf_api.comment(new)));
    when 'tasks' then
      n := pf_api.task(new);
      if tg_op = 'INSERT' then
        perform pf_api.emit(v_org, 'task.created', jsonb_build_object('task', n));
      else
        d := pf_api.changed(pf_api.task(old), n);
        if d is not null then perform pf_api.emit(v_org, 'task.updated', jsonb_build_object('task', n, 'previous', d)); end if;
        if new.status = 'done' and old.status <> 'done' then perform pf_api.emit(v_org, 'task.completed', jsonb_build_object('task', n)); end if;
      end if;
    when 'projects' then
      perform pf_api.emit(v_org, 'project.status_changed', jsonb_build_object('project', pf_api.project(new), 'previous', jsonb_build_object('status', old.status)));
    when 'ticket_approvals' then
      select * into t from public.tickets where id = new.ticket_id;
      perform pf_api.emit(v_org, case when tg_op = 'INSERT' then 'approval.requested' else 'approval.decided' end,
        jsonb_build_object('approval', pf_api.approval(new), 'ticket', pf_api.ticket(t)));
  end case;
  return null;
end $$;
-- aa_: before tickets_ai and friends, whose own updates would otherwise be reported before the creation that caused them
create trigger aa_webhooks after insert or update on public.tickets for each row execute function public.webhooks_on_change();
create trigger aa_webhooks after insert on public.ticket_comments for each row execute function public.webhooks_on_change();
create trigger aa_webhooks after insert or update on public.tasks for each row execute function public.webhooks_on_change();
create trigger aa_webhooks after update on public.projects for each row when (old.status is distinct from new.status) execute function public.webhooks_on_change();
create trigger aa_webhooks_insert after insert on public.ticket_approvals for each row execute function public.webhooks_on_change();
create trigger aa_webhooks_decide after update on public.ticket_approvals for each row
  when (old.decision = 'pending' and new.decision <> 'pending') execute function public.webhooks_on_change();

-- Assignees live in their own table: one task.updated per task and statement.
create function public.webhooks_on_assignees()
returns trigger language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if public.importing() then return null; end if;
  for r in
    select t as task, array_agg(c.user_id) as who from changed_rows c join public.tasks t on t.id = c.task_id
    where exists (select 1 from public.webhook_endpoints e where e.org_id = t.org_id and e.is_active) group by t.id, t
  loop
    perform pf_api.emit((r.task).org_id, 'task.updated', jsonb_build_object('task', pf_api.task(r.task), 'previous', jsonb_build_object('assignee_ids',
      (select coalesce(jsonb_agg(u order by u), '[]') from (
        select a.user_id as u from public.task_assignees a where a.task_id = (r.task).id and a.user_id <> all (r.who)
        union select unnest(r.who) where tg_op = 'DELETE') x))));
  end loop;
  return null;
end $$;
create trigger aa_webhooks_insert after insert on public.task_assignees referencing new table as changed_rows for each statement execute function public.webhooks_on_assignees();
create trigger aa_webhooks_delete after delete on public.task_assignees referencing old table as changed_rows for each statement execute function public.webhooks_on_assignees();
revoke execute on function public.webhooks_on_change(), public.webhooks_on_assignees() from public, anon, authenticated;

-- ═════════════════════════════════════════════ webhooks: sending (service role; concurrent runs never take the same row)
-- A claim is a 2-minute lease: a sender that dies leaves the row to the next run. The first of every workspace, then the second of each…
-- and at most 5 per workspace and call: slow receivers, however many, only hold up their own workspace. p_delivery: that one now, even when its endpoint is paused.
create function public.webhook_claim(p_limit integer, p_delivery uuid default null)
returns table (id uuid, event_id uuid, event_type text, payload jsonb, attempts integer, kind text, url_enc text, secret_enc text, lang text, names jsonb)
language sql security definer set search_path = '' as $$
  with ranked as (
    select d.id, d.next_attempt_at, row_number() over (partition by e.org_id order by d.next_attempt_at, d.id) as rn
    from public.webhook_endpoints e cross join lateral (
      select x.id, x.next_attempt_at from public.webhook_deliveries x
      where x.endpoint_id = e.id and x.status = 'pending' and case when p_delivery is null then x.next_attempt_at <= now() else x.id = p_delivery end
      order by x.next_attempt_at limit 5) d
    where e.is_active or p_delivery is not null
  ), due as (
    select x.id from public.webhook_deliveries x join ranked r on r.id = x.id
    where r.rn <= 5 and x.status = 'pending' and case when p_delivery is null then x.next_attempt_at <= now() else x.id = p_delivery end
    order by r.rn, r.next_attempt_at limit least(greatest(p_limit, 1), 100) for update of x skip locked
  )
  update public.webhook_deliveries d set attempts = d.attempts + 1, next_attempt_at = now() + interval '2 minutes'
  from due, public.webhook_endpoints e, public.organizations o
  where d.id = due.id and e.id = d.endpoint_id and o.id = d.org_id
  returning d.id, d.event_id, d.event_type, d.payload, d.attempts, e.kind, e.url_enc, e.secret_enc, o.default_lang,
    -- chat messages show names, not ids
    case when e.kind <> 'webhook' then (
      select jsonb_object_agg(n.id, n.name) from (
        select p.id, p.full_name as name from public.profiles p union all
        select c.id, coalesce(nullif(c.full_name, ''), c.email) from public.contacts c where c.org_id = d.org_id) n
      where n.id = any (array[d.payload#>>'{data,ticket,requester_id}', d.payload#>>'{data,ticket,contact_id}', d.payload#>>'{data,ticket,assignee_id}',
        d.payload#>>'{data,previous,assignee_id}', d.payload#>>'{data,comment,author_id}', d.payload#>>'{data,approval,approver_id}']::uuid[])) end;
$$;

-- Records one attempt. Retries after 30 s, 2 min, 8 min, 32 min, 2 h, 8.5 h and 12 h: 8 attempts over about 23 hours.
-- When an event ran out of attempts and nothing got through since it was queued, the endpoint is switched off and admins are told.
create function public.webhook_finish(p_id uuid, p_ok boolean, p_status integer, p_body text, p_error text, p_ms integer)
returns text language plpgsql security definer set search_path = '' as $$
declare d public.webhook_deliveries; e public.webhook_endpoints; m record; v_state text;
begin
  select * into d from public.webhook_deliveries where id = p_id for update;
  if d.id is null or d.status <> 'pending' then return d.status; end if;
  v_state := case when p_ok then 'delivered' when d.manual or d.attempts >= 8 then 'failed' else 'pending' end;
  update public.webhook_deliveries set status = v_state, response_status = p_status, response_body = left(p_body, 1000), error = left(p_error, 300), duration_ms = p_ms,
    delivered_at = case when p_ok then now() end,
    next_attempt_at = now() + least(interval '30 seconds' * 4 ^ (d.attempts - 1), interval '12 hours')
  where id = p_id;
  if p_ok then
    update public.webhook_endpoints set last_success_at = now() where id = d.endpoint_id;
  elsif v_state = 'failed' and not d.manual then
    update public.webhook_endpoints set is_active = false, disabled_reason = 'failing'
    where id = d.endpoint_id and is_active and (last_success_at is null or last_success_at < d.created_at) returning * into e;
    if e.id is not null then
      for m in select user_id from public.memberships where org_id = e.org_id and role = 'admin' loop
        perform public.notify(e.org_id, m.user_id, 'webhook_disabled', 'Webhook switched off: ' || e.name,
          'Nothing got through for a day. Check the address, then switch it on again.', 'webhook', e.id);
      end loop;
    end if;
  end if;
  return v_state;
end $$;

revoke execute on function public.webhook_save(uuid, uuid, uuid, jsonb), public.webhook_queue(uuid, uuid, uuid), public.webhook_claim(integer, uuid),
  public.webhook_finish(uuid, boolean, integer, text, text, integer) from public, anon, authenticated;
grant execute on function public.webhook_save(uuid, uuid, uuid, jsonb), public.webhook_queue(uuid, uuid, uuid), public.webhook_claim(integer, uuid),
  public.webhook_finish(uuid, boolean, integer, text, text, integer) to service_role;

-- ═════════════════════════════════════════════ private schema: who may run what
revoke execute on all functions in schema pf_api from public, anon, authenticated;
grant execute on function pf_api.iso(timestamptz), pf_api.ticket(public.tickets), pf_api.comment(public.ticket_comments), pf_api.task(public.tasks),
  pf_api.project(public.projects), pf_api.read(uuid, text, jsonb), pf_api.member_email(uuid, uuid) to authenticated, service_role;

-- ═════════════════════════════════════════════ housekeeping: the log keeps 30 days, idempotency keys 24 hours or more
select cron.schedule('pf-webhook-log', '20 3 * * *', $$delete from public.webhook_deliveries where created_at < now() - interval '30 days';
  delete from public.api_idempotency where created_at < now() - interval '24 hours'$$);
