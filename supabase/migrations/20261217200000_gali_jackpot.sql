-- Gali's SKR and ORE jackpot, paid only to players who mined the round through Gali (supabase/functions/autopilot/jackpot.ts).
-- Autopilot writes a round and its Gali stakes the moment a motherlode round ends; gali-jackpot decides and pays.
-- Service role only.

create table if not exists public.gali_jackpot_rounds (
  round_id bigint primary key,
  square int not null,                         -- ORE's winning square, 0-24
  square_total numeric not null,               -- all SOL (lamports) on that square, Gali or not
  motherlode_grams numeric not null,
  wallets_read int not null,                   -- Gali wallets whose miner was read
  moved_on int not null default 0,             -- of those, already deployed again before the read (stake lost)
  ended_at timestamptz,                        -- about when the round ended (the Gali check reads deploys around it)
  late_rounds int not null default 0,          -- how many rounds after it the capture ran: widens that window
  captured_at timestamptz not null default now(),
  status text not null default 'captured' check (status in ('captured', 'fixed', 'paid', 'none', 'expired')),
  gali_total numeric                           -- Gali SOL on the square, fixed for every claim of the round
);

create table if not exists public.gali_jackpot_stakes (
  round_id bigint not null,                    -- written before its round row (the round row marks the capture complete)
  wallet text not null,
  stake numeric not null check (stake > 0),    -- lamports on the winning square, from ORE's miner account
  source text,                                 -- 'miner' (read after the round) or 'closing' (snapshot as it closed)
  gali boolean,                                -- mined that round through Gali (null: not known yet)
  claim_sig text,
  claimed_at timestamptz,
  note text,
  primary key (round_id, wallet)
);

-- Each Gali wallet's SOL per square as a round closes, before anyone can deploy into the next one. Kept about a day.
create table if not exists public.gali_jackpot_seen (
  round_id bigint not null,
  wallet text not null,
  deployed text[] not null,                    -- 25 lamport amounts, as text
  seen_at timestamptz not null default now(),
  primary key (round_id, wallet)
);

alter table public.gali_jackpot_seen enable row level security;
alter table public.gali_jackpot_rounds enable row level security;
alter table public.gali_jackpot_stakes enable row level security;

-- Every automation setup and top-up of a Gali wallet, paid or not, recorded in order by gali-ore's hourly history
-- read. For an executor's deploy, the jackpot's Gali check takes every one since the newest close at or before it:
-- all of them must have paid Gali's 1% on every round they fund.
create table if not exists public.gali_auto_setups (
  wallet text not null,
  sig text not null,
  slot bigint not null,
  paid boolean not null,                       -- paid Gali's 1% on every round it funds
  closes boolean not null default false,       -- the automation was closed (the app's Stop)
  primary key (wallet, sig)
);
create index if not exists gali_auto_setups_wallet_slot on public.gali_auto_setups (wallet, slot desc);
alter table public.gali_auto_setups enable row level security;

-- wallets synced before the table existed get their earlier setups back to a close from a one-off backfill (gali-ore 'setups')
alter table public.gali_ore_wallets add column if not exists setups_checked boolean not null default true;
alter table public.gali_ore_wallets add column if not exists setups_before text;
update public.gali_ore_wallets set setups_checked = false;
