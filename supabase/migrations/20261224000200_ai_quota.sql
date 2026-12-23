-- Rate limits and AI cost quotas shared by every API instance (security S-7).
-- The API calls consume_quota() with the service role before each AI call, copilot turn and email "Check now".
-- No client access at all: RLS on with no policies, privileges revoked, the function is service-role only.

-- ═════════════════════════════════════════════ limits, one row per kind (edit the rows to tune; no deploy needed)
create table public.quota_limits (
  kind text primary key,
  per_window int not null check (per_window > 0),          -- requests per subject per window
  window_s int not null default 60 check (window_s between 1 and 3600),
  per_day int check (per_day > 0),                         -- per subject per UTC day; null = no daily cap
  global_per_day int check (global_per_day > 0)            -- all subjects together per UTC day; null = no budget
);

insert into public.quota_limits (kind, per_window, window_s, per_day, global_per_day) values
  ('ai', 30, 60, 500, 20000),          -- every /ai/* request, per user
  ('copilot', 10, 60, 200, 5000),      -- copilot turns (up to 6 model calls each), per user, on top of 'ai'
  ('email_check', 1, 30, null, null);  -- "Check now", per organization

-- ═════════════════════════════════════════════ counters: fixed windows, one row per (kind, subject, window or day)
create table public.quota_usage (
  kind text not null references public.quota_limits (kind) on delete cascade,
  subject uuid not null,  -- user id ('ai', 'copilot'), org id ('email_check'), nil uuid for the global day counter
  scope text not null check (scope in ('window', 'day')),
  bucket timestamptz not null,
  used int not null default 0,
  primary key (kind, subject, scope, bucket)
);

alter table public.quota_limits enable row level security;
alter table public.quota_usage enable row level security;
revoke all on public.quota_limits, public.quota_usage from public, anon, authenticated;
grant select, insert, update, delete on public.quota_limits, public.quota_usage to service_role;

-- Counts p_cost against the subject's window and day and the kind's global day, all or nothing.
-- Returns {allowed, reason ('window' | 'day' | 'global' when refused), retry_after_s, remaining_day}.
-- Fixed windows: a burst straddling a window edge can reach twice per_window; fine for cost control.
create or replace function public.consume_quota(p_user uuid, p_kind text, p_cost int default 1)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  l public.quota_limits;
  win timestamptz;
  today timestamptz := date_trunc('day', now(), 'UTC');
  n int;
  why text;
begin
  if p_user is null or coalesce(p_cost, 0) < 1 then raise exception 'Invalid quota request'; end if;
  select * into l from public.quota_limits where kind = p_kind;
  if not found then raise exception 'Unknown quota kind %', p_kind; end if;
  win := to_timestamp(floor(extract(epoch from now()) / l.window_s) * l.window_s);

  begin
    insert into public.quota_usage as u (kind, subject, scope, bucket, used) values (p_kind, p_user, 'window', win, p_cost)
      on conflict (kind, subject, scope, bucket) do update set used = u.used + excluded.used returning used into n;
    if n > l.per_window then why := 'window'; raise exception using errcode = 'PFQ01'; end if;

    if l.per_day is not null then
      insert into public.quota_usage as u (kind, subject, scope, bucket, used) values (p_kind, p_user, 'day', today, p_cost)
        on conflict (kind, subject, scope, bucket) do update set used = u.used + excluded.used returning used into n;
      if n > l.per_day then why := 'day'; raise exception using errcode = 'PFQ01'; end if;
    end if;

    if l.global_per_day is not null then
      insert into public.quota_usage as u (kind, subject, scope, bucket, used)
        values (p_kind, '00000000-0000-0000-0000-000000000000', 'day', today, p_cost)
        on conflict (kind, subject, scope, bucket) do update set used = u.used + excluded.used returning used into n;
      if n > l.global_per_day then why := 'global'; raise exception using errcode = 'PFQ01'; end if;
    end if;
  exception when sqlstate 'PFQ01' then
    -- the block's increments are rolled back: a refused request costs nothing
    return jsonb_build_object('allowed', false, 'reason', why,
      'retry_after_s', greatest(1, ceil(extract(epoch from
        case when why = 'window' then win + make_interval(secs => l.window_s) else today + interval '1 day' end - now())))::int,
      'remaining_day', case when l.per_day is null then null else greatest(0, l.per_day - coalesce((select used from public.quota_usage
        where kind = p_kind and subject = p_user and scope = 'day' and bucket = today), 0)) end);
  end;

  -- garbage collection on write, about once per 100 calls: only today's and yesterday's rows are ever read
  if random() < 0.01 then delete from public.quota_usage where bucket < now() - interval '2 days'; end if;

  return jsonb_build_object('allowed', true, 'reason', null, 'retry_after_s', 0,
    'remaining_day', case when l.per_day is null then null else greatest(0, l.per_day - coalesce((select used from public.quota_usage
      where kind = p_kind and subject = p_user and scope = 'day' and bucket = today), 0)) end);
end $$;

revoke execute on function public.consume_quota(uuid, text, int) from public, anon, authenticated;
grant execute on function public.consume_quota(uuid, text, int) to service_role;
