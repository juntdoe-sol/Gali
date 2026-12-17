-- Gali is UTC only (14 Dec 2026). The Gali day used to start at midnight Malaysia time (16:00 UTC); it now starts at
-- 00:00 UTC. This moves, together:
--   gali_today()                           daily XP pools (bonus 600, cave 400) and each miner's day row in gali_miner_days
--   gali_period_start / gali_period_base   where the day, week, month and year boards begin
--   gali_activity_feed                     the "mined X ORE today" lines
--   team_revenue_daily                     the team books' days
-- Applied at 09:xx UTC on 14 Dec, while both clocks read 14 Dec, so no pool resets early and none is given twice:
-- today's rows simply run on to 00:00 UTC. (Applied between 16:00 and 24:00 UTC it would hand out a second pool.)

create or replace function public.gali_today() returns date
language sql stable set search_path to 'public' as $$
  select (now() at time zone 'UTC')::date
$$;

create or replace function public.gali_period_start(p_period text) returns timestamp with time zone
language sql stable set search_path to 'public' as $$
  select case p_period
    when 'day' then date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'
    when 'week' then date_trunc('week', now() at time zone 'UTC') at time zone 'UTC'
    when 'month' then date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'
    when 'year' then date_trunc('year', now() at time zone 'UTC') at time zone 'UTC'
    else null
  end
$$;

create or replace function public.gali_period_base(p_period text)
returns table(wallet text, xp bigint, points bigint, ore numeric)
language sql stable security definer set search_path to 'public' as $$
  with s as (select (gali_period_start(p_period) at time zone 'UTC')::date as d0)
  select m.wallet,
    coalesce((select x.xp_close from gali_miner_days x, s where x.wallet = m.wallet and x.day < s.d0 and x.xp_close is not null order by x.day desc limit 1),
             (select x.xp_open from gali_miner_days x, s where x.wallet = m.wallet and x.day >= s.d0 and x.xp_open is not null order by x.day limit 1), m.xp),
    coalesce((select x.pts_close from gali_miner_days x, s where x.wallet = m.wallet and x.day < s.d0 and x.pts_close is not null order by x.day desc limit 1),
             (select x.pts_open from gali_miner_days x, s where x.wallet = m.wallet and x.day >= s.d0 and x.pts_open is not null order by x.day limit 1), m.points),
    coalesce((select x.ore_close from gali_miner_days x, s where x.wallet = m.wallet and x.day < s.d0 and x.ore_close is not null order by x.day desc limit 1),
             (select x.ore_open from gali_miner_days x, s where x.wallet = m.wallet and x.day >= s.d0 and x.ore_open is not null order by x.day limit 1))
  from gali_miners m
  where p_period in ('day', 'week', 'month', 'year')
$$;

create or replace function public.gali_activity_feed()
returns table(id text, at timestamp with time zone, kind text, who text, text text, sticker text)
language sql stable security definer set search_path to 'public' as $$
  select a.id, a.at, a.kind, a.who, a.text, a.sticker from (
    select 'ko:' || k.id::text as id, k.at, 'ko'::text as kind, k.killer as who,
           k.killer || ' KO''d ' || k.victim || ' on the ' || k.scope as text, 'bonk'::text as sticker
    from public.brawl_kos k
    where k.at > now() - interval '24 hours'
    union all
    select 'win:' || w.id::text, w.at, 'brawl_win', w.winner,
           w.winner || ' won ' ||
           case w.mode when 'lms' then 'Last Miner Standing'
                       when 'koth' then 'King of the Hill'
                       else 'the Mole King fight' end ||
           ' (' || w.players || ' players)',
           'gg'
    from public.brawl_wins w
    where w.at > now() - interval '24 hours'
    union all
    select 'join:' || md5(m.wallet), m.first_seen, 'join', m.name,
           m.name || ' joined Gali', 'letsmine'
    from public.gali_miners m
    where m.first_seen > now() - interval '24 hours' and m.name <> ''
      and not exists (select 1 from public.gali_bots g where g.wallet = m.wallet)
    union all
    select 'ore:' || md5(d.wallet) || ':' || d.day::text || ':' || floor((d.ore_close - d.ore_open) * 10)::text,
           now(), 'ore_day', m.name,
           m.name || ' mined ' || round(d.ore_close - d.ore_open, 2)::text || ' ORE today', 'gold'
    from public.gali_miner_days d
    join public.gali_miners m on m.wallet = d.wallet
    where d.day = gali_today()
      and m.name <> ''
      and d.ore_close - d.ore_open >= 0.01
    union all
    select 'chat:' || c.id::text, c.at, 'chat', c.name,
           c.name || ': ' || lower(trim(c.body)), lower(trim(c.body))
    from public.lobby_chat c
    where c.at > now() - interval '24 hours'
      and c.hidden = false
      and lower(trim(c.body)) in ('gm', 'gn', 'gg', 'lfg', 'wagmi', 'bonk', 'rekt')
  ) a
  order by a.at desc
  limit 50;
$$;

create or replace function public.team_revenue_daily(p_from date, p_to date)
returns table(day date, source text, sol numeric, ore numeric, skr numeric)
language sql stable security definer set search_path to 'public' as $$
  select (at at time zone 'UTC')::date, source, sum(sol), sum(ore), sum(skr)
  from team_revenue
  where not failed and source in ('mining', 'arcade', 'nft', 'nugs', 'cards')
    and (at at time zone 'UTC')::date between p_from and p_to
  group by 1, 2 order by 1, 2;
$$;
