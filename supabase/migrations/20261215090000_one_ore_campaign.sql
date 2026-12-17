-- "Own at least 1 ORE" campaign (from the browser launch, 17 Dec 2026 UTC).
-- A player shows the OWN 1 ORE badge while their ORE miner account holds at least 1 unrefined, unclaimed ORE
-- (Miner.rewards_ore). Refined ORE and ORE in the wallet do not count. Badge only, no reward.
--
-- The gali-ore function (job gali-ore-live, every minute) reads every Gali player's miner account while the switch
-- is on and writes the unrefined amount here. Bots (gali_bots) are left out. A reading older than 10 minutes counts
-- as nothing, so a stopped job never leaves a badge on someone who has claimed.
--
-- Turn on:  update public.game_switches set "on" = true,  updated_at = now() where key = 'one_ore';
-- Turn off: update public.game_switches set "on" = false, updated_at = now() where key = 'one_ore';

create table if not exists public.game_switches (
  key text primary key,
  "on" boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.game_switches enable row level security;
drop policy if exists game_switches_read on public.game_switches;
create policy game_switches_read on public.game_switches for select to anon, authenticated using (true);
insert into public.game_switches (key, "on") values ('one_ore', false) on conflict (key) do nothing;

create table if not exists public.gali_ore_holdings (
  wallet text primary key,
  -- ORE grams (1 ORE = 1e11), unrefined and unclaimed
  unrefined numeric not null default 0,
  at timestamptz not null default now()
);
alter table public.gali_ore_holdings enable row level security; -- no policies: read through gali_one_ore()
revoke all on public.gali_ore_holdings from anon, authenticated;

-- What the game reads (every few minutes): whether the campaign is on, and the wallets holding 1+ unrefined ORE
-- (public on chain anyway). The game shows badges only while `on` is true.
create or replace function public.gali_one_ore() returns jsonb
  language sql stable security definer set search_path = '' as $$
  with sw as (select coalesce((select s."on" from public.game_switches s where s.key = 'one_ore'), false) as on_)
  select jsonb_build_object(
    'on', (select on_ from sw),
    'wallets', coalesce((
      select jsonb_agg(h.wallet order by h.wallet) from public.gali_ore_holdings h
      where h.unrefined >= 100000000000 and h.at > now() - interval '10 minutes'
        and not exists (select 1 from public.gali_bots b where b.wallet = h.wallet)), '[]'::jsonb))
$$;
revoke all on function public.gali_one_ore() from public;
grant execute on function public.gali_one_ore() to anon, authenticated, service_role;
