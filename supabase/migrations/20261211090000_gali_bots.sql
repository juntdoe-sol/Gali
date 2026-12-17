-- House bots (walk the lobby, grind XP; nothing on chain). They are left out of every board and stat.
-- The bot list lives in gali_bots, which nobody outside the service role can read. Wallets are added by hand
-- (service role); no wallet is written in this repo.

create table if not exists public.gali_bots (
  wallet text primary key,
  name text,
  added_at timestamptz not null default now()
);
alter table public.gali_bots enable row level security; -- no policies: anon and authenticated see nothing
revoke all on public.gali_bots from anon, authenticated;

-- A yes/no check the gali_miners read policy can call. It lives outside the REST-exposed schemas, so nobody can
-- call it through the API to test a wallet.
create schema if not exists gali_private;
revoke all on schema gali_private from public;
grant usage on schema gali_private to anon, authenticated, service_role;
create or replace function gali_private.is_bot(p_wallet text) returns boolean
  language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.gali_bots b where b.wallet = p_wallet)
$$;
revoke all on function gali_private.is_bot(text) from public;
grant execute on function gali_private.is_bot(text) to anon, authenticated, service_role;

-- Public reads of gali_miners (the app's all-time board, TV stats, callout search) skip bots.
drop policy if exists "anyone reads miners" on public.gali_miners;
create policy "anyone reads miners" on public.gali_miners for select to anon, authenticated
  using (not gali_private.is_bot(wallet));

-- XP boards (day, week, month, year, all): also the monthly top players
create or replace function public.gali_miner_ranks(p_period text default 'all', p_limit integer default 100)
 returns table(wallet text, name text, level integer, xp bigint, points bigint, gain bigint)
 language sql stable security definer set search_path to 'public'
as $function$
  select m.wallet, m.name, m.level, m.xp, m.points,
         case when p_period in ('day', 'week', 'month', 'year') then m.xp - b.xp else m.xp end as gain
  from gali_miners m left join gali_period_base(p_period) b on b.wallet = m.wallet
  where (p_period not in ('day', 'week', 'month', 'year') or m.xp - b.xp > 0)
    and not exists (select 1 from gali_bots g where g.wallet = m.wallet)
  order by gain desc
  limit least(greatest(coalesce(p_limit, 100), 1), 200)
$function$;

-- ORE partner page (admin.gali.lol/ORE): miner counts, activity and regions without bots
create or replace function public.partner_stats()
 returns jsonb language sql stable security definer set search_path to 'public'
as $function$
  with m as (select first_seen, seen, country from gali_miners x where not exists (select 1 from gali_bots g where g.wallet = x.wallet)),
  r as (select wallet, round_id, ore, at from gali_round_ore where gali),
  o as (
    select wallet, ore, at from r
    union all
    select h.wallet, h.ore::numeric, h.at from ore_hits h
    where h.in_gali and not exists (select 1 from r where r.wallet = h.wallet and r.round_id = h.round_id::bigint and r.ore >= h.ore::numeric)
  ),
  month_start as (select date_trunc('month', now() at time zone 'utc') at time zone 'utc' as t)
  select jsonb_build_object(
    'as_of', now(),
    'miners_total', (select count(*) from m),
    'miners_new_7d', (select count(*) from m where first_seen > now() - interval '7 days'),
    'miners_new_30d', (select count(*) from m where first_seen > now() - interval '30 days'),
    'miners_new_month', (select count(*) from m, month_start where first_seen >= month_start.t),
    'active_24h', (select count(*) from m where seen > now() - interval '24 hours'),
    'active_7d', (select count(*) from m where seen > now() - interval '7 days'),
    'waitlist', (select count(*) from waitlist),
    'wallets_mining', (select count(distinct wallet) from o),
    'wallets_mining_30d', (select count(distinct wallet) from o where at > now() - interval '30 days'),
    'deploys', (select count(*) from r),
    'ore_mined', (select coalesce(round(sum(ore)::numeric, 3), 0) from o),
    'ore_since_joining', (select round(t.ore, 2) from gali_ore_total() t),
    'miners_since_joining', (select t.miners from gali_ore_total() t),
    'holders_1_ore', (select count(*) from (select wallet from o group by wallet having sum(ore) >= 1) h),
    'weekly_new', (select coalesce(jsonb_agg(jsonb_build_object('week', w, 'n', n) order by w), '[]') from (
        select date_trunc('week', first_seen at time zone 'utc')::date w, count(*) n from m
        where first_seen > now() - interval '16 weeks' group by 1) x),
    'weekly_mining', (select coalesce(jsonb_agg(jsonb_build_object('week', w, 'wallets', n, 'ore', ore) order by w), '[]') from (
        select date_trunc('week', at at time zone 'utc')::date w, count(distinct wallet) n, round(sum(ore)::numeric, 3) ore from o
        where at > now() - interval '16 weeks' group by 1) x),
    'regions_month', (select jsonb_build_object(
        'known', count(*) filter (where country is not null and country <> ''),
        'id', count(*) filter (where country = 'ID'),
        'my', count(*) filter (where country = 'MY'),
        'ng', count(*) filter (where country = 'NG'))
      from m, month_start where first_seen >= month_start.t),
    'regions_since', '2026-12-09'
  );
$function$;

-- Discord bot stats
create or replace function public.discord_stats()
 returns jsonb language sql stable security definer set search_path to 'public'
as $function$
  select jsonb_build_object(
    'miners', (select miners from gali_ore_total()),
    'ore', (select round(ore, 2) from gali_ore_total()),
    'active_week', (select count(*) from gali_miners x where seen > now() - interval '7 days' and not exists (select 1 from gali_bots g where g.wallet = x.wallet)),
    'bugs_open', (select count(*) from beta_bugs where status in ('new', 'confirmed', 'fixing')),
    'bugs_fixed', (select count(*) from beta_bugs where status = 'fixed'),
    'build', (select jsonb_build_object('version', version, 'headline', headline, 'notes', notes, 'released_on', released_on)
                from beta_builds where status = 'live' order by released_on desc nulls last limit 1)
  )
$function$;

-- Activity feed: no "<bot> joined Gali" lines
create or replace function public.gali_activity_feed()
 returns table(id text, at timestamp with time zone, kind text, who text, text text, sticker text)
 language sql stable security definer set search_path to 'public'
as $function$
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
    where d.day = (now() at time zone 'Asia/Kuala_Lumpur')::date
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
$function$;

create or replace view public.gali_activity as
 SELECT 'ko:'::text || k.id::text AS id, k.at, 'ko'::text AS kind, k.killer AS who,
    (((k.killer || ' KO''d '::text) || k.victim) || ' on the '::text) || k.scope AS text, 'bonk'::text AS sticker
   FROM brawl_kos k
  WHERE k.at > (now() - '24:00:00'::interval)
UNION ALL
 SELECT 'win:'::text || w.id::text AS id, w.at, 'brawl_win'::text AS kind, w.winner AS who,
    ((((w.winner || ' won '::text) ||
        CASE w.mode WHEN 'lms'::text THEN 'Last Miner Standing'::text WHEN 'koth'::text THEN 'King of the Hill'::text ELSE 'the Mole King fight'::text END)
        || ' ('::text) || w.players) || ' players)'::text AS text,
    'gg'::text AS sticker
   FROM brawl_wins w
  WHERE w.at > (now() - '24:00:00'::interval)
UNION ALL
 SELECT 'join:'::text || md5(m.wallet) AS id, m.first_seen AS at, 'join'::text AS kind, m.name AS who,
    m.name || ' joined Gali'::text AS text, 'letsmine'::text AS sticker
   FROM gali_miners m
  WHERE m.first_seen > (now() - '24:00:00'::interval) AND m.name <> ''::text
    AND NOT EXISTS (SELECT 1 FROM gali_bots g WHERE g.wallet = m.wallet)
UNION ALL
 SELECT (((('ore:'::text || md5(d.wallet)) || ':'::text) || d.day::text) || ':'::text) || floor((d.ore_close - d.ore_open) * 10::numeric)::text AS id,
    now() AS at, 'ore_day'::text AS kind, m.name AS who,
    ((m.name || ' mined '::text) || round(d.ore_close - d.ore_open, 2)::text) || ' ORE today'::text AS text, 'gold'::text AS sticker
   FROM gali_miner_days d JOIN gali_miners m ON m.wallet = d.wallet
  WHERE d.day = (now() AT TIME ZONE 'Asia/Kuala_Lumpur'::text)::date AND m.name <> ''::text AND (d.ore_close - d.ore_open) >= 0.01
UNION ALL
 SELECT 'chat:'::text || c.id::text AS id, c.at, 'chat'::text AS kind, c.name AS who,
    (c.name || ': '::text) || lower(TRIM(BOTH FROM c.body)) AS text, lower(TRIM(BOTH FROM c.body)) AS sticker
   FROM lobby_chat c
  WHERE c.at > (now() - '24:00:00'::interval) AND c.hidden = false
    AND (lower(TRIM(BOTH FROM c.body)) = ANY (ARRAY['gm'::text, 'gn'::text, 'gg'::text, 'lfg'::text, 'wagmi'::text, 'bonk'::text, 'rekt'::text]));

-- Admin > Ops health: active player counts without bots
create or replace function public.team_ops_health()
 returns json language sql stable security definer set search_path to ''
as $function$
  with r as materialized (
    select jobid, start_time, status, return_message from cron.job_run_details
    where runid > (select max(runid) from cron.job_run_details) - 15000 and start_time > now() - interval '3 days'
  ), agg as (
    select jobid,
      count(*) filter (where start_time > now() - interval '24 hours' and status = 'succeeded') as ok,
      count(*) filter (where start_time > now() - interval '24 hours' and status <> 'succeeded') as failed,
      max(start_time) as last_run
    from r group by jobid
  ), err as (
    select distinct on (jobid) jobid, left(return_message, 300) as last_error
    from r where status <> 'succeeded'
    order by jobid, start_time desc
  ), humans as (
    select seen from public.gali_miners x where not exists (select 1 from public.gali_bots g where g.wallet = x.wallet)
  )
  select json_build_object(
    'jobs', (select coalesce(json_agg(x order by x.name), '[]') from (
      select j.jobname as name, j.schedule, j.active, coalesce(a.ok, 0) as ok, coalesce(a.failed, 0) as failed, a.last_run, e.last_error
      from cron.job j left join agg a on a.jobid = j.jobid left join err e on e.jobid = j.jobid) x),
    'http', (select coalesce(json_agg(x), '[]') from (
      select coalesce(status_code::text, 'no answer') as code, count(*) as n from net._http_response
      where created > now() - interval '24 hours' group by 1 order by 1) x),
    'http_errors', (select coalesce(json_agg(x), '[]') from (
      select created, status_code, left(coalesce(error_msg, content::text, ''), 200) as msg from net._http_response
      where created > now() - interval '24 hours' and (status_code is null or status_code >= 400) order by created desc limit 8) x),
    'arcade', json_build_object(
      'rounds_24h', (select count(*) from public.arcade_rounds where created_at > now() - interval '24 hours'),
      'sends', (select coalesce(json_object_agg(state, n), '{}') from (select state, count(*) n from public.arcade_sends group by 1) s),
      'stuck', (select count(*) from public.arcade_sends where state in ('new', 'sending', 'failed') and updated_at < now() - interval '30 minutes')),
    'players', json_build_object(
      'active_1h', (select count(*) from humans where seen > now() - interval '1 hour'),
      'active_24h', (select count(*) from humans where seen > now() - interval '24 hours'),
      'chat_24h', (select count(*) from public.lobby_chat where at > now() - interval '24 hours'))
  )
$function$;
