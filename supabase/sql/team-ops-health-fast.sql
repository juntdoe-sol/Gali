-- Gali Ops health: cron.job_run_details has 100k+ rows (78 MB) and no index on jobid. The old version scanned it
-- 4 times per job (36 scans) and hit the statement timeout (team 500s). Now 2 scans of the last 7 days: ~0.4 s.
-- Applied 2026-11-21 as team_ops_health_fast + _fast2. Still hit the 8 s API timeout on a cold cache (a full scan of the
-- 77 MB heap), so 2026-11-22 _fast3 reads only the newest 15k runs (~3 days) through the runid primary key.
create or replace function public.team_ops_health()
 returns json language sql stable security definer set search_path to '' as $function$
  with r as materialized ( -- runid is the only index (owner is supabase_admin), and it grows with time: ~4.5k runs a day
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
      'active_1h', (select count(*) from public.gali_miners where seen > now() - interval '1 hour'),
      'active_24h', (select count(*) from public.gali_miners where seen > now() - interval '24 hours'),
      'chat_24h', (select count(*) from public.lobby_chat where at > now() - interval '24 hours'))
  )
$function$;
