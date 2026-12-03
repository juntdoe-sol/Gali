-- Owner's test of 2 Dec 2026: a pool opens with 0.1 SOL and nothing is locked. Undo before players see the pool: run
-- the two 1 SOL lines at the top of clan-pool.sql (gali_clan_min, gali_clan_lock) again.
create or replace function public.gali_clan_min() returns bigint language sql immutable as $$ select 100000000::bigint $$;
create or replace function public.gali_clan_lock() returns bigint language sql immutable as $$ select 0::bigint $$;
