-- Fixes from the Supabase security and performance advisors.

-- ───────────── fixed search_path on the remaining helpers
alter function public.priority_weight(public.priority) set search_path = '';
alter function public.touch_updated_at() set search_path = '';
alter function public.ticket_transition_allowed(public.ticket_status, public.ticket_status, text) set search_path = '';

-- ───────────── function privileges: nothing for signed-out visitors, only the intended RPCs for users
-- trigger functions are never called directly
revoke execute on function
  public.tickets_before_insert(), public.tickets_after_insert(), public.tickets_before_update(), public.tickets_after_update(),
  public.comments_after_insert(), public.projects_guard(), public.projects_after_update(), public.handle_new_user()
  from public, anon, authenticated;
-- policy helpers and user RPCs: signed-in users only
revoke execute on function
  public.my_role(uuid), public.is_member(uuid), public.is_staff(uuid), public.is_lead(uuid), public.shares_org(uuid),
  public.set_availability(uuid, public.availability), public.start_project(uuid), public.dashboard_stats(uuid)
  from public, anon;
grant execute on function
  public.my_role(uuid), public.is_member(uuid), public.is_staff(uuid), public.is_lead(uuid), public.shares_org(uuid),
  public.set_availability(uuid, public.availability), public.start_project(uuid), public.dashboard_stats(uuid)
  to authenticated, service_role;

-- ───────────── policies: signed-in users only, auth.uid() evaluated once per query,
-- and admin rights split per action so reads go through a single policy
drop policy org_read on public.organizations;
create policy org_read on public.organizations for select to authenticated using (public.is_member(id));

drop policy profile_read on public.profiles;
drop policy profile_update on public.profiles;
create policy profile_read on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.shares_org(id));
create policy profile_update on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

drop policy membership_read on public.memberships;
drop policy membership_admin on public.memberships;
create policy membership_read on public.memberships for select to authenticated using (public.is_member(org_id));
create policy membership_insert on public.memberships for insert to authenticated with check (public.my_role(org_id) = 'admin');
create policy membership_update on public.memberships for update to authenticated
  using (public.my_role(org_id) = 'admin') with check (public.my_role(org_id) = 'admin');
create policy membership_delete on public.memberships for delete to authenticated using (public.my_role(org_id) = 'admin');

drop policy apps_read on public.applications;
drop policy apps_admin on public.applications;
create policy apps_read on public.applications for select to authenticated using (public.is_member(org_id));
create policy apps_insert on public.applications for insert to authenticated with check (public.my_role(org_id) = 'admin');
create policy apps_update on public.applications for update to authenticated
  using (public.my_role(org_id) = 'admin') with check (public.my_role(org_id) = 'admin');
create policy apps_delete on public.applications for delete to authenticated using (public.my_role(org_id) = 'admin');

drop policy types_read on public.intervention_types;
drop policy types_admin on public.intervention_types;
create policy types_read on public.intervention_types for select to authenticated using (public.is_member(org_id));
create policy types_insert on public.intervention_types for insert to authenticated with check (public.my_role(org_id) = 'admin');
create policy types_update on public.intervention_types for update to authenticated
  using (public.my_role(org_id) = 'admin') with check (public.my_role(org_id) = 'admin');
create policy types_delete on public.intervention_types for delete to authenticated using (public.my_role(org_id) = 'admin');

drop policy skills_read on public.user_skills;
drop policy skills_admin on public.user_skills;
create policy skills_read on public.user_skills for select to authenticated using (public.is_member(org_id));
create policy skills_insert on public.user_skills for insert to authenticated with check (public.is_lead(org_id));
create policy skills_update on public.user_skills for update to authenticated
  using (public.is_lead(org_id)) with check (public.is_lead(org_id));
create policy skills_delete on public.user_skills for delete to authenticated using (public.is_lead(org_id));

drop policy sla_read on public.sla_policies;
drop policy sla_admin on public.sla_policies;
create policy sla_read on public.sla_policies for select to authenticated using (public.is_member(org_id));
create policy sla_insert on public.sla_policies for insert to authenticated with check (public.my_role(org_id) = 'admin');
create policy sla_update on public.sla_policies for update to authenticated
  using (public.my_role(org_id) = 'admin') with check (public.my_role(org_id) = 'admin');
create policy sla_delete on public.sla_policies for delete to authenticated using (public.my_role(org_id) = 'admin');

