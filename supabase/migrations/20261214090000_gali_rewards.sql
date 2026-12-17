-- Daily / weekly / monthly rewards (approved 14 Dec 2026). All NUGS, off-chain, added to gali_miners.nugs_bonus.
-- Periods are UTC (not gali_today(), which is Malaysia time). One claim per period per wallet: the primary key
-- makes a second claim a no-op. House bots (gali_bots) never get rewards.
--   daily   7-day streak 20/25/30/40/50/60/150, then loops; a missed UTC day starts again at day 1
--   weekly  300 once 5 dailies were claimed in the UTC week (Monday to Sunday)
--   monthly 1500 once 20 dailies were claimed in the UTC month
create table if not exists public.gali_reward_claims (
  wallet text not null,
  kind text not null check (kind in ('day', 'week', 'month')),
  period date not null,          -- the UTC day, the Monday of the week, or the 1st of the month
  step int not null default 0,   -- daily streak step 1..7; 0 for weekly and monthly
  nugs int not null,
  at timestamptz not null default now(),
  primary key (wallet, kind, period)
);
alter table public.gali_reward_claims enable row level security;
revoke all on public.gali_reward_claims from anon, authenticated;

create or replace function public.gali_reward_day_nugs(p_step int) returns int
language sql immutable set search_path = public as $$
  select (array[20, 25, 30, 40, 50, 60, 150])[p_step]
$$;

/** Where this wallet stands: today's streak step, what is claimable now, and progress to the weekly and monthly. */
create or replace function public.gali_rewards_state(p_wallet text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'utc')::date;
  v_week date := date_trunc('week', v_today)::date;
  v_month date := date_trunc('month', v_today)::date;
  v_last gali_reward_claims;
  v_step int;
  v_claimed bool;
  v_wk int;
  v_mo int;
begin
  select * into v_last from gali_reward_claims where wallet = p_wallet and kind = 'day' order by period desc limit 1;
  v_claimed := found and v_last.period = v_today;
  v_step := case
    when v_claimed then v_last.step
    when found and v_last.period = v_today - 1 then v_last.step % 7 + 1
    else 1 end;
  select count(*) into v_wk from gali_reward_claims where wallet = p_wallet and kind = 'day' and period >= v_week;
  select count(*) into v_mo from gali_reward_claims where wallet = p_wallet and kind = 'day' and period >= v_month;
  return jsonb_build_object(
    'today', v_today,
    'bot', exists (select 1 from gali_bots where wallet = p_wallet),
    'day', jsonb_build_object('step', v_step, 'claimed', v_claimed, 'nugs', gali_reward_day_nugs(v_step)),
    'week', jsonb_build_object('have', v_wk, 'need', 5, 'nugs', 300,
      'claimed', exists (select 1 from gali_reward_claims where wallet = p_wallet and kind = 'week' and period = v_week),
      'ends', v_week + 7),
    'month', jsonb_build_object('have', v_mo, 'need', 20, 'nugs', 1500,
      'claimed', exists (select 1 from gali_reward_claims where wallet = p_wallet and kind = 'month' and period = v_month),
      'ends', (v_month + interval '1 month')::date),
    'nugs', gali_nugs(p_wallet));
end $$;

/** Claim one reward. Returns 'ok', 'claimed' (already this period), 'locked' (not enough dailies yet), 'bot' or 'nowallet'. */
create or replace function public.gali_reward_claim(p_wallet text, p_kind text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'utc')::date;
  v_period date;
  v_step int := 0;
  v_nugs int;
  v_n int;
  v_st jsonb;
begin
  if p_wallet is null or p_wallet !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' then return jsonb_build_object('r', 'nowallet'); end if;
  if exists (select 1 from gali_bots where wallet = p_wallet) then return jsonb_build_object('r', 'bot'); end if;
  if not exists (select 1 from gali_miners where wallet = p_wallet) then return jsonb_build_object('r', 'nowallet'); end if;
  perform 1 from gali_miners where wallet = p_wallet for update; -- one claim at a time per wallet
  v_st := gali_rewards_state(p_wallet);
  if p_kind = 'day' then
    v_period := v_today;
    v_step := (v_st->'day'->>'step')::int;
    v_nugs := gali_reward_day_nugs(v_step);
  elsif p_kind = 'week' then
    v_period := date_trunc('week', v_today)::date;
    if (v_st->'week'->>'have')::int < 5 then return jsonb_build_object('r', 'locked'); end if;
    v_nugs := 300;
  elsif p_kind = 'month' then
    v_period := date_trunc('month', v_today)::date;
    if (v_st->'month'->>'have')::int < 20 then return jsonb_build_object('r', 'locked'); end if;
    v_nugs := 1500;
  else
    return jsonb_build_object('r', 'unknown');
  end if;
  insert into gali_reward_claims (wallet, kind, period, step, nugs) values (p_wallet, p_kind, v_period, v_step, v_nugs)
    on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then return jsonb_build_object('r', 'claimed'); end if;
  update gali_miners set nugs_bonus = nugs_bonus + v_nugs where wallet = p_wallet;
  return jsonb_build_object('r', 'ok', 'added', v_nugs, 'step', v_step);
end $$;

revoke all on function public.gali_rewards_state(text) from public, anon, authenticated;
revoke all on function public.gali_reward_claim(text, text) from public, anon, authenticated;
revoke all on function public.gali_reward_day_nugs(int) from public, anon, authenticated;
