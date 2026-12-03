-- "Skip expensive rounds": autopilot skips a round when mining 1 ORE is likely to cost more than buying 1 ORE.
-- Applied 2026-11-23 as migration skip_expensive_rounds.
--
-- Cost of mining 1 ORE when covering all 25 spots with D SOL on a board of T SOL in all:
--   SOL kept   = D * (0.01 + 0.99 * 0.10 * 24/25)  (ORE's 1% of every spot, 10% of the rest on the 24 that miss)
--              + D * 0.01                          (Gali's fee)
--   ORE mined  = D / T * (1 + motherlode / 500) * 0.9   (1 ORE a round split by SOL, the motherlode 1 round in 500,
--                                                         less ORE's 10% claim fee)
--   cost / ORE = 0.11504 * T / (0.9 * (1 + motherlode / 500))
-- T is the average board of the last 10 rounds (autopilot plays at the start of a round, before the board fills).
-- ratio = cost / ORE price in SOL. Over 1.05 means buying is cheaper: those rounds are skipped.

create table if not exists public.gali_autopilot_prefs (
  wallet text primary key,
  skip_expensive boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.gali_autopilot_prefs enable row level security; -- server only (play function, autopilot)

create or replace function public.gali_round_cost(p_motherlode numeric default 0)
 returns json language sql stable security definer set search_path = public as $$
  with b as (
    select avg(deployed)::numeric / 1e9 as board_sol, max(at) as last_at, count(*) as n
    from (select deployed, at from gali_board_rounds order by round_id desc limit 10) r
  ), m as (
    select case when sol_usd > 0 then ore_usd / sol_usd end as ore_sol, prices_at from gali_ore_market where id = 1
  ), c as (
    select b.board_sol, m.ore_sol,
      0.11504 * b.board_sol / (0.9 * (1 + greatest(coalesce(p_motherlode, 0), 0) / 500)) as cost_sol,
      b.last_at > now() - interval '15 minutes' and m.prices_at > now() - interval '30 minutes' and b.n >= 3 as fresh
    from b, m
  )
  select json_build_object(
    'board_sol', round(board_sol, 4), 'ore_sol', round(ore_sol, 6), 'cost_sol', round(cost_sol, 6),
    'ratio', case when ore_sol > 0 then round(cost_sol / ore_sol, 4) end,
    'expensive', coalesce(fresh and ore_sol > 0 and cost_sol / ore_sol > 1.05, false),
    'fresh', coalesce(fresh, false))
  from c
$$;
grant execute on function public.gali_round_cost(numeric) to anon, authenticated;
