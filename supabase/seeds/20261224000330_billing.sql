-- The demo workspace is an established customer, not a 14-day trial.
update public.subscriptions set plan = 'business', status = 'active', trial_ends_at = null where org_id = '00000000-0000-4000-a000-000000000001';
