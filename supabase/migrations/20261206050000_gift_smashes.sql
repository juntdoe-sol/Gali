-- Christmas 2026 gifts: miners smash gift boxes in the town (never on ORE Island) for candy canes; 10 candies unlock
-- the Santa Hat claim (the nft function's xmas26 event checks gift_candies on the server).
--
-- The server counts, never the client: the play function records a smash for the signed-in wallet (its pass) and
-- these functions check the rules:
--   * each gift comes back for that player 1 hour after they smash it
--   * at most 5 candies per UTC day, 10 in all
--   * only while the `game_switches` row 'xmas' is on, and never after 6 Jan 2027 23:59 UTC
-- This paces progress toward the hat; it is not a bet limit.
--
-- Kept general for later collab gifts (special boxes with a partner's item): each smash names its event, gift and
-- reward, so a new gift id with another reward only needs a new branch in gift_rule().
create table if not exists public.gift_smashes (
  id bigint generated always as identity primary key,
  wallet text not null,
  event text not null,
  gift text not null,
  reward text not null,
  at timestamptz not null default now()
);
create index if not exists gift_smashes_wallet_event on public.gift_smashes (wallet, event, at desc);
alter table public.gift_smashes enable row level security;
-- no policies: only the service role (the play and nft functions) reads and writes it

-- What a gift gives and its rules. Null: no such gift.
create or replace function public.gift_rule(p_event text, p_gift text)
returns table (reward text, back_secs int, per_day int, total int, ends timestamptz)
language sql immutable as $$
  select 'candy', 3600, 5, 10, timestamptz '2027-01-07 00:00:00+00'
  where p_event = 'xmas26' and p_gift in ('g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'g8');
$$;

-- This wallet's candies: count, today's count, and the gifts still waiting to come back (with when).
create or replace function public.gift_candies(p_wallet text, p_event text default 'xmas26')
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'candies', (select count(*) from gift_smashes where wallet = p_wallet and event = p_event and reward = 'candy'),
    'today', (select count(*) from gift_smashes where wallet = p_wallet and event = p_event and reward = 'candy'
                and at >= (date_trunc('day', now() at time zone 'UTC') at time zone 'UTC')),
    'need', 10,
    'per_day', 5,
    'on', coalesce((select "on" from game_switches where key = 'xmas'), false) and now() < timestamptz '2027-01-07 00:00:00+00',
    'back', coalesce((select jsonb_object_agg(gift, extract(epoch from last_at + interval '1 hour') * 1000)
                      from (select gift, max(at) last_at from gift_smashes
                            where wallet = p_wallet and event = p_event group by gift) g
                      where last_at > now() - interval '1 hour'), '{}'::jsonb)
  );
$$;

-- Smash one gift for this wallet. Returns { ok, why?, ...gift_candies }.
-- why: 'off' (event not on), 'gift' (no such gift), 'wait' (this gift has not come back yet), 'daily' (5 today),
-- 'full' (has all 10).
create or replace function public.gift_smash(p_wallet text, p_event text, p_gift text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r record;
  last_at timestamptz;
  n_all int;
  n_today int;
  why text := null;
begin
  select * into r from gift_rule(p_event, p_gift);
  if not found then return jsonb_build_object('ok', false, 'why', 'gift'); end if;
  if now() >= r.ends or not coalesce((select "on" from game_switches where key = 'xmas'), false) then
    return jsonb_build_object('ok', false, 'why', 'off');
  end if;
  -- one smash at a time per wallet, so two quick calls cannot both pass the limits
  perform pg_advisory_xact_lock(hashtext('gift_smash:' || p_wallet));
  select max(at) into last_at from gift_smashes where wallet = p_wallet and event = p_event and gift = p_gift;
  select count(*) into n_all from gift_smashes where wallet = p_wallet and event = p_event and reward = r.reward;
  select count(*) into n_today from gift_smashes where wallet = p_wallet and event = p_event and reward = r.reward
    and at >= (date_trunc('day', now() at time zone 'UTC') at time zone 'UTC');
  if last_at is not null and last_at > now() - make_interval(secs => r.back_secs) then why := 'wait';
  elsif n_all >= r.total then why := 'full';
  elsif n_today >= r.per_day then why := 'daily';
  end if;
  if why is null then
    insert into gift_smashes (wallet, event, gift, reward) values (p_wallet, p_event, p_gift, r.reward);
  end if;
  return jsonb_build_object('ok', why is null, 'why', why) || gift_candies(p_wallet, p_event);
end;
$$;

revoke all on function public.gift_candies(text, text) from public, anon, authenticated;
revoke all on function public.gift_smash(text, text, text) from public, anon, authenticated;
