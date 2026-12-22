-- Production hardening.

-- Attachment rows cascade away with their ticket/task/project, but Storage objects can't be deleted from SQL.
-- The API's cleanup job asks for objects with no attachment row and removes them through the Storage API.
create or replace function public.storage_orphans(p_limit integer default 500)
returns table (name text) language sql stable security definer set search_path = '' as $$
  select o.name from storage.objects o
  where o.bucket_id = 'attachments' and o.created_at < now() - interval '1 day'
    and not exists (select 1 from public.attachments a where a.storage_path = o.name)
  order by o.created_at limit least(greatest(p_limit, 1), 1000);
$$;
revoke execute on function public.storage_orphans(integer) from public, anon, authenticated;
grant execute on function public.storage_orphans(integer) to service_role;
