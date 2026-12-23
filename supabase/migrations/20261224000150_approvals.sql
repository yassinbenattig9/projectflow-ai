-- Approvals on tickets (HR, finance, access requests). Support staff name members who must approve, step by step:
-- step N+1 becomes actionable only once every approver of the earlier steps approved; approvers of one step decide in
-- parallel. While any approval is pending, or the latest decision is a rejection, the ticket cannot move to
-- in_progress / resolved / closed.
-- A rejection does not change the ticket's status: the state machine reserves cancellation for the requester
-- (new / queued / assigned → cancelled) and gives neither staff nor the system a path to it. Instead the ticket goes
-- back to the requester: they are notified with the approver's reason, the rest of the chain is withdrawn, and the
-- ticket stays blocked until staff request a new approval or the requester cancels it.
-- Requests and decisions land in the ticket timeline (ticket_events approval_requested / approval_approved /
-- approval_rejected, the reason in to_value, localized by the web app); no comment is written, so the SLA first
-- response is untouched. Writes go through request_approval / decide_approval only; every row change is in the audit log.
-- @exposes: request_approval, decide_approval, my_approval_tickets

-- ═════════════════════════════════════════════ table
create table public.ticket_approvals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  ticket_id uuid not null references public.tickets (id) on delete cascade,
  step integer not null check (step between 1 and 50),
  approver_id uuid not null references public.profiles (id) on delete cascade,
  requested_by uuid references public.profiles (id) on delete set null,
  decision text not null default 'pending' check (decision in ('pending', 'approved', 'rejected')),
  comment text check (char_length(comment) <= 2000),
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  unique (ticket_id, step, approver_id),
  check ((decision = 'pending') = (decided_at is null))
);
create index on public.ticket_approvals (approver_id, decision);
create index on public.ticket_approvals (org_id);
create index on public.ticket_approvals (requested_by);

-- Pending, and nothing earlier in the chain is still pending (rejections withdraw the rest of the chain).
-- Security invoker: callers only see chains of tickets they can read. Also a PostgREST computed field (?select=*,approval_actionable).
create or replace function public.approval_actionable(a public.ticket_approvals)
returns boolean language sql stable set search_path = '' as $$
  select a.decision = 'pending' and not exists (
    select 1 from public.ticket_approvals b where b.ticket_id = a.ticket_id and b.step < a.step and b.decision = 'pending');
$$;
revoke execute on function public.approval_actionable(public.ticket_approvals) from public, anon;
grant execute on function public.approval_actionable(public.ticket_approvals) to authenticated, service_role;

-- What holds the ticket back: 'pending' (an approval is pending), 'rejected' (the latest decision is a rejection) or null.
-- The gate trigger uses it; clients read it as a computed field (tickets?select=approval_gate).
create or replace function public.approval_gate(t public.tickets)
returns text language sql stable set search_path = '' as $$
  select case
    when exists (select 1 from public.ticket_approvals where ticket_id = t.id and decision = 'pending') then 'pending'
    when (select decision from public.ticket_approvals where ticket_id = t.id and decision <> 'pending'
          order by decided_at desc, step desc limit 1) = 'rejected' then 'rejected' end;
$$;
revoke execute on function public.approval_gate(public.tickets) from public, anon;
grant execute on function public.approval_gate(public.tickets) to authenticated, service_role;

-- Tickets the caller is named on as an approver (while a member of that org). Runs once per statement, like staff_orgs().
create or replace function public.my_approval_tickets()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select a.ticket_id from public.ticket_approvals a
  join public.memberships m on m.org_id = a.org_id and m.user_id = a.approver_id
  where a.approver_id = (select auth.uid());
$$;
revoke execute on function public.my_approval_tickets() from public, anon;
grant execute on function public.my_approval_tickets() to authenticated, service_role;

-- ═════════════════════════════════════════════ RLS: whoever can read the ticket reads its chain; approvers can read the ticket
alter table public.ticket_approvals enable row level security;
create policy approvals_read on public.ticket_approvals for select to authenticated
  using (approver_id = (select auth.uid()) or exists (select 1 from public.tickets t where t.id = ticket_id));
revoke all on public.ticket_approvals from anon;
revoke insert, update, delete, truncate on public.ticket_approvals from authenticated;

-- An approver (e.g. HR or finance, often not support staff) needs the request in front of them to decide.
-- Public comments and attachments follow ticket visibility; internal notes stay staff-only.
create policy tickets_approver_read on public.tickets for select to authenticated
  using (id in (select public.my_approval_tickets()));

