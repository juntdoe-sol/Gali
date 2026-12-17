-- Milestone table on the admin home page (team function action 'milestone').
-- Gali: SOL deployed through Gali in the last 30 days = mining fees / 1% (Gali's fee is 1% of SOL deployed).
-- ORE: SOL deployed on ORE's board a month = average full day in the last 30 days x 30 (days the recorder missed
-- are left out, not counted as zero). Miners now = average miners per round over the last hour.
create or replace function public.team_milestone()
 returns jsonb language sql stable security definer set search_path = public as $$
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
  )
  select jsonb_build_object(
    'as_of', now(),
    'gali_sol_30d', round((select fees from g) * 100, 2),
    'ore_sol_month', (select round(avg(sol) * 30) from d),
    'ore_days', (select count(*) from d),
    'ore_miners_now', (select round(m) from h),
    'ore_rounds_hour', (select n from h),
    'sol_usd', (select value from team_prices where sym = 'SOL' order by day desc limit 1)
  );
$$;
revoke all on function public.team_milestone() from public, anon, authenticated;