drop policy tickets_read on public.tickets;
drop policy tickets_insert on public.tickets;
drop policy tickets_update on public.tickets;
create policy tickets_read on public.tickets for select to authenticated
  using (requester_id = (select auth.uid()) or public.is_staff(org_id));
create policy tickets_insert on public.tickets for insert to authenticated
  with check (public.is_member(org_id) and requester_id = (select auth.uid()));
create policy tickets_update on public.tickets for update to authenticated
  using (requester_id = (select auth.uid()) or public.is_staff(org_id));

drop policy events_read on public.ticket_events;
create policy events_read on public.ticket_events for select to authenticated
  using (exists (select 1 from public.tickets t where t.id = ticket_id));

drop policy comments_read on public.ticket_comments;
drop policy comments_insert on public.ticket_comments;
create policy comments_read on public.ticket_comments for select to authenticated using (
  exists (select 1 from public.tickets t where t.id = ticket_id and (not is_internal or public.is_staff(t.org_id))));
create policy comments_insert on public.ticket_comments for insert to authenticated with check (
  author_id = (select auth.uid())
  and exists (select 1 from public.tickets t where t.id = ticket_id and (not is_internal or public.is_staff(t.org_id))));

drop policy projects_read on public.projects;
drop policy projects_insert on public.projects;
drop policy projects_update on public.projects;
drop policy projects_delete on public.projects;
create policy projects_read on public.projects for select to authenticated using (public.is_member(org_id));
create policy projects_insert on public.projects for insert to authenticated
  with check (public.is_member(org_id) and owner_id = (select auth.uid()) and status = 'draft');
create policy projects_update on public.projects for update to authenticated
  using (owner_id = (select auth.uid()) or public.is_lead(org_id)) with check (public.is_member(org_id));
create policy projects_delete on public.projects for delete to authenticated
  using (owner_id = (select auth.uid()) and status in ('draft', 'changes_requested', 'rejected'));

drop policy tasks_read on public.tasks;
drop policy tasks_insert on public.tasks;
drop policy tasks_update on public.tasks;
drop policy tasks_delete on public.tasks;
create policy tasks_read on public.tasks for select to authenticated using (public.is_member(org_id));
create policy tasks_insert on public.tasks for insert to authenticated with check (
  public.is_member(org_id) and created_by = (select auth.uid())
  and (project_id is null or exists (select 1 from public.projects p
       where p.id = project_id and p.org_id = tasks.org_id and (p.owner_id = (select auth.uid()) or public.is_lead(p.org_id)))));
create policy tasks_update on public.tasks for update to authenticated
  using (public.is_staff(org_id) or created_by = (select auth.uid())) with check (public.is_member(org_id));
create policy tasks_delete on public.tasks for delete to authenticated
  using (public.is_lead(org_id) or created_by = (select auth.uid()));

drop policy task_assignees_read on public.task_assignees;
drop policy task_assignees_write on public.task_assignees;
drop policy task_assignees_delete on public.task_assignees;
create policy task_assignees_read on public.task_assignees for select to authenticated
  using (exists (select 1 from public.tasks t where t.id = task_id));
create policy task_assignees_write on public.task_assignees for insert to authenticated with check (
  exists (select 1 from public.tasks t join public.memberships m on m.org_id = t.org_id
          where t.id = task_id and m.user_id = task_assignees.user_id)
  and exists (select 1 from public.tasks t where t.id = task_id and (public.is_staff(t.org_id) or t.created_by = (select auth.uid()))));
create policy task_assignees_delete on public.task_assignees for delete to authenticated using (
  exists (select 1 from public.tasks t where t.id = task_id and (public.is_staff(t.org_id) or t.created_by = (select auth.uid()))));

drop policy notifications_own on public.notifications;
drop policy notifications_mark on public.notifications;
create policy notifications_own on public.notifications for select to authenticated using (user_id = (select auth.uid()));
create policy notifications_mark on public.notifications for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ───────────── indexes for foreign keys (joins and cascades)
create index on public.intervention_types (application_id);
create index on public.memberships (manager_id);
create index on public.notifications (org_id);
create index on public.projects (approver_id);
create index on public.projects (owner_id);
create index on public.tasks (created_by);
create index on public.tasks (project_id);
create index on public.ticket_comments (author_id);
create index on public.ticket_events (actor_id);
create index on public.tickets (application_id);
create index on public.tickets (intervention_type_id);
create index on public.tickets (released_by);
create index on public.user_skills (org_id);
