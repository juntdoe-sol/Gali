-- brawl_ranks reads brawl_ranks_period, which is itself security definer and open to anon, so the view
-- does not need definer rights. Read-only for players.
alter view public.brawl_ranks set (security_invoker = true);
revoke all on public.brawl_ranks from anon, authenticated;
grant select on public.brawl_ranks to anon, authenticated;
