-- Big Hits show only rounds mined in Gali (2 Dec 2026). A player with a Gali name who mines on ORE's own site does not
-- count. The ore-hits job checks each hit on chain (functions/_shared/galiMined.ts: did Gali's 1% get paid?).
-- in_gali: true mined in Gali, false mined elsewhere, null not checked yet (hidden until it is).
alter table public.ore_hits add column if not exists in_gali boolean;
alter table public.ore_hits add column if not exists checks int not null default 0;

create or replace function public.gali_ore_hits(p_limit integer default 100)
returns table(round_id bigint, kind text, wallet text, name text, ore numeric, share numeric, motherlode_ore numeric, at timestamptz, approx boolean, sol_in numeric, sol_back numeric, sol_exact boolean)
language sql stable security definer set search_path to 'public' as $function$
  select h.round_id, h.kind, h.wallet, m.name, h.ore, h.share, h.motherlode_ore, h.at, h.approx, h.sol_in, h.sol_back, h.sol_exact
  from ore_hits h join gali_miners m on m.wallet = h.wallet and coalesce(m.name, '') <> ''
  where h.in_gali
  order by h.round_id desc, h.kind, h.ore desc nulls last
  limit least(greatest(p_limit, 1), 500)
$function$;

-- The motherlode banner: every motherlode on the board, with the Gali miners who hit it while mining in Gali.
create or replace function public.gali_motherlodes(p_limit integer default 3)
returns table(round_id bigint, ore numeric, miners integer, sol numeric, at timestamptz, gali jsonb)
language sql stable security definer set search_path to 'public' as $function$
  select l.round_id, l.ore, l.miners, l.sol, l.at,
    coalesce((select jsonb_agg(jsonb_build_object('wallet', h.wallet, 'name', m.name, 'ore', h.ore) order by h.ore desc nulls last)
              from ore_hits h left join gali_miners m on m.wallet = h.wallet
              where h.round_id = l.round_id and h.kind = 'motherlode' and h.in_gali), '[]'::jsonb)
  from ore_lodes l order by l.round_id desc limit least(greatest(p_limit, 1), 20)
$function$;
