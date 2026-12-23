-- Custom request fields: leads define extra fields for requests (all requests, or one application's), so any
-- department can shape what it asks for. Values live per ticket and follow the ticket's own RLS.
--
-- Required fields are enforced by the two RPCs, which run as the caller (security invoker, so ticket RLS, column
-- grants and triggers apply as for a direct insert):
--   create_ticket_with_fields(...)  inserts the ticket and its values in one transaction (the web new-request form);
--   set_ticket_fields(ticket, jsonb) sets or clears values on an existing ticket (the ticket panel).
-- Both refuse to finish while an active required field of the ticket's org/application has no value.
-- A plain insert into tickets (copilot, mobile, email intake) is not blocked: those paths don't collect fields yet.

-- ═════════════════════════════════════════════ tables
create table public.field_defs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  application_id uuid references public.applications (id) on delete cascade, -- null: every request
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (char_length(btrim(label)) between 1 and 80),
  label_fr text check (label_fr is null or char_length(label_fr) <= 80),
  help text check (help is null or char_length(help) <= 300),
  type text not null check (type in ('text', 'long_text', 'number', 'date', 'select', 'multi_select', 'user', 'checkbox')),
  options jsonb not null default '[]' check (jsonb_typeof(options) = 'array'),
  required boolean not null default false,
  position integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique nulls not distinct (org_id, application_id, key)
);
create index on public.field_defs (org_id, position);
create index on public.field_defs (application_id);

create table public.ticket_field_values (
  ticket_id uuid not null references public.tickets (id) on delete cascade,
  field_id uuid not null references public.field_defs (id) on delete restrict, -- a used field is deactivated, not deleted
  value jsonb not null,
  primary key (ticket_id, field_id)
);
create index on public.ticket_field_values (field_id);

-- ═════════════════════════════════════════════ rules on definitions
create or replace function public.field_defs_guard()
returns trigger language plpgsql set search_path = '' as $$
declare o jsonb;
begin
  if tg_op = 'UPDATE' and new.org_id <> old.org_id then raise exception 'Fields cannot move to another organization'; end if;
  if new.application_id is not null
     and not exists (select 1 from public.applications where id = new.application_id and org_id = new.org_id) then
    raise exception 'unknown application';
  end if;
  if tg_op = 'UPDATE' and (new.type <> old.type or new.application_id is distinct from old.application_id)
     and exists (select 1 from public.ticket_field_values where field_id = old.id) then
    raise exception 'This field already has values, so its type and application are locked';
  end if;
  if new.type in ('select', 'multi_select') then
    if jsonb_array_length(new.options) not between 1 and 100 then raise exception 'Add between 1 and 100 options'; end if;
    for o in select * from jsonb_array_elements(new.options) loop
      if jsonb_typeof(o) <> 'object' or jsonb_typeof(o->'value') is distinct from 'string' or jsonb_typeof(o->'label') is distinct from 'string'
         or char_length(btrim(o->>'value')) not between 1 and 80 or char_length(btrim(o->>'label')) not between 1 and 80
         or (o ? 'label_fr' and o->'label_fr' <> 'null' and (jsonb_typeof(o->'label_fr') <> 'string' or char_length(o->>'label_fr') > 80)) then
        raise exception 'Each option needs a value and a label (80 characters at most)';
      end if;
    end loop;
    if (select count(distinct x->>'value') from jsonb_array_elements(new.options) x) <> jsonb_array_length(new.options) then
      raise exception 'Option values must be unique';
    end if;
  else
    new.options := '[]';
  end if;
  return new;
end $$;
revoke execute on function public.field_defs_guard() from public, anon, authenticated;
create trigger field_defs_guard before insert or update on public.field_defs for each row execute function public.field_defs_guard();
create trigger audit after insert or update or delete on public.field_defs for each row execute function public.audit_row('id');

-- ═════════════════════════════════════════════ rules on values (runs as the caller: it only sees what they may see)
create or replace function public.field_value_check()
returns trigger language plpgsql set search_path = '' as $$
declare
  d public.field_defs;
  v_org uuid; v_app uuid;
  v jsonb := new.value;
  s text;
