-- Business-hours SLAs: a policy can count only the org's working time (work_start..work_end on work_days, in its
-- time zone, skipping its holidays). Wall-clock policies (the default) are computed exactly as before.
-- Business-hours tickets also stop the clock while waiting on the requester (pending_user).
-- shortcut: one calendar per org (no per-team calendars); upgrade when teams need their own hours.

alter table public.sla_policies add column business_hours boolean not null default false;
-- sla_policies has table-level grants (no column grants), so leads can already update the new column under sla_lead_update.

/** p_from + p_minutes of working time. A start outside hours rolls to the next opening; DST via local-time conversion. */
create or replace function public.add_business_minutes(p_org uuid, p_from timestamptz, p_minutes integer)
returns timestamptz language plpgsql stable set search_path = '' as $$
declare
  o record;
  v_left interval := make_interval(mins => coalesce(p_minutes, 0));
  v_at timestamp; v_day date; v_close timestamp;
begin
  if p_from is null or p_minutes is null then return null; end if;
  select timezone tz, work_start, work_end, work_days into o from public.organizations where id = p_org;
  if not found or p_minutes <= 0 then return p_from + v_left; end if;
  v_at := p_from at time zone o.tz;
  v_day := v_at::date;
  loop -- terminates: work_days is never empty and holidays are finite
    if extract(isodow from v_day)::smallint = any (o.work_days)
       and not exists (select 1 from public.holidays h where h.org_id = p_org and h.day = v_day) then
      v_at := greatest(v_at, v_day + o.work_start);
      v_close := v_day + o.work_end;
      if v_at < v_close then
        if v_at + v_left <= v_close then return (v_at + v_left) at time zone o.tz; end if;
        v_left := v_left - (v_close - v_at);
      end if;
    end if;
    v_day := v_day + 1;
    v_at := v_day::timestamp;
  end loop;
end $$;
revoke execute on function public.add_business_minutes(uuid, timestamptz, integer) from public, anon;
grant execute on function public.add_business_minutes(uuid, timestamptz, integer) to authenticated, service_role;

/** Working time between two instants (0 when p_to <= p_from). */
create or replace function public.business_time_between(p_org uuid, p_from timestamptz, p_to timestamptz)
returns interval language plpgsql stable set search_path = '' as $$
declare o record; v_from timestamp; v_to timestamp; v_day date; v_sum interval := interval '0';
begin
  if p_from is null or p_to is null or p_to <= p_from then return interval '0'; end if;
  select timezone tz, work_start, work_end, work_days into o from public.organizations where id = p_org;
  if not found then return p_to - p_from; end if;
  v_from := p_from at time zone o.tz;
  v_to := p_to at time zone o.tz;
  for v_day in select d::date from generate_series(v_from::date, v_to::date, interval '1 day') d loop
    if extract(isodow from v_day)::smallint = any (o.work_days)
       and not exists (select 1 from public.holidays h where h.org_id = p_org and h.day = v_day) then
      v_sum := v_sum + greatest(interval '0', least(v_to, v_day + o.work_end) - greatest(v_from, v_day + o.work_start));
    end if;
  end loop;
  return v_sum;
end $$;
revoke execute on function public.business_time_between(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.business_time_between(uuid, timestamptz, timestamptz) to authenticated, service_role;

/** SLA deadline for a policy: business or wall-clock minutes after p_from. In a business-hours policy a target in
 *  whole days (1d = 1440) counts working days of the org's work_start..work_end length; other targets are working minutes. */
create or replace function public.sla_due(p_org uuid, p_business boolean, p_from timestamptz, p_minutes integer)
returns timestamptz language sql stable set search_path = '' as $$
  select case when not p_business then p_from + make_interval(mins => p_minutes)
              when p_minutes >= 1440 and p_minutes % 1440 = 0 then public.add_business_minutes(p_org, p_from,
                p_minutes / 1440 * coalesce((select ceil(extract(epoch from o.work_end - o.work_start) / 60)::integer
                                             from public.organizations o where o.id = p_org), 1440))
              else public.add_business_minutes(p_org, p_from, p_minutes) end;
$$;
revoke execute on function public.sla_due(uuid, boolean, timestamptz, integer) from public, anon;
grant execute on function public.sla_due(uuid, boolean, timestamptz, integer) to authenticated, service_role;

-- ───────────── insert: same as 20261220000002_hardening.sql, deadlines through sla_due
create or replace function public.tickets_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare sla public.sla_policies;
begin
  if not public.is_system() then
    if new.requester_id is distinct from auth.uid() then raise exception 'requester must be the current user'; end if;
    new.status := 'new'; new.assignee_id := null; new.rating := null; new.rating_comment := null;
    new.created_at := now(); new.resolved_at := null; new.closed_at := null; new.first_response_at := null;
    new.first_response_due := null; new.resolution_due := null; new.escalated_at := null; new.reopen_count := 0;
    new.estimated_minutes := null; new.ai_confidence := null; new.ai_reasoning := null; new.ai_summary := null;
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

-- ───────────── update: runs after tickets_bu (triggers fire in name order) and only touches business-hours policies,
-- so wall-clock tickets keep the deadlines tickets_bu computed.
create or replace function public.tickets_sla_hours()
returns trigger language plpgsql security definer set search_path = '' as $$
declare sla public.sla_policies; v_paused integer;
begin
  select * into sla from public.sla_policies where org_id = new.org_id and priority = new.priority;
  if not coalesce(sla.business_hours, false) then return new; end if;
  if new.priority is distinct from old.priority then
    -- tickets_bu recomputed wall-clock deadlines from creation; recount them in business time
    new.first_response_due := public.sla_due(new.org_id, true, new.created_at, sla.first_response_minutes);
    new.resolution_due := public.sla_due(new.org_id, true, new.created_at, sla.resolution_minutes);
    if new.resolution_due > now() then new.escalated_at := null; end if;
  end if;
  if old.status = 'pending_user' and new.status <> 'pending_user' then
    -- the clock stopped while waiting on the requester: push still-open deadlines by the working time paused
    v_paused := ceil(extract(epoch from public.business_time_between(new.org_id, old.status_changed_at, now())) / 60)::integer;
    if v_paused > 0 then
      if new.first_response_at is null and new.first_response_due > old.status_changed_at then
        new.first_response_due := public.add_business_minutes(new.org_id, new.first_response_due, v_paused);
      end if;
      if new.resolution_due > old.status_changed_at then
        new.resolution_due := public.add_business_minutes(new.org_id, new.resolution_due, v_paused);
      end if;
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.tickets_sla_hours() from public, anon, authenticated;
create trigger tickets_bu_sla before update on public.tickets for each row execute function public.tickets_sla_hours();
