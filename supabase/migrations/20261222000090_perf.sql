-- Ticket RLS evaluated is_staff(org_id) once per row (~250 ms on 12k tickets in reports).
-- staff_orgs() runs once per statement as an InitPlan, so the same rule costs ~20 ms.
-- @exposes: staff_orgs
create or replace function public.staff_orgs()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select org_id from public.memberships where user_id = (select auth.uid()) and role <> 'requester';
$$;
revoke execute on function public.staff_orgs() from public, anon;
grant execute on function public.staff_orgs() to authenticated, service_role;

drop policy tickets_read on public.tickets;
create policy tickets_read on public.tickets for select to authenticated
  using (requester_id = (select auth.uid()) or org_id in (select public.staff_orgs()));

drop policy tickets_update on public.tickets;
create policy tickets_update on public.tickets for update to authenticated
  using (requester_id = (select auth.uid()) or org_id in (select public.staff_orgs()));
