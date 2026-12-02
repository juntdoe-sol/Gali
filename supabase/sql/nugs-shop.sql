-- NUGS packs for SKR or ORE (the Market's NUGS tab, app/src/game/nugsShop.ts; play function actions nugsquote and nugsbuy).
--   5,500 NUGS for $25, 15,000 for $50, 50,000 for $100, paid in SKR or ORE at Jupiter's price when the player asks.
-- A quote fixes the token amount for 10 minutes. The player sends that amount to Gali's revenue wallet, then the play
-- function checks the transfer on chain and calls gali_nugs_credit: one order is paid once, one signature counts once.
-- Bought NUGS go into gali_miners.nugs_bonus, so they spend like earned ones and never touch XP or the level.
-- NUGS still cannot be sold back or withdrawn.
-- Applied 2026-11-20.

create table if not exists public.gali_nugs_orders (
  id uuid primary key default gen_random_uuid(),
  wallet text not null,
  pack int not null,
  nugs bigint not null,
  usd numeric not null,
  token text not null check (token in ('SKR', 'ORE')),
  amount numeric not null,
  price_usd numeric not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  status text not null default 'quoted' check (status in ('quoted', 'paid')),
  sig text unique,
  paid_at timestamptz
);
create index if not exists gali_nugs_orders_wallet on public.gali_nugs_orders (wallet, created_at desc);
alter table public.gali_nugs_orders enable row level security;
revoke all on public.gali_nugs_orders from anon, authenticated;

-- returns the wallet's NUGS after the credit, or null when the order was already paid / is not this wallet's
create or replace function public.gali_nugs_credit(p_order uuid, p_wallet text, p_sig text)
 returns bigint
 language plpgsql
 security definer
 set search_path to 'public'
as $$
declare o gali_nugs_orders;
begin
  update gali_nugs_orders set status = 'paid', sig = p_sig, paid_at = now()
   where id = p_order and wallet = p_wallet and status = 'quoted'
   returning * into o;
  if not found then return null; end if;
  insert into gali_miners (wallet, nugs_bonus) values (p_wallet, o.nugs)
    on conflict (wallet) do update set nugs_bonus = gali_miners.nugs_bonus + excluded.nugs_bonus;
  return gali_nugs(p_wallet);
end;
$$;
revoke all on function public.gali_nugs_credit(uuid, text, text) from public, anon, authenticated;