begin
  select * into d from public.field_defs where id = new.field_id;
  select org_id, application_id into v_org, v_app from public.tickets where id = new.ticket_id;
  if d.id is null or v_org is null or d.org_id <> v_org or (d.application_id is not null and d.application_id is distinct from v_app) then
    raise exception 'This field does not apply to this ticket';
  end if;
  if not d.is_active then raise exception 'This field is no longer in use'; end if;
  s := case when jsonb_typeof(v) = 'string' then v #>> '{}' end;

  if d.type in ('text', 'long_text') then
    if s is null or btrim(s) = '' then raise exception 'Enter some text'; end if;
    if char_length(s) > 10000 or (d.type = 'text' and char_length(s) > 500) then raise exception 'This text is too long'; end if;
  elsif d.type = 'number' then
    if jsonb_typeof(v) <> 'number' then raise exception 'Enter a number'; end if;
  elsif d.type = 'date' then
    if s is null or s !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'Enter a valid date'; end if;
    begin perform s::date; exception when others then raise exception 'Enter a valid date'; end;
  elsif d.type = 'checkbox' then
    if jsonb_typeof(v) <> 'boolean' then raise exception 'Expected yes or no'; end if;
  elsif d.type = 'select' then
    if s is null or not exists (select 1 from jsonb_array_elements(d.options) o where o->>'value' = s) then
      raise exception 'Pick one of the listed options';
    end if;
  elsif d.type = 'multi_select' then
    if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) = 0
       or exists (select 1 from jsonb_array_elements(v) x where jsonb_typeof(x) <> 'string'
                  or not exists (select 1 from jsonb_array_elements(d.options) o where o->>'value' = x #>> '{}')) then
      raise exception 'Pick one of the listed options';
    end if;
    new.value := (select jsonb_agg(distinct x) from jsonb_array_elements(v) x);
  elsif d.type = 'user' then
    if s is null or s !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or not exists (select 1 from public.memberships where org_id = v_org and user_id = s::uuid) then
      raise exception 'Pick a member of this workspace';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.field_value_check() from public, anon, authenticated;
create trigger field_value_check before insert or update on public.ticket_field_values for each row execute function public.field_value_check();

-- A value as people read it, for the ticket history: option labels (French ones when p_fr), people's names.
create or replace function public.field_value_text(d public.field_defs, v jsonb, p_fr boolean)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when v is null then null
    when d.type in ('select', 'multi_select') then (
      select string_agg(coalesce(case when p_fr then nullif(o->>'label_fr', '') end, o->>'label', x #>> '{}'), ', ' order by n)
      from jsonb_array_elements(case when jsonb_typeof(v) = 'array' then v else jsonb_build_array(v) end) with ordinality as e(x, n)
      left join lateral (select o from jsonb_array_elements(d.options) o where o->>'value' = x #>> '{}' limit 1) l on true)
    when d.type = 'user' then (select full_name from public.profiles where id = (v #>> '{}')::uuid)
    else v #>> '{}'
  end;
$$;
revoke execute on function public.field_value_text(public.field_defs, jsonb, boolean) from public, anon, authenticated;

-- Every change is audited (admins) and, after the ticket's creation, shown in its history as a 'field' event whose
-- to_value is JSON {field, type, label, label_fr, from, to, from_fr, to_fr} (rendered by features/fields fieldEventText).
create or replace function public.field_values_log()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  r public.ticket_field_values := coalesce(new, old);
  d public.field_defs;
  v_org uuid; v_created timestamptz;
  v_old jsonb := case when tg_op <> 'INSERT' then old.value end;
  v_new jsonb := case when tg_op <> 'DELETE' then new.value end;
  v_actor uuid := (select id from public.profiles where id = auth.uid());
begin
  if tg_op = 'UPDATE' and v_old = v_new then return null; end if;
  select org_id, created_at into v_org, v_created from public.tickets where id = r.ticket_id;
  if v_org is null or not exists (select 1 from public.organizations where id = v_org) then return null; end if; -- ticket or org being deleted
  select * into d from public.field_defs where id = r.field_id;
  insert into public.audit_log (org_id, actor_id, action, entity, entity_id, before, after)
  values (v_org, v_actor, lower(tg_op), 'ticket_field_values', r.ticket_id || ':' || r.field_id,
    case when tg_op <> 'INSERT' then jsonb_build_object('ticket_id', r.ticket_id, 'field_id', r.field_id, 'label', d.label, 'value', v_old) end,
    case when tg_op <> 'DELETE' then jsonb_build_object('ticket_id', r.ticket_id, 'field_id', r.field_id, 'label', d.label, 'value', v_new) end);
  if v_created < now() then -- values given with the request itself are part of "opened the request"
    insert into public.ticket_events (ticket_id, actor_id, type, to_value)
    values (r.ticket_id, v_actor, 'field', jsonb_build_object('field', d.id, 'type', d.type, 'label', d.label, 'label_fr', d.label_fr,
      'from', public.field_value_text(d, v_old, false), 'to', public.field_value_text(d, v_new, false),
      'from_fr', public.field_value_text(d, v_old, true), 'to_fr', public.field_value_text(d, v_new, true))::text);
  end if;
  return null;
end $$;
revoke execute on function public.field_values_log() from public, anon, authenticated;
create trigger field_values_log after insert or update or delete on public.ticket_field_values for each row execute function public.field_values_log();

-- ═════════════════════════════════════════════ RLS
alter table public.field_defs enable row level security;
alter table public.ticket_field_values enable row level security;

create policy field_defs_read on public.field_defs for select to authenticated
  using (public.is_lead(org_id) or (is_active and public.is_member(org_id)));
create policy field_defs_insert on public.field_defs for insert to authenticated with check (public.is_lead(org_id));
create policy field_defs_update on public.field_defs for update to authenticated using (public.is_lead(org_id)) with check (public.is_lead(org_id));
create policy field_defs_delete on public.field_defs for delete to authenticated using (public.is_lead(org_id));

-- same predicates as tickets_read / tickets_update
create policy field_values_read on public.ticket_field_values for select to authenticated
  using (exists (select 1 from public.tickets t where t.id = ticket_id));
create policy field_values_insert on public.ticket_field_values for insert to authenticated
  with check (exists (select 1 from public.tickets t where t.id = ticket_id
    and (t.requester_id = (select auth.uid()) or t.org_id in (select public.staff_orgs()))));
create policy field_values_update on public.ticket_field_values for update to authenticated
  using (exists (select 1 from public.tickets t where t.id = ticket_id
    and (t.requester_id = (select auth.uid()) or t.org_id in (select public.staff_orgs()))));
create policy field_values_delete on public.ticket_field_values for delete to authenticated
  using (exists (select 1 from public.tickets t where t.id = ticket_id
    and (t.requester_id = (select auth.uid()) or t.org_id in (select public.staff_orgs()))));

revoke all on public.field_defs, public.ticket_field_values from anon, authenticated;
grant select, delete on public.field_defs to authenticated;
grant insert (org_id, application_id, key, label, label_fr, help, type, options, required, position, is_active) on public.field_defs to authenticated;
grant update (application_id, key, label, label_fr, help, type, options, required, position, is_active) on public.field_defs to authenticated;
grant select, delete on public.ticket_field_values to authenticated;
grant insert (ticket_id, field_id, value), update (value) on public.ticket_field_values to authenticated;

-- ═════════════════════════════════════════════ RPCs (security invoker: the caller's RLS decides)
-- p_values: {"<field id>": value, ...}; null, "", [] or false clears the field.
create or replace function public.set_ticket_fields(p_ticket uuid, p_values jsonb)
returns void language plpgsql set search_path = '' as $$
declare k text; v jsonb;
begin
  if not exists (select 1 from public.tickets where id = p_ticket) then raise exception 'ticket not found'; end if;
  if jsonb_typeof(coalesce(p_values, '{}')) <> 'object' then raise exception 'Invalid field values'; end if;
  for k, v in select * from jsonb_each(coalesce(p_values, '{}')) loop
    if k !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'This field does not apply to this ticket'; end if;
    if v is null or v in ('null', '""', '[]', 'false') or (jsonb_typeof(v) = 'string' and btrim(v #>> '{}') = '') then
      delete from public.ticket_field_values where ticket_id = p_ticket and field_id = k::uuid;
    else
      insert into public.ticket_field_values (ticket_id, field_id, value) values (p_ticket, k::uuid, v)
      on conflict (ticket_id, field_id) do update set value = excluded.value;
    end if;
  end loop;
  if exists (
    select 1 from public.tickets t
    join public.field_defs d on d.org_id = t.org_id and (d.application_id is null or d.application_id = t.application_id)
    where t.id = p_ticket and d.is_active and d.required
      and not exists (select 1 from public.ticket_field_values x where x.ticket_id = t.id and x.field_id = d.id)
  ) then
    raise exception 'Fill in every required field';
  end if;
end $$;

create or replace function public.create_ticket_with_fields(
  p_org uuid, p_title text, p_description text, p_priority public.priority,
  p_application uuid, p_type uuid, p_fields jsonb
) returns uuid language plpgsql set search_path = '' as $$
declare v_id uuid;
begin
  insert into public.tickets (org_id, requester_id, title, description, priority, application_id, intervention_type_id)
  values (p_org, auth.uid(), p_title, coalesce(p_description, ''), coalesce(p_priority, 'normal'), p_application, p_type)
  returning id into v_id;
  perform public.set_ticket_fields(v_id, p_fields);
  return v_id;
end $$;

revoke execute on function public.set_ticket_fields(uuid, jsonb) from public, anon;
revoke execute on function public.create_ticket_with_fields(uuid, text, text, public.priority, uuid, uuid, jsonb) from public, anon;
grant execute on function public.set_ticket_fields(uuid, jsonb) to authenticated;
grant execute on function public.create_ticket_with_fields(uuid, text, text, public.priority, uuid, uuid, jsonb) to authenticated;
