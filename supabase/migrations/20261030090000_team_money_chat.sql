-- Gali team space v3: team chat + DMs, decision votes, revenue split, withdrawals, settings.
-- Everything is read and written by the `team` edge function with the service key, like the other team_* tables.

-- ---------- team chat: recipient null = the whole-team channel, otherwise a DM ----------
create table if not exists team_chat (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  sender text not null,
  recipient text,
  body text not null check (char_length(body) between 1 and 2000)
);
create index if not exists team_chat_team_idx on team_chat (id) where recipient is null;
create index if not exists team_chat_dm_idx on team_chat (sender, recipient, id);
create index if not exists team_chat_to_idx on team_chat (recipient, id);

-- last message each member has read per thread ('team' or the other member's wallet)
create table if not exists team_chat_reads (
  wallet text not null,
  thread text not null,
  last_id bigint not null default 0,
  primary key (wallet, thread)
);

-- ---------- decision votes ----------
create table if not exists team_votes (
  id bigint generated always as identity primary key,
  title text not null check (char_length(title) between 3 and 160),
  details text,
  options text[] not null check (cardinality(options) between 2 and 6),
  created_by text not null,
  created_at timestamptz not null default now(),
  closes_at timestamptz,
  closed_at timestamptz,
  outcome text
);
create table if not exists team_vote_ballots (
  vote_id bigint not null references team_votes(id) on delete cascade,
  wallet text not null,
  choice int not null,
  at timestamptz not null default now(),
  primary key (vote_id, wallet)
);

-- ---------- revenue split; each row applies from effective_at until the next row ----------
-- platform_bps: the game's share of fee revenue (3500 = 35%). shares: team wallet -> percent of the team pool (sums to 100).
create table if not exists team_split (
  id bigint generated always as identity primary key,
  effective_at timestamptz not null default now(),
  platform_bps int not null check (platform_bps between 0 and 10000),
  shares jsonb not null,
  set_by text,
  note text
);
insert into team_split (effective_at, platform_bps, shares, set_by, note)
select '2020-01-01', 3500, jsonb_build_object(
  'HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw', 30,
  'VNJ1Jm1Nbm3sRTjD21uxv44couFoQHWVDCntJSv9QCD', 30,
  'C7C1AvPuk2WTkhkE5Tr9FBgxZABsSzvTDXnoKL633qJ', 20,
  '8Sdc2BikvVRtR4iX7D2mLzGv6N1mPvTBiMPbcxzqz19a', 20), 'HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw', 'Starting split: 35% Gali, 65% team'
where not exists (select 1 from team_split);

-- ---------- withdrawals ----------
create table if not exists team_withdrawals (
  id bigint generated always as identity primary key,
  wallet text not null,
  token text not null check (token in ('SOL', 'ORE', 'SKR')),
  amount numeric not null check (amount > 0),
  to_wallet text not null,
  note text,
  status text not null default 'requested' check (status in ('requested', 'approved', 'paid', 'rejected', 'cancelled')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by text,
  decision_note text,
  paid_at timestamptz,
  tx_sig text
);
create index if not exists team_withdrawals_wallet_idx on team_withdrawals (wallet, status);

-- ---------- small settings (APK link etc.) ----------
create table if not exists team_settings (
  key text primary key,
  value jsonb,
  updated_at timestamptz not null default now(),
  updated_by text
);

alter table team_chat enable row level security;
alter table team_chat_reads enable row level security;
alter table team_votes enable row level security;
alter table team_vote_ballots enable row level security;
alter table team_split enable row level security;
alter table team_withdrawals enable row level security;
alter table team_settings enable row level security;
revoke all on team_chat, team_chat_reads, team_votes, team_vote_ballots, team_split, team_withdrawals, team_settings from anon, authenticated;

-- ---------- what each wallet has earned: fee revenue only (mining fee + arcade 5% + Crash Cart sweeps) ----------
-- Every fee is split by the split row in force when it landed, so changing the split never rewrites the past.
create or replace function team_earnings()
returns table (wallet text, token text, earned numeric)
language sql stable security definer set search_path = public as $$
  with fees as (
    select at, 'SOL'::text as token, sol::numeric as amt from team_revenue where not failed and source in ('mining', 'arcade') and sol > 0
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
$$;
revoke all on function team_earnings() from public, anon, authenticated;
grant execute on function team_earnings() to service_role;

-- Ask to withdraw. Locked so two requests at once cannot both pass the cap.
create or replace function team_withdraw_request(p_wallet text, p_token text, p_amount numeric, p_to text, p_note text)
returns team_withdrawals
language plpgsql security definer set search_path = public as $$
declare
  v_earned numeric; v_used numeric; v_row team_withdrawals;
begin
  perform pg_advisory_xact_lock(hashtext('team_withdraw'));
  select coalesce(sum(earned), 0) into v_earned from team_earnings() e where e.wallet = p_wallet and e.token = p_token;
  select coalesce(sum(amount), 0) into v_used from team_withdrawals w where w.wallet = p_wallet and w.token = p_token and w.status in ('requested', 'approved', 'paid');
  if p_amount is null or p_amount <= 0 then raise exception 'Enter an amount above zero.'; end if;
  if p_amount > v_earned - v_used then
    raise exception 'That is more than your cut. You can ask for up to % %.', round(greatest(v_earned - v_used, 0), 6), p_token;
  end if;
  insert into team_withdrawals (wallet, token, amount, to_wallet, note) values (p_wallet, p_token, p_amount, p_to, p_note) returning * into v_row;
  return v_row;
end $$;
revoke all on function team_withdraw_request(text, text, numeric, text, text) from public, anon, authenticated;
grant execute on function team_withdraw_request(text, text, numeric, text, text) to service_role;

-- Rax was added without a name
update team_members set name = 'Rax' where wallet = 'C7C1AvPuk2WTkhkE5Tr9FBgxZABsSzvTDXnoKL633qJ' and name is null;

-- every withdraw request carries the member's latest weekly co-founder report
alter table team_withdrawals add column if not exists report text;
drop function if exists team_withdraw_request(text, text, numeric, text, text);
create or replace function team_withdraw_request(p_wallet text, p_token text, p_amount numeric, p_to text, p_note text, p_report text)
returns team_withdrawals
language plpgsql security definer set search_path = public as $$
declare
  v_earned numeric; v_used numeric; v_row team_withdrawals;
begin
  perform pg_advisory_xact_lock(hashtext('team_withdraw'));
  if p_report is null or char_length(trim(p_report)) < 40 then raise exception 'Add your weekly report (at least a few lines) before asking to withdraw.'; end if;
  select coalesce(sum(earned), 0) into v_earned from team_earnings() e where e.wallet = p_wallet and e.token = p_token;
  select coalesce(sum(amount), 0) into v_used from team_withdrawals w where w.wallet = p_wallet and w.token = p_token and w.status in ('requested', 'approved', 'paid');
  if p_amount is null or p_amount <= 0 then raise exception 'Enter an amount above zero.'; end if;
  if p_amount > v_earned - v_used then
    raise exception 'That is more than your cut. You can ask for up to % %.', round(greatest(v_earned - v_used, 0), 6), p_token;
  end if;
  insert into team_withdrawals (wallet, token, amount, to_wallet, note, report) values (p_wallet, p_token, p_amount, p_to, p_note, trim(p_report)) returning * into v_row;
  return v_row;
end $$;
revoke all on function team_withdraw_request(text, text, numeric, text, text, text) from public, anon, authenticated;
grant execute on function team_withdraw_request(text, text, numeric, text, text, text) to service_role;
