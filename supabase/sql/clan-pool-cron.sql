-- Run the Clan Pool worker every minute. Copies the autopilot job's own secret, so no secret is written here.
select cron.unschedule('gali-clan-pool') where exists (select 1 from cron.job where jobname = 'gali-clan-pool');
do $$ begin if not exists (select 1 from cron.job where jobname = 'gali-autopilot') then raise exception 'gali-autopilot job not found'; end if; end $$;
select cron.schedule('gali-clan-pool', '* * * * *', replace(command, '/functions/v1/autopilot', '/functions/v1/clan-pool')) from cron.job where jobname = 'gali-autopilot';
