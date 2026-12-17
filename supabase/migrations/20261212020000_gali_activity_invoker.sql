-- Bug check 12 Dec: view gali_activity was SECURITY DEFINER (the default) and anon could read it, so it skipped RLS on
-- the chat and miner tables. Old clients still read it, so it stays, but now as a security-invoker view over
-- gali_activity_feed(): the same columns, the same public lines, bots left out, and no direct table access.
drop view if exists public.gali_activity;
create view public.gali_activity with (security_invoker = true) as
  select f.id, f.at, f.kind, f.who, f.text, f.sticker from public.gali_activity_feed() f;
revoke all on public.gali_activity from anon, authenticated;
grant select on public.gali_activity to anon, authenticated;
