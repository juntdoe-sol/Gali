-- Live stats on admin.gali.lol > Workplace, added to team_milestone() so the team function needs no change.
-- online:  players (house bots excluded) whose app checked in within the last 5 minutes; the app checks in every 60 s
--          while open. The relay's socket count is not used: it counts connections, and the house bots connect too.
-- players: wallets that joined Gali (set a name), house bots excluded.
-- waitlist: waitlist rows with an email.
-- ore_gali: the same number the game shows: gali_ore_mined() (Gali rounds + 1-ORE wins in Gali), never wallet growth.
-- revenue: what landed in Gali's revenue wallet (team_revenue), failed rows and plain transfers in left out.
--          Arcade fees stay in the house wallet and are not in team_revenue: reported as not tracked.
create or replace function public.team_milestone()
returns jsonb language sql stable security definer set search_path to 'public' as $function$
  with g as (
    select coalesce(sum(sol), 0) fees from team_revenue
    where source = 'mining' and not coalesce(failed, false) and at > now() - interval '30 days'
  ), d as (
    select (at at time zone 'utc')::date as d_day, sum(deployed) / 1e9 sol, count(*) n
    from gali_board_rounds
    where at > now() - interval '31 days' and (at at time zone 'utc')::date < (now() at time zone 'utc')::date
    group by 1 having count(*) >= 900
  ), h as (
    select avg(miners) m, count(*) n from gali_board_rounds where at > now() - interval '1 hour'
  ), rv as (
    select source, sum(sol) sol, sum(ore) ore, sum(skr) skr, max(at) last_at from team_revenue
    where not coalesce(failed, false) and source <> 'transfer' group by source
  )
  select jsonb_build_object(
    'as_of', now(),
    'gali_sol_30d', round((select fees from g) * 100, 2),
    'ore_sol_month', (select round(avg(sol) * 30) from d),
    'ore_days', (select count(*) from d),
    'ore_miners_now', (select round(m) from h),
    'ore_rounds_hour', (select n from h),
    'sol_usd', (select value from team_prices where sym = 'SOL' order by day desc limit 1),
    'live', jsonb_build_object(
      'online', (select count(*) from gali_miners g where g.seen > now() - interval '5 minutes'
                   and not exists (select 1 from gali_bots b where b.wallet = g.wallet)),
      'players', (select count(*) from gali_miners g where coalesce(g.name, '') <> ''
                   and not exists (select 1 from gali_bots b where b.wallet = g.wallet)),
      'waitlist', (select count(*) from waitlist where coalesce(email_norm, '') <> ''),
      'ore_gali', (select round(coalesce((gali_ore_mined()->>'ore')::numeric, 0), 4)),
      'revenue_sol', (select round(coalesce(sum(sol), 0), 6) from rv),
      'revenue_ore', (select round(coalesce(sum(ore), 0), 6) from rv),
      'revenue_skr', (select round(coalesce(sum(skr), 0), 3) from rv),
      'revenue_by_source', (select coalesce(jsonb_object_agg(source, round(sol, 6)), '{}'::jsonb) from rv),
      'revenue_last_at', (select max(last_at) from rv)
    )
  );
$function$;

-- Later the same day (applied as team_live_stats_ore_same_as_game, gali_round_ore_squares, team_live_stats_sol_bots):
-- * ore_gali = gali_ore_mined() (already edited above).
-- * gali_round_ore.squares added; deployed_sol is now the round total (ORE logs SOL per square). Old rows re-read by
--   gali-ore action "fix-totals" (temporary cron job gali-ore-fix-totals); backup gali_round_ore_bak_20261211.
-- * live.bots_online: house bots (gali_bots) seen in the last 5 minutes.
-- * live.sol_gali: sum(deployed_sol) from gali_round_ore where gali; null while old rows are still being re-read.
