-- Security audit fixes (2026-12-22).

-- The mailbox label is substituted into the MCP server's search query (e.g. Gmail "label:{label} after:…").
-- Search syntax in it ("x OR in:anywhere", quotes, parentheses) would read mail outside the label, including another
-- organisation's. Plain label names only. NOT VALID: existing rows are left alone, every new write is checked.
alter table public.email_intake_settings add constraint email_intake_settings_mailbox_name
  check (mailbox ~ '^[A-Za-z0-9][A-Za-z0-9_./-]{0,119}$') not valid;

-- Defense in depth: TRUNCATE ignores RLS. PostgREST never issues it, but no client role needs it.
revoke truncate on all tables in schema public from anon, authenticated;
