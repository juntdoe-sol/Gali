-- Match the game: 1-ORE wins the game records as mined in Gali (ore_hits.in_gali) always count. ORE does not log the
-- solo/top-miner 1 ORE at checkpoint, so the round-by-round reader alone missed them.
create or replace function public.gali_ore_mined()
returns json language sql stable security definer set search_path = public as $$
  with rounds as (
    select wallet, round_id, ore from gali_round_ore where gali
  ), hits as (
    select h.wallet, h.round_id::bigint as round_id, h.ore::numeric as ore
    from ore_hits h
    where h.in_gali
      and not exists (select 1 from rounds r where r.wallet = h.wallet and r.round_id = h.round_id::bigint and r.ore >= h.ore::numeric)
  ), all_ore as (
    select * from rounds union all select * from hits
  )
  select json_build_object(
    'ore', coalesce(sum(ore), 0),
    'miners', count(distinct wallet) filter (where ore > 0),
    'rounds', (select count(*) from rounds)
  ) from all_ore
$$;
