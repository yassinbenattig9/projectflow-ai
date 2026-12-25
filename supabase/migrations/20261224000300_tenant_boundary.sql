-- Leaving a workspace must end all access to it, and nobody joins one without accepting an invitation.

-- @exposes: member_orgs
create or replace function public.member_orgs()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select org_id from public.memberships where user_id = (select auth.uid());
$$;
revoke execute on function public.member_orgs() from public, anon;
grant execute on function public.member_orgs() to authenticated, service_role;

-- A requester's own tickets were readable and updatable after their membership was removed; comments, events and fields follow tickets.
drop policy tickets_read on public.tickets;
create policy tickets_read on public.tickets for select to authenticated
  using ((requester_id = (select auth.uid()) and org_id in (select public.member_orgs())) or org_id in (select public.staff_orgs()));
drop policy tickets_update on public.tickets;
create policy tickets_update on public.tickets for update to authenticated
  using ((requester_id = (select auth.uid()) and org_id in (select public.member_orgs())) or org_id in (select public.staff_orgs()));

drop policy approvals_read on public.ticket_approvals;
create policy approvals_read on public.ticket_approvals for select to authenticated
  using ((approver_id = (select auth.uid()) and org_id in (select public.member_orgs()))
    or exists (select 1 from public.tickets t where t.id = ticket_approvals.ticket_id));

-- An admin could add any user id without consent. Memberships now come only from accept_invitation() and create_workspace().
drop policy membership_insert on public.memberships;
revoke insert on public.memberships from anon, authenticated;

-- Comments could be back-dated or flagged as automatic by the client.
revoke insert, update on public.ticket_comments from anon, authenticated;
grant insert (id, ticket_id, author_id, body, is_internal) on public.ticket_comments to authenticated;
