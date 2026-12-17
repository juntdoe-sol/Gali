-- ORE Wrapped 2026 (wrapped.gali.lol). NOT APPLIED YET: needs the user's OK.
-- ore_wrapped: one row per Gali player who pressed Generate (scan cursor, progress, the video's numbers, video links).
-- ore_miner_ranks: every ORE miner's lifetime ORE, refreshed daily by the ore-wrapped function, for the all-time rank.
-- Both are service-role only (RLS on, no policies): the page reads through the ore-wrapped function.

create table if not exists public.ore_wrapped (
  wallet text primary key,
  status text not null default 'queued' check (status in ('queued', 'scanning', 'ready', 'empty')),
  scan jsonb,
  read integer,
  "of" integer,
  stats jsonb,
  gali jsonb,
  rank jsonb,
  personality text,
  vars jsonb,
  video_landscape text,
  video_portrait text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ore_wrapped_status_idx on public.ore_wrapped (status, updated_at);
alter table public.ore_wrapped enable row level security;

create table if not exists public.ore_miner_ranks (
  miner text primary key,
  ore numeric not null,        -- lifetime ORE in grams (1e-11 ORE)
  deployed numeric not null,   -- lifetime SOL deployed in lamports
  at timestamptz not null
);
create index if not exists ore_miner_ranks_ore_idx on public.ore_miner_ranks (ore desc);
alter table public.ore_miner_ranks enable row level security;

-- All-time rank by lifetime ORE among miners who ever deployed.
create or replace function public.ore_wrapped_rank(p_miner text)
returns jsonb language sql stable security definer set search_path = public as $$
  select case when m.miner is null then null else jsonb_build_object(
    'rank', 1 + (select count(*) from ore_miner_ranks o where o.ore > m.ore),
    'of', (select count(*) from ore_miner_ranks)) end
  from (select 1) x left join ore_miner_ranks m on m.miner = p_miner
$$;

-- One player's Gali year. ORE mined in Gali follows gali_ore_mined() exactly, filtered to the wallet. Bots are left out of ranks.
create or replace function public.ore_wrapped_gali(p_wallet text)
returns jsonb language sql stable security definer set search_path = public as $$
  with rounds as (select r.round_id, r.ore, r.deployed_sol from gali_round_ore r where r.gali and r.wallet = p_wallet),
  hits as (select h.ore::numeric as ore from ore_hits h
           where h.in_gali and h.wallet = p_wallet
             and not exists (select 1 from rounds r where r.round_id = h.round_id::bigint and r.ore >= h.ore::numeric)),
  players as (select m.wallet, m.xp from gali_miners m where not exists (select 1 from gali_bots b where b.wallet = m.wallet))
  select jsonb_build_object(
    'joined', (select m.first_seen from gali_miners m where m.wallet = p_wallet),
    'gali_ore', coalesce((select sum(ore) from rounds), 0) + coalesce((select sum(ore) from hits), 0),
    'gali_sol', coalesce((select sum(deployed_sol) from rounds), 0),
    'gali_rounds', (select count(*) from rounds),
    'founder_no', (select '#' || lpad(c.serial::text, 4, '0') from cert_claims c
                   where c.wallet = p_wallet and c.status = 'minted'
                     and exists (select 1 from founding_miners f where f.wallet = p_wallet and f.rounds > 0)
                   order by c.serial limit 1),
    'xp_rank', (select 1 + count(*) from players p where p.xp > (select m.xp from gali_miners m where m.wallet = p_wallet)),
    'players', (select count(*) from players))
$$;
revoke all on function public.ore_wrapped_rank(text), public.ore_wrapped_gali(text) from public, anon, authenticated;

-- Videos: public bucket gali-wrapped/<wallet>/{landscape,portrait}.mp4, written by the render worker.
insert into storage.buckets (id, name, public) values ('gali-wrapped', 'gali-wrapped', true) on conflict (id) do nothing;

-- Cron (needs CRON_SECRET in vault as 'cron_secret', same as the other Gali jobs):
--   ore-wrapped-tick  every minute   POST {action:'tick'}
--   ore-wrapped-ranks daily 03:00 UTC POST {action:'ranks'}
