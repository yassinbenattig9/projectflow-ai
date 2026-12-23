-- Wave 3 · lists that scale.
-- task_assignees carries its task's org, so realtime subscriptions can be filtered per org
-- (until now the web client listened to every assignee change it was allowed to see, unfiltered).
-- The org always comes from the task: a client can't choose or spoof it.
-- Project task counts come from project_overview (security invoker), so no new counting function is needed.

alter table public.task_assignees add column org_id uuid references public.organizations (id) on delete cascade;
update public.task_assignees a set org_id = t.org_id from public.tasks t where t.id = a.task_id;
alter table public.task_assignees alter column org_id set not null;
create index task_assignees_org_idx on public.task_assignees (org_id);

-- Security invoker: the insert policy already requires the caller to see the task.
create or replace function public.task_assignees_set_org()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.org_id := (select t.org_id from public.tasks t where t.id = new.task_id);
  return new;
end;
$$;
create trigger task_assignees_set_org before insert or update on public.task_assignees
  for each row execute function public.task_assignees_set_org();

-- A task that changes org takes its assignees along (keeps the realtime filter truthful).
create or replace function public.tasks_sync_assignee_org()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.task_assignees set org_id = new.org_id where task_id = new.id;
  return null;
end;
$$;
create trigger tasks_sync_assignee_org after update of org_id on public.tasks
  for each row when (old.org_id is distinct from new.org_id) execute function public.tasks_sync_assignee_org();

revoke execute on function public.task_assignees_set_org(), public.tasks_sync_assignee_org() from public, anon, authenticated;
