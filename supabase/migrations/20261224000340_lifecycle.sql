-- Workspace and account lifecycle: hand-over when someone leaves, movable approvals, workspace deletion with a grace
-- period, full export, personal data (GDPR), auto-close delays per workspace.
-- @exposes: offboard_preview, offboard_member, request_approval, decide_approval, reassign_approval, withdraw_approval, workspace_delete, workspace_restore, export_start, export_page, my_personal_data, erase_contact
--
-- 'pf.lifecycle' = 'on' marks these functions' own writes: they pass the read-only guard of a workspace being deleted.

alter table public.organizations
  add column auto_close_resolved_hours integer not null default 72 check (auto_close_resolved_hours between 1 and 720),
  add column auto_close_pending_days integer not null default 7 check (auto_close_pending_days between 1 and 90),
  add column delete_after timestamptz, -- set = read-only, purged after this moment
  add column delete_requested_by uuid references public.profiles (id) on delete set null;
create index on public.organizations (delete_after) where delete_after is not null;
create index on public.organizations (delete_requested_by);
grant update (auto_close_resolved_hours, auto_close_pending_days) on public.organizations to authenticated;

-- ═════════════════════════════════════════════ SLA monitor: delays per workspace, nothing in one being deleted
create or replace function public.run_sla_monitor()
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; l record; n integer := 0; v_prev text := coalesce(current_setting('pf.system', true), '');
begin
  perform set_config('pf.system', 'on', true);
  for r in
    select t.* from public.tickets t join public.organizations o on o.id = t.org_id and o.delete_after is null
    where t.escalated_at is null and (
      (t.status in ('new', 'queued') and t.priority in ('high', 'critical') and t.created_at < now() - interval '15 minutes')
      or (t.status in ('assigned', 'in_progress') and t.resolution_due < now()))
  loop
    for l in select user_id from public.memberships where org_id = r.org_id and role in ('manager', 'admin') loop
      perform public.notify(r.org_id, l.user_id, 'ticket_escalated', 'Escalation: TCK-' || r.number,
        case when r.status in ('new', 'queued') then 'Urgent ticket still unassigned' else 'Resolution SLA breached' end, 'ticket', r.id);
    end loop;
    update public.tickets set escalated_at = now() where id = r.id;
    n := n + 1;
  end loop;
  update public.tickets t set status = 'closed' from public.organizations o
  where o.id = t.org_id and o.delete_after is null and t.status = 'resolved'
    and t.resolved_at < now() - make_interval(hours => o.auto_close_resolved_hours);
  update public.tickets t set status = 'closed' from public.organizations o
  where o.id = t.org_id and o.delete_after is null and t.status = 'pending_user'
    and t.status_changed_at < now() - make_interval(days => o.auto_close_pending_days);
  perform set_config('pf.system', v_prev, true);
  return n;
end $$;
revoke execute on function public.run_sla_monitor() from public, anon, authenticated;

-- ═════════════════════════════════════════════ approvals: whoever is held back can't lift it
-- True when the ticket was rejected and no manager has approved since, nor is asked to (p_except: as if that approval were gone).
create function public.approval_lead_due(p_ticket uuid, p_except uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select not exists (
      select 1 from public.ticket_approvals a join public.memberships m on m.org_id = a.org_id and m.user_id = a.approver_id and m.role in ('manager', 'admin')
      where a.ticket_id = p_ticket and a.id is distinct from p_except
        and (a.decision = 'pending' or (a.decision = 'approved' and (a.decided_at, a.step) > (r.decided_at, r.step))))
    from public.ticket_approvals r where r.ticket_id = p_ticket and r.decision = 'rejected' order by r.decided_at desc, r.step desc limit 1), false);
$$;
revoke execute on function public.approval_lead_due(uuid, uuid) from public, anon, authenticated;

-- As in 20261224000150_approvals.sql, except: nobody names themself, and after a rejection at least one manager is among the approvers.
create or replace function public.request_approval(p_ticket uuid, p_approvers uuid[], p_step integer default null)
returns setof public.ticket_approvals language plpgsql security definer set search_path = '' as $$
declare
  t public.tickets;
  v_first integer; v_next integer; v_step integer;
  a public.ticket_approvals;
