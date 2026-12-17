-- NFT certificate claim fees on the admin page: a new revenue source 'nft', shared in the team split like mining and
-- arcade fees. Run once in the Supabase SQL editor, before deploying the team function.
alter table public.team_revenue drop constraint if exists team_revenue_source_check;
alter table public.team_revenue add constraint team_revenue_source_check check (source in ('mining', 'arcade', 'nft', 'transfer', 'other'));

create or replace function public.team_earnings()
 returns table(wallet text, token text, earned numeric)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with fees as (
    select at, 'SOL'::text as token, sol::numeric as amt from team_revenue where not failed and source in ('mining', 'arcade', 'nft') and sol > 0
    union all select at, 'ORE', ore::numeric from team_revenue where not failed and source = 'arcade' and ore > 0
    union all select at, 'SKR', skr::numeric from team_revenue where not failed and source = 'arcade' and skr > 0
  ), s as (
    select platform_bps, shares, effective_at, lead(effective_at) over (order by effective_at, id) as until from team_split
  ), cut as (
    select f.token, f.amt, s.platform_bps, s.shares from fees f
    join s on f.at >= s.effective_at and (s.until is null or f.at < s.until)
  )
  select 'platform', token, sum(amt * platform_bps / 10000.0) from cut group by token
  union all
  select sh.key, c.token, sum(c.amt * (10000 - c.platform_bps) / 10000.0 * sh.value::numeric / 100) from cut c, jsonb_each_text(c.shares) sh group by sh.key, c.token
$function$;
