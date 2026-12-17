-- ORE mined in Gali only: every round a Gali wallet deployed, whether that deploy was made through Gali, and the ORE ORE's
-- own checkpoint logged for it. Filled from the chain by the gali-ore function (hourly, pg_cron gali-ore-sync).
-- A deploy is Gali's when it pays Gali's 1% in the same transaction, or (autopilot) when it was pressed by an executor
-- for an automation whose newest setup or top-up paid Gali's fee. The same rule as _shared/galiMined.ts.

create table if not exists public.gali_ore_wallets (
  wallet text primary key,
  miner text not null,                       -- the wallet's ORE miner account (PDA "miner")
  last_sig text,                             -- newest miner-account transaction already read
  last_slot bigint,
  gali_auto boolean not null default false,  -- the newest automation setup paid Gali's fee
  updated_at timestamptz not null default now()
);

create table if not exists public.gali_round_ore (
  wallet text not null,
  round_id bigint not null,
  gali boolean,                              -- deployed through Gali (null: deploy not seen)
  deploy_sig text,
  deployed_sol numeric,
  ore numeric(24, 11),                       -- ORE from this round, from ORE's checkpoint log (null until checkpointed)
  checkpoint_sig text,
  at timestamptz,
  primary key (wallet, round_id)
);
create index if not exists gali_round_ore_gali on public.gali_round_ore (gali) where gali;

create table if not exists public.gali_ore_state (
  id int primary key default 1 check (id = 1),
  rev_last_sig text,                         -- newest revenue-wallet transaction scanned for new Gali wallets
  updated_at timestamptz not null default now()
);

alter table public.gali_ore_wallets enable row level security;
alter table public.gali_round_ore enable row level security;
alter table public.gali_ore_state enable row level security;

-- Public total for the TV and anything else that shows "ORE mined on Gali"
create or replace function public.gali_ore_mined()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'ore', coalesce(sum(ore) filter (where gali), 0),
    'miners', count(distinct wallet) filter (where gali and ore > 0),
    'rounds', count(*) filter (where gali)
  ) from public.gali_round_ore
$$;
revoke all on function public.gali_ore_mined() from public;
grant execute on function public.gali_ore_mined() to anon, authenticated;
