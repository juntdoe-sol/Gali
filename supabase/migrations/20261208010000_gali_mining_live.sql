-- Live Gali mining for the TV: every mining start in Gali (from Gali's fee to the revenue wallet) and how many are
-- mining in Gali right now. Filled every minute by gali-ore (pg_cron gali-ore-live, action "fast").
create table if not exists public.gali_mining_events (
  sig text primary key,
  at timestamptz not null,
  wallet text not null,
  kind text not null,          -- 'deploy' (one round by hand) or 'autopilot' (an autopilot started or topped up)
  sol numeric not null         -- what the player put in: Gali's fee is exactly 1% of it
);
create index if not exists gali_mining_events_at on public.gali_mining_events (at desc);
alter table public.gali_mining_events enable row level security;

alter table public.gali_ore_state add column if not exists mining_now int, add column if not exists mining_at timestamptz;

create or replace function public.gali_mining_live()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'mining_now', (select case when mining_at > now() - interval '5 minutes' then mining_now end from gali_ore_state where id = 1),
    'events', coalesce((
      select json_agg(e order by e.at desc) from (
        select ev.sig as id, ev.at, ev.kind, round(ev.sol, 4) as sol,
               coalesce(nullif(m.name, ''), left(ev.wallet, 4) || '…' || right(ev.wallet, 4)) as name
        from gali_mining_events ev left join gali_miners m on m.wallet = ev.wallet
        where ev.at > now() - interval '24 hours'
        order by ev.at desc limit 20
      ) e), '[]'::json)
  )
$$;
revoke all on function public.gali_mining_live() from public;
grant execute on function public.gali_mining_live() to anon, authenticated;
