-- Gali Ops: Market sales (NUGS packs, Mining Cards) get their own revenue source instead of falling under 'arcade'.
-- A revenue-wallet tx whose signature is a paid NUGS order is 'nugs'; a Mining Card payment is 'cards'.
-- Team earnings keep counting them the same way 'arcade' was (no change to anyone's cut).
-- Applied 2026-11-20 as migration team_market_revenue.

-- tag a revenue row when it is synced, if the order is already recorded
create or replace function public.team_revenue_tag()
 returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from gali_nugs_orders where sig = new.sig) then new.source := 'nugs';
  elsif exists (select 1 from mining_cards where paid_sig = new.sig) then new.source := 'cards';
  end if;
  return new;
end $$;
drop trigger if exists team_revenue_tag on public.team_revenue;
create trigger team_revenue_tag before insert or update on public.team_revenue for each row execute function public.team_revenue_tag();

-- and the other way round: the order is recorded after the row was synced
create or replace function public.team_revenue_retag()
 returns trigger language plpgsql security definer set search_path = public as $$
declare s text := case when tg_table_name = 'mining_cards' then new.paid_sig else new.sig end;
begin
  if s is not null then
    update team_revenue set source = case when tg_table_name = 'mining_cards' then 'cards' else 'nugs' end where sig = s;
  end if;
  return new;
end $$;
drop trigger if exists team_revenue_retag on public.gali_nugs_orders;
create trigger team_revenue_retag after insert or update of sig on public.gali_nugs_orders for each row execute function public.team_revenue_retag();
drop trigger if exists team_revenue_retag on public.mining_cards;
create trigger team_revenue_retag after insert or update of paid_sig on public.mining_cards for each row execute function public.team_revenue_retag();

-- fix anything already synced
update team_revenue r set source = 'nugs' where exists (select 1 from gali_nugs_orders o where o.sig = r.sig);
update team_revenue r set source = 'cards' where exists (select 1 from mining_cards c where c.paid_sig = r.sig);

-- earnings: nugs and cards count like arcade did
create or replace function public.team_earnings()
 returns table(wallet text, token text, earned numeric)
 language sql stable security definer set search_path = public as $$
  with fees as (
    select at, 'SOL'::text as token, sol::numeric as amt from team_revenue where not failed and source in ('mining', 'arcade', 'nft', 'nugs', 'cards') and sol > 0
    union all select at, 'ORE', ore::numeric from team_revenue where not failed and source in ('arcade', 'nugs', 'cards') and ore > 0
    union all select at, 'SKR', skr::numeric from team_revenue where not failed and source in ('arcade', 'nugs', 'cards') and skr > 0
  ), s as (
    select platform_bps, shares, effective_at, lead(effective_at) over (order by effective_at, id) as until from team_split
  ), cut as (
    select f.token, f.amt, s.platform_bps, s.shares from fees f
    join s on f.at >= s.effective_at and (s.until is null or f.at < s.until)
  )
  select 'platform', token, sum(amt * platform_bps / 10000.0) from cut group by token
  union all
  select sh.key, c.token, sum(c.amt * (10000 - c.platform_bps) / 10000.0 * sh.value::numeric / 100) from cut c, jsonb_each_text(c.shares) sh group by sh.key, c.token
$$;

create or replace function public.team_revenue_daily(p_from date, p_to date)
 returns table(day date, source text, sol numeric, ore numeric, skr numeric)
 language sql stable security definer set search_path = public as $$
  select (at at time zone 'Asia/Kuala_Lumpur')::date, source, sum(sol), sum(ore), sum(skr)
  from team_revenue
  where not failed and source in ('mining', 'arcade', 'nft', 'nugs', 'cards')
    and (at at time zone 'Asia/Kuala_Lumpur')::date between p_from and p_to
  group by 1, 2 order by 1, 2;
$$;
