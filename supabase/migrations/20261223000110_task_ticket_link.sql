-- A task can point at the ticket it is for ("add check the VPN logs to my ticket about VPN").
-- Same org only, and only a ticket the author can read: the check runs as the caller, so tickets RLS applies.
alter table public.tasks add column ticket_id uuid references public.tickets (id) on delete set null;
create index tasks_ticket_id_idx on public.tasks (ticket_id);
grant update (ticket_id) on public.tasks to authenticated;

create or replace function public.tasks_check_ticket()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.ticket_id is not null and (tg_op = 'INSERT' or new.ticket_id is distinct from old.ticket_id)
     and not exists (select 1 from public.tickets t where t.id = new.ticket_id and t.org_id = new.org_id) then
    raise exception 'you can''t link this ticket';
  end if;
  return new;
end $$;
revoke execute on function public.tasks_check_ticket() from public, anon, authenticated;
create trigger tasks_check_ticket before insert or update of ticket_id on public.tasks
  for each row execute function public.tasks_check_ticket();