begin
  select * into t from public.tickets where id = p_ticket;
  if t.id is null or not public.is_staff(t.org_id) then raise exception 'only support staff can request an approval'; end if;
  if t.status not in ('new', 'queued', 'assigned', 'in_progress', 'pending_user') then
    raise exception 'approvals can only be requested on open tickets';
  end if;
  if coalesce(cardinality(p_approvers), 0) not between 1 and 10 or array_position(p_approvers, null) is not null then
    raise exception 'choose between 1 and 10 approvers';
  end if;
  if exists (select 1 from unnest(p_approvers) u
             where not exists (select 1 from public.memberships m where m.org_id = t.org_id and m.user_id = u)) then
    raise exception 'approvers must be members of this organization';
  end if;
  if t.requester_id = any (p_approvers) then raise exception 'the requester cannot approve their own ticket'; end if;
  if auth.uid() = any (p_approvers) then raise exception 'you cannot name yourself as an approver'; end if;

  perform 1 from public.tickets where id = t.id for update; -- one chain edit at a time per ticket
  -- a workspace whose only manager is the one asking (or the ticket's requester) has nobody else to name
  if public.approval_lead_due(t.id, null)
     and not exists (select 1 from public.memberships where org_id = t.org_id and user_id = any (p_approvers) and role in ('manager', 'admin'))
     and exists (select 1 from public.memberships where org_id = t.org_id and role in ('manager', 'admin')
                 and user_id <> auth.uid() and user_id is distinct from t.requester_id) then
    raise exception 'this ticket was rejected: name at least one manager among the approvers';
  end if;
  select min(step) filter (where decision = 'pending'), coalesce(max(step), 0) + 1 into v_first, v_next
  from public.ticket_approvals where ticket_id = t.id;
  v_step := coalesce(p_step, v_next);
  -- join the current step or add a later one; decided steps are closed
  if v_step < coalesce(v_first, v_next) or v_step > 50 then raise exception 'this approval step is already decided'; end if;

  for a in
    insert into public.ticket_approvals (org_id, ticket_id, step, approver_id, requested_by)
    select t.org_id, t.id, v_step, u, auth.uid() from (select distinct u from unnest(p_approvers) u) x
    on conflict (ticket_id, step, approver_id) do nothing
    returning *
  loop
    insert into public.ticket_events (ticket_id, actor_id, type, from_value, to_value)
    values (t.id, auth.uid(), 'approval_requested', a.step::text, a.approver_id::text);
    if public.approval_actionable(a) then
      perform public.notify(t.org_id, a.approver_id, 'approval_requested', 'Approval needed: TCK-' || t.number, t.title, 'ticket', t.id);
    end if;
    return next a;
  end loop;
end $$;

-- Whatever path put someone's name on their own request (a hand-over, rows from before this rule), they can't decide it.
create function public.ticket_approvals_not_own()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.approver_id = new.requested_by then raise exception 'you cannot approve your own request'; end if;
  return new;
end $$;
revoke execute on function public.ticket_approvals_not_own() from public, anon, authenticated;
create trigger ticket_approvals_not_own before update of decision on public.ticket_approvals for each row
  when (new.decision <> 'pending') execute function public.ticket_approvals_not_own();

-- ═════════════════════════════════════════════ approvals: reassign, delegate, withdraw
-- Moves one pending approval, or withdraws it when p_to is null. Internal: callers check who may.
create function public.approval_move(p_id uuid, p_to uuid, p_type text)
returns void language plpgsql security definer set search_path = '' as $$
declare a public.ticket_approvals; t public.tickets; v_first integer; n record; u uuid;
begin
  select * into a from public.ticket_approvals where id = p_id;
  select * into t from public.tickets where id = a.ticket_id for update; -- one chain edit at a time per ticket
  select * into a from public.ticket_approvals where id = p_id;
  if a.id is null or a.decision <> 'pending' then raise exception 'this approval is already decided'; end if;
  if p_to is not null then
    if not exists (select 1 from public.memberships where org_id = a.org_id and user_id = p_to) then
      raise exception 'approvers must be members of this organization';
    end if;
    if p_to = t.requester_id then raise exception 'the requester cannot approve their own ticket'; end if;
    if exists (select 1 from public.ticket_approvals where ticket_id = t.id and step = a.step and approver_id = p_to) then
      raise exception 'this person is already an approver of this step';
    end if;
    update public.ticket_approvals set approver_id = p_to where id = a.id;
  else
    delete from public.ticket_approvals where id = a.id;
  end if;
  insert into public.ticket_events (ticket_id, actor_id, type, from_value, to_value)
  values (t.id, auth.uid(), p_type, a.approver_id::text, p_to::text);

  select min(step) into v_first from public.ticket_approvals where ticket_id = t.id and decision = 'pending';
  if p_to is not null then
    if v_first = a.step and p_to is distinct from auth.uid() then
      perform public.notify(t.org_id, p_to, 'approval_requested', 'Approval needed: TCK-' || t.number, t.title, 'ticket', t.id);
    end if;
  elsif v_first > a.step and not exists (select 1 from public.ticket_approvals where ticket_id = t.id and decision = 'pending' and step <= a.step) then
    for n in select approver_id from public.ticket_approvals where ticket_id = t.id and decision = 'pending' and step = v_first loop
      perform public.notify(t.org_id, n.approver_id, 'approval_requested', 'Approval needed: TCK-' || t.number, t.title, 'ticket', t.id);
    end loop;
  end if;
  for u in select distinct x from unnest(array[t.requester_id, t.assignee_id, a.requested_by, a.approver_id]) x
           where x is not null and x is distinct from auth.uid()
             and exists (select 1 from public.memberships where org_id = t.org_id and user_id = x) loop
    perform public.notify(t.org_id, u, 'approval_decided',
      case when p_to is null then 'Approval withdrawn on TCK-' else 'Approver changed on TCK-' end || t.number, t.title, 'ticket', t.id);
  end loop;
end $$;
revoke execute on function public.approval_move(uuid, uuid, text) from public, anon, authenticated;

-- A lead reassigns; the named approver delegates.
create function public.reassign_approval(p_id uuid, p_to uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare a public.ticket_approvals;
begin
  select * into a from public.ticket_approvals where id = p_id;
  if a.id is null or not public.is_member(a.org_id) or not (public.is_lead(a.org_id) or a.approver_id = auth.uid()) then
    raise exception 'only the approver or a manager can pass on an approval';
  end if;
  if p_to is null then raise exception 'choose who approves instead'; end if;
  if p_to = auth.uid() then raise exception 'you cannot name yourself as an approver'; end if;
  if p_to = a.requested_by then raise exception 'the person who asked for an approval cannot give it'; end if;
  perform public.approval_move(p_id, p_to, case when a.approver_id = auth.uid() then 'approval_delegated' else 'approval_reassigned' end);
end $$;

-- A manager withdraws any; the person who asked for it, unless they work on the ticket (or just put it back in the queue): it holds them back.
create function public.withdraw_approval(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare a public.ticket_approvals; t public.tickets;
begin
  select * into a from public.ticket_approvals where id = p_id;
  if a.id is null or not public.is_member(a.org_id) or not (public.is_lead(a.org_id) or a.requested_by is not distinct from auth.uid()) then
    raise exception 'only the person who asked for this approval or a manager can withdraw it';
  end if;
  if not public.is_lead(a.org_id) then
    select * into t from public.tickets where id = a.ticket_id for update; -- so it can't be assigned to them meanwhile
    if auth.uid() in (t.assignee_id, t.released_by) then raise exception 'you work on this ticket: ask a manager to withdraw the approval'; end if;
    if public.approval_lead_due(t.id, a.id) and exists (select 1 from public.memberships where org_id = a.org_id and user_id = a.approver_id and role in ('manager', 'admin')) then
      raise exception 'this ticket was rejected: only a manager can withdraw this approval';
    end if;
  end if;
  perform public.approval_move(p_id, null, 'approval_withdrawn');
end $$;
revoke execute on function public.reassign_approval(uuid, uuid), public.withdraw_approval(uuid) from public, anon;
grant execute on function public.reassign_approval(uuid, uuid), public.withdraw_approval(uuid) to authenticated;

-- ═════════════════════════════════════════════ leaving a workspace
-- Same table as before, plus one door: a hand-over puts a leaver's open work back in the queue. Stable, not immutable: it reads a setting.
create or replace function public.ticket_transition_allowed(p_from public.ticket_status, p_to public.ticket_status, p_actor text)
returns boolean language sql stable set search_path = '' as $$
  select case p_actor
    when 'system' then (p_from, p_to) in (
      ('new','assigned'), ('new','queued'), ('queued','assigned'), ('pending_user','closed'), ('resolved','closed'))
      or (p_to = 'queued' and p_from in ('assigned', 'in_progress', 'pending_user') and current_setting('pf.lifecycle', true) = 'on')
    when 'staff' then (p_from, p_to) in (
      ('new','assigned'), ('queued','assigned'), ('assigned','in_progress'), ('in_progress','pending_user'),
      ('pending_user','in_progress'), ('in_progress','resolved'), ('assigned','queued'), ('in_progress','queued'))
    when 'requester' then (p_from, p_to) in (
      ('pending_user','in_progress'), ('resolved','closed'), ('resolved','in_progress'), ('closed','in_progress'),
      ('new','cancelled'), ('queued','cancelled'), ('assigned','cancelled'))
    else false end;
$$;

-- What a person would leave behind. Leads for anyone, everyone for themselves.
create function public.offboard_preview(p_org uuid, p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (public.is_lead(p_org) or (p_user = auth.uid() and public.is_member(p_org))) then raise exception 'not allowed'; end if;
  return jsonb_build_object(
    'tickets', (select count(*) from public.tickets where org_id = p_org and assignee_id = p_user and status in ('assigned', 'in_progress', 'pending_user')),
    'tasks', (select count(*) from public.task_assignees a join public.tasks k on k.id = a.task_id
              where k.org_id = p_org and a.user_id = p_user and k.status <> 'done'),
    'projects', (select count(*) from public.projects where org_id = p_org and owner_id = p_user and status not in ('done', 'rejected', 'cancelled')),
    'approvals', (select count(*) from public.ticket_approvals where org_id = p_org and approver_id = p_user and decision = 'pending'),
    'teams', (select count(*) from public.teams where org_id = p_org and lead_id = p_user));
end $$;

-- Runs after the membership row is gone, whatever removed it, so nothing is ever left with someone who can't act on it.
create function public.hand_over(p_org uuid, p_user uuid, p_successor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_sys text := coalesce(current_setting('pf.system', true), '');
  v_life text := coalesce(current_setting('pf.lifecycle', true), '');
  v_heir uuid; -- projects and approvals always need somebody: the successor, else the lead doing this, else an admin
  v_staff boolean;
  r record;
begin
  perform set_config('pf.system', 'on', true);
  perform set_config('pf.lifecycle', 'on', true);
  select user_id into v_heir from public.memberships
  where org_id = p_org and user_id <> p_user and (user_id = p_successor or role in ('manager', 'admin'))
  order by user_id is not distinct from p_successor desc, user_id is not distinct from auth.uid() desc, role = 'admin' desc, user_id limit 1;
  v_staff := exists (select 1 from public.memberships where org_id = p_org and user_id = p_successor and role <> 'requester');

  for r in select id, requester_id from public.tickets
           where org_id = p_org and assignee_id = p_user and status in ('assigned', 'in_progress', 'pending_user') order by number loop
    if v_staff and r.requester_id is distinct from p_successor then
      update public.tickets set assignee_id = p_successor where id = r.id;
    else
      update public.tickets set status = 'queued' where id = r.id;
    end if;
  end loop;

  insert into public.task_assignees (task_id, user_id)
  select a.task_id, p_successor from public.task_assignees a join public.tasks k on k.id = a.task_id
  where k.org_id = p_org and a.user_id = p_user and k.status <> 'done' and p_successor is not null
  on conflict do nothing;
  delete from public.task_assignees a using public.tasks k
  where k.id = a.task_id and k.org_id = p_org and a.user_id = p_user and k.status <> 'done';

  for r in select a.id, a.step, a.ticket_id, a.requested_by, t.requester_id from public.ticket_approvals a join public.tickets t on t.id = a.ticket_id
           where a.org_id = p_org and a.approver_id = p_user and a.decision = 'pending' order by a.step loop
    -- the heir may be the requester or already on this step: another lead then, and with nobody left the approval is withdrawn
    perform public.approval_move(r.id, x.user_id, case when x.user_id is null then 'approval_withdrawn' else 'approval_reassigned' end)
    from (select 1) one left join lateral (
      select m.user_id from public.memberships m
      where m.org_id = p_org and (m.user_id = v_heir or m.role in ('manager', 'admin')) and m.user_id is distinct from r.requester_id
        and m.user_id is distinct from r.requested_by
        and not exists (select 1 from public.ticket_approvals b where b.ticket_id = r.ticket_id and b.step = r.step and b.approver_id = m.user_id)
      order by m.user_id = v_heir desc, m.role = 'admin' desc, m.user_id limit 1) x on true;
  end loop;

  if v_heir is not null then
    for r in update public.projects set owner_id = v_heir where org_id = p_org and owner_id = p_user returning id, title, status loop
      if v_heir is distinct from auth.uid() and r.status not in ('done', 'rejected', 'cancelled') then
        perform public.notify(p_org, v_heir, 'project_status', 'You now own the project: ' || r.title, null, 'project', r.id);
      end if;
    end loop;
    update public.projects set approver_id = v_heir
    where org_id = p_org and approver_id = p_user and status not in ('done', 'rejected', 'cancelled');
  end if;
  delete from public.project_members where org_id = p_org and user_id = p_user;
  update public.memberships set manager_id = case when user_id <> v_heir then v_heir end where org_id = p_org and manager_id = p_user;
  update public.leave_requests set status = 'cancelled' where org_id = p_org and user_id = p_user and status = 'pending';
  perform public.drain_queue(p_org);

  perform set_config('pf.lifecycle', v_life, true);
  perform set_config('pf.system', v_sys, true);
end $$;

create or replace function public.memberships_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := public.acting_user();
  v_old public.app_role := case when tg_op <> 'INSERT' then old.role end;
  v_new public.app_role := case when tg_op <> 'DELETE' then new.role end;
  v_org uuid := coalesce(new.org_id, old.org_id);
begin
  if tg_op = 'UPDATE' and (new.org_id, new.user_id) is distinct from (old.org_id, old.user_id) then
    raise exception 'a membership cannot move to another person or organization';
  end if;
  if v_uid is not null then
    if (v_old = 'admin' or v_new = 'admin') and v_old is distinct from v_new and public.my_role(v_org) is distinct from 'admin' then
      raise exception 'only an admin can grant or remove the admin role';
    end if;
    -- leaving goes through offboard_member(), which asks who takes over
    if tg_op = 'DELETE' and old.user_id = v_uid and coalesce(current_setting('pf.lifecycle', true), '') <> 'on' then
      raise exception 'you cannot remove yourself: ask another manager or admin';
    end if;
  end if;
  -- keep one admin; skip when the org or the person is being deleted altogether (cascades), or the org is on its way out
  if v_old = 'admin' and v_new is distinct from 'admin'
     and exists (select 1 from public.organizations where id = old.org_id and delete_after is null)
     and exists (select 1 from public.profiles where id = old.user_id) then
    perform 1 from public.organizations where id = old.org_id for update; -- serialize concurrent demotions
    if not exists (select 1 from public.memberships where org_id = old.org_id and role = 'admin' and user_id <> old.user_id) then
      raise exception 'an organization needs at least one admin';
    end if;
  end if;
  -- team lead first: the foreign key clears it as soon as the membership is gone
  if tg_op = 'DELETE' and nullif(current_setting('pf.successor', true), '') is not null then
    update public.teams set lead_id = current_setting('pf.successor', true)::uuid where org_id = old.org_id and lead_id = old.user_id;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke execute on function public.memberships_guard() from public, anon, authenticated;

create or replace function public.memberships_after()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    delete from public.user_skills where org_id = old.org_id and user_id = old.user_id;
    if exists (select 1 from public.organizations where id = old.org_id) and exists (select 1 from public.profiles where id = old.user_id) then
      perform public.hand_over(old.org_id, old.user_id, nullif(current_setting('pf.successor', true), '')::uuid);
    end if;
    return null;
  end if;
  if new.role = 'agent' and (tg_op = 'INSERT' or new.capacity_points > old.capacity_points or old.role <> 'agent') then
    perform public.drain_queue(new.org_id);
  end if;
  return null;
end $$;
revoke execute on function public.memberships_after() from public, anon, authenticated;

-- A lead removes someone, or a person leaves by themselves.
create function public.offboard_member(p_org uuid, p_user uuid, p_successor uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_role public.app_role;
begin
  if not (public.is_lead(p_org) or (p_user = auth.uid() and public.is_member(p_org))) then raise exception 'not allowed'; end if;
  select role into v_role from public.memberships where org_id = p_org and user_id = p_user;
  if v_role is null then raise exception 'this person is no longer a member'; end if;
  if p_successor is not null and (p_successor = p_user or not exists (
       select 1 from public.memberships where org_id = p_org and user_id = p_successor and (role <> 'requester' or v_role = 'requester'))) then
    raise exception 'choose another member of support staff to take over';
  end if;
  perform set_config('pf.successor', coalesce(p_successor::text, ''), true);
  perform set_config('pf.lifecycle', 'on', true);
  delete from public.memberships where org_id = p_org and user_id = p_user;
  perform set_config('pf.lifecycle', '', true);
  perform set_config('pf.successor', '', true);
end $$;
revoke execute on function public.hand_over(uuid, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.offboard_preview(uuid, uuid), public.offboard_member(uuid, uuid, uuid) from public, anon;
grant execute on function public.offboard_preview(uuid, uuid), public.offboard_member(uuid, uuid, uuid) to authenticated;

-- A hand-over changes the owner; nobody else can.
create or replace function public.projects_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_lead boolean := public.is_lead(old.org_id); v_owner boolean := old.owner_id = auth.uid();
begin
  if new.org_id <> old.org_id or (new.owner_id <> old.owner_id and coalesce(current_setting('pf.lifecycle', true), '') <> 'on') then
    raise exception 'immutable project fields';
  end if;
  if public.is_system() then return new; end if;
  if new.decision_comment is distinct from old.decision_comment and not v_lead then
    raise exception 'only a manager can write the review comment';
  end if;
  if new.status is distinct from old.status then
    if not (
      (v_owner and old.status in ('draft', 'changes_requested') and new.status = 'in_review')
      or (v_lead and (old.status, new.status) in (
        ('in_review', 'approved'), ('in_review', 'rejected'), ('in_review', 'changes_requested'),
        ('in_review', 'in_progress'), ('approved', 'in_progress'), ('in_progress', 'done')))
    ) then
      raise exception 'project cannot move from % to %', old.status, new.status;
    end if;
    if new.status = 'in_review' and old.ai_analysis is null then raise exception 'draft a plan before submitting'; end if;
    if new.status in ('approved', 'rejected', 'changes_requested', 'in_progress') then new.approver_id := auth.uid(); end if;
  elsif not (v_owner and old.status in ('draft', 'changes_requested')) then
    raise exception 'this project can no longer be edited';
  end if;
  return new;
end $$;

-- A solved ticket whose engineer has left goes to the queue when it is reopened, not back to them.
create function public.tickets_owner_gone()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_when = 'AFTER' then perform public.drain_queue(new.org_id); return null; end if;
  if not exists (select 1 from public.memberships where org_id = new.org_id and user_id = new.assignee_id and role <> 'requester') then
    new.assignee_id := null; new.status := 'queued';
  end if;
  return new;
end $$;
revoke execute on function public.tickets_owner_gone() from public, anon, authenticated;
create trigger tickets_zy_owner_gone before update of status on public.tickets for each row
  when (old.status in ('resolved', 'closed') and new.status = 'in_progress' and new.assignee_id is not null)
  execute function public.tickets_owner_gone();
create trigger tickets_zy_owner_gone_au after update on public.tickets for each row
  when (old.status in ('resolved', 'closed') and new.status = 'queued') execute function public.tickets_owner_gone();

-- ═════════════════════════════════════════════ deleting a workspace: 14 days read-only, then purged
-- People get an error; background jobs, which work on every workspace at once, just leave this one alone.
create function public.workspace_frozen()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end); v_org uuid;
begin
  if current_setting('pf.lifecycle', true) = 'on' then return case when tg_op = 'DELETE' then old else new end; end if;
  v_org := case when tg_table_name = 'organizations' then v->>'id' else v->>'org_id' end;
  if v_org is null and v ? 'ticket_id' then select org_id into v_org from public.tickets where id = (v->>'ticket_id')::uuid; end if;
  if v_org is null and v ? 'task_id' then select org_id into v_org from public.tasks where id = (v->>'task_id')::uuid; end if;
  if exists (select 1 from public.organizations where id = v_org and delete_after is not null) then
    if auth.uid() is not null or (auth.role() = 'service_role' and tg_op = 'INSERT' and tg_table_name in ('tickets', 'ticket_comments')) then
      raise exception 'this workspace is being deleted and is read-only: an admin can restore it in the settings';
    end if;
    return null;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke execute on function public.workspace_frozen() from public, anon, authenticated;

-- Puts the guard on every workspace table that lacks it. Run it again after a migration adds tables.
-- Left out: a person's own inbox and preferences, history written by other rows, outgoing mail, billing and job bookkeeping.
create function public.workspace_guard_tables()
returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in
    select distinct c.table_name from information_schema.columns c
    join information_schema.tables b on b.table_schema = c.table_schema and b.table_name = c.table_name and b.table_type = 'BASE TABLE'
    where c.table_schema = 'public'
      and (c.column_name = 'org_id' or c.table_name in ('organizations', 'ticket_comments', 'ticket_field_values'))
      and c.table_name not in ('notifications', 'notification_prefs', 'notification_settings', 'item_views', 'audit_log', 'ticket_events', 'task_events',
        'mail_outbox', 'mail_inbound', 'subscriptions', 'org_usage', 'usage_notices', 'billing_requests',
        'automation_marks', 'automation_runs', 'automation_project_health', 'import_tx', 'copilot_threads', 'copilot_messages')
      and not exists (select 1 from pg_catalog.pg_trigger g where g.tgname = 'aa_frozen' and g.tgrelid = format('public.%I', c.table_name)::regclass)
  loop
    execute format('create trigger aa_frozen before %s on public.%I for each row execute function public.workspace_frozen()',
      case when r.table_name = 'organizations' then 'update' else 'insert or update or delete' end, r.table_name);
  end loop;
end $$;
revoke execute on function public.workspace_guard_tables() from public, anon, authenticated;
select public.workspace_guard_tables();

create function public.workspace_delete(p_org uuid, p_name text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare o public.organizations; r record;
begin
  if public.my_role(p_org) is distinct from 'admin' then raise exception 'only an admin can delete the workspace'; end if;
  select * into o from public.organizations where id = p_org for update;
  if o.delete_after is not null then return o.delete_after; end if;
  if btrim(coalesce(p_name, '')) <> btrim(o.name) then raise exception 'type the exact name of the workspace to confirm'; end if;
  perform set_config('pf.lifecycle', 'on', true);
  update public.organizations set delete_after = now() + interval '14 days', delete_requested_by = auth.uid() where id = p_org returning * into o;
  perform set_config('pf.lifecycle', '', true);
  for r in select user_id from public.memberships where org_id = p_org and role = 'admin' loop
    perform public.notify(p_org, r.user_id, 'workspace_deletion', 'Workspace scheduled for deletion: ' || o.name, 'Any admin can restore it for 14 days', null, null);
  end loop;
  return o.delete_after;
end $$;

create function public.workspace_restore(p_org uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_name text; v_after timestamptz; r record;
begin
  if public.my_role(p_org) is distinct from 'admin' then raise exception 'only an admin can restore the workspace'; end if;
  select name, delete_after into v_name, v_after from public.organizations where id = p_org for update;
  if v_after is null then return; end if;
  if v_after <= now() then raise exception 'the 14 days are over: this workspace is being erased'; end if;
  perform set_config('pf.lifecycle', 'on', true);
  update public.organizations set delete_after = null, delete_requested_by = null where id = p_org;
  perform set_config('pf.lifecycle', '', true);
  for r in select user_id from public.memberships where org_id = p_org and role = 'admin' loop
    perform public.notify(p_org, r.user_id, 'workspace_deletion', 'Workspace restored: ' || v_name, null, null, null);
  end loop;
end $$;
revoke execute on function public.workspace_delete(uuid, text), public.workspace_restore(uuid) from public, anon;
grant execute on function public.workspace_delete(uuid, text), public.workspace_restore(uuid) to authenticated;

-- ─── purge, driven by apps/api/src/jobs/purge.ts: files first (Storage API), then rows in batches, then the workspace
create function public.workspaces_to_purge()
returns table (org_id uuid) language sql stable security definer set search_path = '' as $$
  select id from public.organizations where delete_after <= now() order by delete_after limit 20;
$$;
create function public.workspace_files(p_org uuid)
returns table (name text) language sql stable security definer set search_path = '' as $$
  select o.name from storage.objects o where o.bucket_id = 'attachments' and o.name like p_org::text || '/%' limit 500;
$$;
-- One batch; true once the workspace is gone. Weeks first (a locked one protects its entries), then tickets and entries before what they point to (no-action foreign keys).
create function public.purge_workspace(p_org uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v text; n integer;
begin
  if not exists (select 1 from public.organizations where id = p_org) then return true; end if;
  if not exists (select 1 from public.organizations where id = p_org and delete_after <= now()) then
    raise exception 'this workspace is not due for deletion';
  end if;
  if exists (select 1 from public.workspace_files(p_org)) then raise exception 'delete the files of this workspace first'; end if;
  perform set_config('pf.lifecycle', 'on', true);
  perform set_config('pf.system', 'on', true);
  foreach v in array array['timesheet_weeks', 'time_entries', 'tickets', 'tasks', 'notifications', 'email_messages', 'copilot_messages', 'automation_runs', 'attachments', 'audit_log'] loop
    execute format('delete from public.%I where ctid = any (array(select ctid from public.%1$I where org_id = $1 limit 1000))', v) using p_org;
    get diagnostics n = row_count;
    if n > 0 then return false; end if;
  end loop;
  delete from public.organizations where id = p_org;
  return true;
end $$;
revoke execute on function public.workspaces_to_purge(), public.workspace_files(uuid), public.purge_workspace(uuid) from public, anon, authenticated;
grant execute on function public.workspaces_to_purge(), public.workspace_files(uuid), public.purge_workspace(uuid) to service_role;

-- ═════════════════════════════════════════════ export: admins, every plan, page by page
-- Records the export in the audit log and returns its id; export_page() only answers for one started within a day.
create function public.export_start(p_org uuid)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  if public.my_role(p_org) is distinct from 'admin' then raise exception 'only an admin can export the workspace'; end if;
  insert into public.audit_log (org_id, actor_id, action, entity, entity_id) values (p_org, auth.uid(), 'insert', 'workspace_export', p_org::text)
  returning id into v_id;
  return v_id;
end $$;

-- {rows, next}: up to 500 rows after the key p_after; next is null on the last page. Keyset paging, so page 1,000 costs what page 1 does.
-- Not exported: secrets (invitation tokens, keys, webhook secrets), private copilot conversations, job bookkeeping.
create function public.export_page(p_export bigint, p_table text, p_after text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_org uuid;
  v_pk text[]; v_type text; v_key text; v_where text; v_order text; v_extra text := '';
  v_rows jsonb; v_next text; v_n integer;
begin
  select org_id into v_org from public.audit_log
  where id = p_export and entity = 'workspace_export' and actor_id = auth.uid() and created_at > now() - interval '1 day';
  if v_org is null or public.my_role(v_org) is distinct from 'admin' then raise exception 'only an admin can export the workspace'; end if;
  if p_table is null or p_table <> all (array['organizations', 'memberships', 'contacts', 'tickets', 'ticket_comments', 'ticket_events', 'ticket_approvals',
    'ticket_field_values', 'field_defs', 'applications', 'intervention_types', 'sla_policies', 'user_skills', 'projects', 'project_members', 'milestones',
    'project_docs', 'project_doc_versions', 'tasks', 'task_assignees', 'task_comments', 'task_events', 'task_checklist_items', 'task_dependencies',
    'labels', 'task_labels', 'time_entries', 'time_categories', 'timesheet_weeks', 'leave_requests', 'holidays', 'kb_categories', 'kb_articles',
    'kb_article_versions', 'teams', 'team_members', 'invitations', 'automation_rules', 'report_views', 'email_messages', 'attachments', 'audit_log',
    -- created by 410 and 430
    'sprints', 'sprint_events', 'task_repeats', 'task_baselines', 'task_views', 'task_view_defaults', 'project_templates', 'ticket_statuses', 'ticket_watchers', 'ticket_labels', 'ticket_links', 'canned_replies', 'ticket_views']) then
    raise exception 'this table cannot be exported';
  end if;
  select array_agg(a.attname::text order by k.n), max(format_type(a.atttypid, null)) into v_pk, v_type
  from pg_catalog.pg_index i cross join lateral unnest(i.indkey::smallint[]) with ordinality k(att, n)
  join pg_catalog.pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.att
  where i.indrelid = format('public.%I', p_table)::regclass and i.indisprimary;
  if cardinality(v_pk) = 1 then
    v_key := format('x.%I::text', v_pk[1]); v_order := format('x.%I', v_pk[1]); v_where := format('x.%I > $2::%s', v_pk[1], v_type);
  else -- shortcut: link tables are sorted on each page, fine to a few 100,000 rows; row comparison on the primary key beyond that
    select '(' || string_agg(format('x.%I::text', c), '||'':''||') || ') collate "C"' into v_key from unnest(v_pk) c;
    v_order := v_key; v_where := v_key || ' > $2';
  end if;
  if p_table = 'memberships' then
    v_extra := ' || (select jsonb_build_object(''full_name'', p.full_name, ''title'', p.title, ''email'', u.email)
                     from public.profiles p left join auth.users u on u.id = p.id where p.id = x.user_id)';
  end if;
  execute format($q$
    select coalesce(jsonb_agg(q.j order by q.n), '[]'), max(q.k) filter (where q.n = 500), count(*)
    from (select (to_jsonb(x) - '{token,search}'::text[])%s as j, %s as k, row_number() over (order by %s) as n
          from public.%I x where %s and ($2 is null or %s) order by %s limit 500) q$q$,
    v_extra, v_key, v_order, p_table,
    case when p_table = 'organizations' then 'x.id = $1'
         when p_table in ('ticket_comments', 'ticket_field_values') then 'x.ticket_id in (select id from public.tickets where org_id = $1)'
         else 'x.org_id = $1' end, v_where, v_order)
  into v_rows, v_next, v_n using v_org, p_after;
  return jsonb_build_object('rows', v_rows, 'next', v_next);
end $$;
revoke execute on function public.export_start(uuid), public.export_page(bigint, text, text) from public, anon;
grant execute on function public.export_start(uuid), public.export_page(bigint, text, text) to authenticated;

-- ═════════════════════════════════════════════ personal data (GDPR)
-- Everything held about the caller, across their workspaces, as one document. A workspace this session may not open (two-step
-- verification) is left out and named; from one they have left, internal notes and article texts stay with the workspace.
-- (one value: PostgREST's row cap doesn't apply).
create function public.my_personal_data()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare u uuid := auth.uid(); v jsonb; r record; x jsonb; v_in uuid[]; v_shut uuid[]; v_org text;
begin
  if u is null or public.session_state() in ('code', 'ended') then raise exception 'not allowed'; end if; -- session_state: 20261224000400
  select jsonb_build_object('exported_at', now(), 'email', a.email, 'profile', to_jsonb(p),
    'left_out', (select coalesce(jsonb_agg(o.name), '[]') from public.organizations o where o.id in (select public.session_blocked_orgs()))) into v
  from public.profiles p join auth.users a on a.id = p.id where p.id = u;
  select coalesce(array_agg(o), '{}') into v_in from public.member_orgs() o;
  select coalesce(array_agg(o), '{}') into v_shut from public.session_blocked_orgs() o;
  for r in select * from (values
    ('memberships', 'user_id'), ('user_skills', 'user_id'), ('notification_prefs', 'user_id'), ('notifications', 'user_id'),
    ('tickets', 'requester_id'), ('ticket_comments', 'author_id'), ('ticket_approvals', 'approver_id'), ('projects', 'owner_id'),
    ('tasks', 'created_by'), ('task_assignees', 'user_id'), ('task_comments', 'author_id'), ('time_entries', 'user_id'),
    ('timesheet_weeks', 'user_id'), ('leave_requests', 'user_id'), ('kb_articles', 'author_id'), ('attachments', 'uploaded_by'),
    ('copilot_threads', 'user_id'), ('copilot_messages', 'user_id')) t(tab, col) loop
    v_org := case r.tab when 'ticket_comments' then '(select k.org_id from public.tickets k where k.id = x.ticket_id)' else 'x.org_id' end;
    execute format('select coalesce(jsonb_agg(to_jsonb(x) - case when %3$s = any ($3) or %3$s is null then ''{search,ai_reasoning}'' else %4$L end::text[]), ''[]'')
      from public.%1$I x where %2$I = $1 and (%3$s is null or %3$s <> all ($2))', r.tab, r.col, v_org,
      case r.tab when 'kb_articles' then '{search,ai_reasoning,body,summary}' else '{search,ai_reasoning}' end)
      || case r.tab when 'ticket_comments' then format(' and (not x.is_internal or %s = any ($3))', v_org) else '' end
      into x using u, v_shut, v_in;
    v := v || jsonb_build_object(r.tab, x);
  end loop;
  return v;
end $$;
revoke execute on function public.my_personal_data() from public, anon;
grant execute on function public.my_personal_data() to authenticated;

-- Removes one address, and a name, from the mail and audit copies of one workspace (or of all of them when p_org is null).
create function public.scrub_person(p_org uuid, p_email text, p_entity text, p_id text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.email_messages set from_email = 'erased@deleted.invalid', from_name = null
  where (p_org is null or org_id = p_org) and lower(from_email) = lower(p_email);
  delete from public.email_outbox where (p_org is null or org_id = p_org) and lower(to_email) = lower(p_email);
  delete from public.mail_outbox where (p_org is null or org_id = p_org) and to_email = lower(p_email);
  delete from public.invitations where (p_org is null or org_id = p_org) and lower(email) = lower(p_email);
  update public.audit_log set before = before - '{email,full_name,company,search}'::text[], after = after - '{email,full_name,company,search}'::text[]
  where (p_org is null or org_id = p_org)
    and ((entity = p_entity and entity_id = p_id) or (entity in ('invitations', 'contacts') and lower(p_email) in (lower(before->>'email'), lower(after->>'email'))));
end $$;
revoke execute on function public.scrub_person(uuid, text, text, text) from public, anon, authenticated;

-- Server only (routes/account.ts, after checking who is asking): the row stays so company records keep an author, the person goes.
-- Safe to run twice. The API then renames and bans the sign-in account.
create function public.erase_account(p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_names text; v_email text;
begin
  -- lock the workspaces, so two last admins can't leave at once
  perform 1 from public.organizations where id in (select org_id from public.memberships where user_id = p_user and role = 'admin') order by id for update;
  select string_agg(o.name, ', ' order by o.name) into v_names
  from public.memberships m join public.organizations o on o.id = m.org_id
  where m.user_id = p_user and m.role = 'admin' and o.delete_after is null
    and not exists (select 1 from public.memberships x where x.org_id = m.org_id and x.role = 'admin' and x.user_id <> p_user);
  if v_names is not null then
    raise exception 'you are the last admin of %: name another admin or delete the workspace first', v_names;
  end if;
  -- an address nobody proved is theirs may be somebody else's: other workspaces' records about it are not this account's to erase
  v_email := public.proven_email_of(p_user); -- 20261224000400
  perform set_config('pf.system', 'on', true);
  perform set_config('pf.lifecycle', 'on', true);
  delete from public.memberships where user_id = p_user; -- hands the open work over, workspace by workspace
  update public.profiles set full_name = 'Deleted user', title = null, avatar_color = default where id = p_user;
  delete from public.copilot_threads where user_id = p_user;
  delete from public.notifications where user_id = p_user;
  delete from public.notification_prefs where user_id = p_user;
  delete from public.report_views where owner_id = p_user and not shared;
  update public.leave_requests set note = '' where user_id = p_user and note <> '';
  delete from public.mail_outbox where user_id = p_user;
  if v_email not like '%@deleted.invalid' then perform public.scrub_person(null, v_email, 'profiles', p_user::text); end if;
  delete from auth.identities where user_id = p_user;
  if to_regclass('auth.sessions') is not null then execute 'delete from auth.sessions where user_id = $1' using p_user; end if;
  perform set_config('pf.lifecycle', '', true);
  perform set_config('pf.system', '', true);
end $$;
revoke execute on function public.erase_account(uuid) from public, anon, authenticated;
grant execute on function public.erase_account(uuid) to service_role;

-- A contact asks to be forgotten: their requests stay, without them.
create function public.erase_contact(p_contact uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  if not exists (select 1 from public.contacts where id = p_contact and public.is_lead(org_id)) then
    raise exception 'only a manager can erase a contact';
  end if;
  perform set_config('pf.lifecycle', 'on', true);
  for c in select * from public.contacts where p_contact in (id, merged_into) loop -- merged duplicates are the same person
    delete from public.contact_links where contact_id = c.id;
    update public.contacts set email = 'erased-' || c.id || '@deleted.invalid', full_name = 'Deleted contact', company = '', is_blocked = true where id = c.id;
    perform public.scrub_person(c.org_id, c.email, 'contacts', c.id::text);
  end loop;
  perform set_config('pf.lifecycle', '', true);
end $$;
revoke execute on function public.erase_contact(uuid) from public, anon;
grant execute on function public.erase_contact(uuid) to authenticated;