-- ═════════════════════════════════════════════ request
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

  perform 1 from public.tickets where id = t.id for update; -- one chain edit at a time per ticket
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
revoke execute on function public.request_approval(uuid, uuid[], integer) from public, anon;
grant execute on function public.request_approval(uuid, uuid[], integer) to authenticated;

-- ═════════════════════════════════════════════ decide
create or replace function public.decide_approval(p_id uuid, p_approve boolean, p_comment text default null)
returns public.ticket_approvals language plpgsql security definer set search_path = '' as $$
declare
  a public.ticket_approvals;
  t public.tickets;
  n record;
  v_comment text := left(nullif(btrim(p_comment), ''), 2000);
  v_name text := coalesce((select full_name from public.profiles where id = auth.uid()), 'An approver');
  v_title text;
begin
  select * into a from public.ticket_approvals where id = p_id;
  if a.id is null or a.approver_id is distinct from auth.uid() or not public.is_member(a.org_id) then
    raise exception 'only the named approver can decide';
  end if;
  select * into t from public.tickets where id = a.ticket_id for update; -- serializes decisions on one chain
  select * into a from public.ticket_approvals where id = p_id;
  if a.decision <> 'pending' then raise exception 'this approval is already decided'; end if;
  if not public.approval_actionable(a) then raise exception 'earlier approval steps are still pending'; end if;
  if p_approve is null then raise exception 'choose approve or reject'; end if;
  if not p_approve and v_comment is null then raise exception 'say why you reject this request'; end if;

  update public.ticket_approvals
  set decision = case when p_approve then 'approved' else 'rejected' end, comment = v_comment, decided_at = now()
  where id = p_id returning * into a;
  insert into public.ticket_events (ticket_id, actor_id, type, to_value)
  values (t.id, auth.uid(), case when p_approve then 'approval_approved' else 'approval_rejected' end, v_comment);

  if p_approve then
    if not exists (select 1 from public.ticket_approvals where ticket_id = t.id and decision = 'pending') then
      v_title := 'All approvals granted on TCK-' || t.number;
    else
      v_title := 'Approval granted on TCK-' || t.number;
      -- this step is complete: the next one becomes actionable
      if not exists (select 1 from public.ticket_approvals where ticket_id = t.id and step = a.step and decision = 'pending') then
        for n in select approver_id from public.ticket_approvals
                 where ticket_id = t.id and decision = 'pending'
                   and step = (select min(step) from public.ticket_approvals where ticket_id = t.id and decision = 'pending') loop
          perform public.notify(t.org_id, n.approver_id, 'approval_requested', 'Approval needed: TCK-' || t.number, t.title, 'ticket', t.id);
        end loop;
      end if;
    end if;
  else
    v_title := 'Approval rejected on TCK-' || t.number;
    -- the chain stops here; withdrawn rows stay in the audit log
    delete from public.ticket_approvals where ticket_id = t.id and decision = 'pending';
  end if;
  if t.requester_id <> auth.uid() then
    perform public.notify(t.org_id, t.requester_id, 'approval_decided', v_title, v_name || coalesce(': ' || v_comment, ''), 'ticket', t.id);
  end if;
  if t.assignee_id is not null and t.assignee_id <> auth.uid() then
    perform public.notify(t.org_id, t.assignee_id, 'approval_decided', v_title, v_name || coalesce(': ' || v_comment, ''), 'ticket', t.id);
  end if;
  return a;
end $$;
revoke execute on function public.decide_approval(uuid, boolean, text) from public, anon;
grant execute on function public.decide_approval(uuid, boolean, text) to authenticated;

-- ═════════════════════════════════════════════ ticket gating
-- The system's own moves (auto-close of resolved / pending_user tickets) are never blocked.
create or replace function public.tickets_approval_gate()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status in ('in_progress', 'resolved', 'closed') and not public.is_system() then
    case public.approval_gate(new)
      when 'pending' then raise exception 'This ticket is waiting for approval. It can move on once every approver has approved.';
      when 'rejected' then raise exception 'The approval was rejected. Request a new approval before work goes on.';
      else null;
    end case;
  end if;
  return new;
end $$;
revoke execute on function public.tickets_approval_gate() from public, anon, authenticated;
create trigger tickets_approval_gate before update of status on public.tickets
  for each row when (new.status is distinct from old.status) execute function public.tickets_approval_gate();

-- ═════════════════════════════════════════════ audit, realtime
create trigger audit after insert or update or delete on public.ticket_approvals for each row execute function public.audit_row('id');

alter publication supabase_realtime add table public.ticket_approvals;
