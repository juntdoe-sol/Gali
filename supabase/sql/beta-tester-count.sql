-- How many wallets have played the Gali beta (checked in at least once). Shown on gali.lol's hero.
-- Applied to rckvfpwtdyvvvjqqlffn on 2026-11-15; found missing and re-applied 2026-11-23. Safe to run again.
create or replace function public.beta_tester_count() returns bigint
language sql stable security definer set search_path = public as $$ select count(*) from public.gali_miners $$;
revoke all on function public.beta_tester_count() from public;
grant execute on function public.beta_tester_count() to anon, authenticated;
