-- Gali Clan Pool. Run after clans.sql. Rules: docs/CLANS.md.
--
-- Each clan has one pool wallet. Only the clan-pool worker signs for it, one step at a time per clan:
--   idle -> a round is opened (stake leaves) -> the round is settled (returns come back) -> idle.
-- Deposits and withdrawals are applied only while the pool is idle, so shares never change while SOL is on the board.
--
-- The ledger is lamports per member (gali_clan_stakes). It changes only by what moved on chain: a round's net change is
-- split by stake, and the sum of stakes always equals gali_clan_pools.lamports. All amounts are integers.
-- Every send is written down (signature and bytes) before it goes out, and is replaced only once it can no longer land.
-- Everything here is service role only.

create table if not exists public.gali_clan_pools (
  clan_id bigint primary key references public.gali_clans (id) on delete restrict,
  address text not null unique,
  lamports bigint not null default 0 check (lamports >= 0),          -- what the members own together
  round_bps int not null default 100 check (round_bps between 100 and 5000), -- owner's pick: share of the pool per round
  skip_expensive boolean not null default false,                     -- owner's switch: sit out rounds that cost more than buying ORE
  active boolean not null default false,                             -- true once the owner's first 1 SOL is in
  scan_sig text,                                                     -- newest pool transaction already checked for deposits
  open_round bigint,                                                 -- the ORE round the pool has SOL on
  total_ore numeric not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.gali_clan_stakes (
  clan_id bigint not null references public.gali_clan_pools (clan_id) on delete restrict,
  wallet text not null,
  lamports bigint not null default 0 check (lamports >= 0),
  ore_units numeric not null default 0 check (ore_units >= 0),       -- this member's share of the pool's unclaimed ORE
  primary key (clan_id, wallet)
);

create table if not exists public.gali_clan_deposits (
  sig text not null,
  clan_id bigint not null references public.gali_clan_pools (clan_id) on delete restrict,
  wallet text not null,
  lamports bigint not null check (lamports >= 10000000), -- 0.01 SOL: dust could never be paid back
  applied boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (sig, clan_id, wallet)
);
create index if not exists gali_clan_deposits_open on public.gali_clan_deposits (clan_id) where not applied;

-- money leaving the pool to a member. 'queued' SOL is not taken off the stake until the pool is idle.
create table if not exists public.gali_clan_payouts (
  id bigint generated always as identity primary key,
  clan_id bigint not null references public.gali_clan_pools (clan_id) on delete restrict,
  wallet text not null,
  kind text not null check (kind in ('sol', 'ore')),
  amount numeric not null check (amount > 0 and amount = trunc(amount)), -- lamports, or ORE grams
  everything boolean not null default false,                         -- SOL: send the whole stake (left or kicked)
  status text not null default 'queued' check (status in ('queued', 'ready', 'paid')),
  sig text unique, tx text, last_valid bigint,
  retry_at timestamptz not null default 'epoch', -- parked until then: it can't land now (its SOL is already off the pool's ledger)
  created_at timestamptz not null default now(),
  paid_at timestamptz
);
create index if not exists gali_clan_payouts_open on public.gali_clan_payouts (clan_id, status) where status <> 'paid';
create unique index if not exists gali_clan_payouts_one_queued on public.gali_clan_payouts (clan_id, wallet) where status = 'queued' and kind = 'sol';

create table if not exists public.gali_clan_claims (
  id bigint generated always as identity primary key,
  clan_id bigint not null references public.gali_clan_pools (clan_id) on delete restrict,
  wallet text not null,
  part int not null check (part between 1 and 100), -- percent of the member's own ORE
  status text not null default 'open' check (status in ('open', 'done')),
  bps int, sig text unique, tx text, last_valid bigint, grams numeric,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create unique index if not exists gali_clan_claims_one_open on public.gali_clan_claims (clan_id, wallet) where status = 'open';

create table if not exists public.gali_clan_rounds (
  clan_id bigint not null references public.gali_clan_pools (clan_id) on delete restrict,
  round_id bigint not null,
  stake bigint not null check (stake > 0),       -- SOL on the board
  gali_fee bigint not null check (gali_fee >= 0), -- Gali's 1%
  status text not null default 'open' check (status in ('open', 'settled', 'void')),
  deploy_sig text unique, deploy_tx text, deploy_last_valid bigint,
  collect_sig text unique, collect_tx text, collect_last_valid bigint, -- checkpoint + claim SOL, after the draw
  ore_before numeric not null default 0,         -- the miner's unrefined ORE (grams) before this round: only mining raises it
  sol_before numeric not null default 0,         -- all SOL ORE ever returned to this miner before this round
  net bigint,                                    -- signed change of the pool wallet over the whole round
  ore numeric,                                   -- grams
  solo boolean,
  opened_at timestamptz not null default now(),
  settled_at timestamptz,
  primary key (clan_id, round_id)
);
create unique index if not exists gali_clan_rounds_one_open on public.gali_clan_rounds (clan_id) where status = 'open';

do $$ declare t text; begin
  foreach t in array array['gali_clan_pools', 'gali_clan_stakes', 'gali_clan_deposits', 'gali_clan_payouts', 'gali_clan_claims', 'gali_clan_rounds'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- What opens a pool, and what the owner can't take out while they own the clan: 1 SOL each.
create or replace function public.gali_clan_min() returns bigint language sql immutable as $$ select 1000000000::bigint $$;
create or replace function public.gali_clan_lock() returns bigint language sql immutable as $$ select 1000000000::bigint $$;

/* ---------------- deposits and withdrawals ---------------- */
-- Wallets that were in a clan: their late deposits still count (and go straight back). Strangers' never do.
create table if not exists public.gali_clan_past (
  clan_id bigint not null references public.gali_clan_pools (clan_id) on delete cascade, wallet text not null, left_at timestamptz not null default now(), primary key (clan_id, wallet)
);
alter table public.gali_clan_past enable row level security;
revoke all on public.gali_clan_past from anon, authenticated;

-- A payment already checked on chain. Safe to repeat. Returns true when it is new.
create or replace function public.gali_clan_deposit(p_clan bigint, p_wallet text, p_sig text, p_lamports bigint)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if p_lamports < 10000000 then perform gali_clan_fail('The smallest deposit is 0.01 SOL.'); end if;
  perform 1 from gali_clan_pools where clan_id = p_clan for update;
  if not found then perform gali_clan_fail('That clan has no pool.'); end if;
  if not exists (select 1 from gali_clan_members where clan_id = p_clan and wallet = p_wallet) and not exists (select 1 from gali_clan_past where clan_id = p_clan and wallet = p_wallet) then
    perform gali_clan_fail('Join the clan first.');
  end if;
  insert into gali_clan_deposits (sig, clan_id, wallet, lamports) values (p_sig, p_clan, p_wallet, p_lamports) on conflict do nothing;
  return found;
end $$;

-- Ask for SOL back. Paid when the pool is next idle. The owner keeps 1 SOL in while they own the clan (or what is left of it).
create or replace function public.gali_clan_withdraw(p_wallet text, p_lamports bigint)
returns void language plpgsql security definer set search_path = public as $$
declare v_clan bigint; v_owner text; v_have bigint; v_active boolean;
begin
  select m.clan_id, c.owner into v_clan, v_owner from gali_clan_members m join gali_clans c on c.id = m.clan_id where m.wallet = p_wallet;
  if v_clan is null then perform gali_clan_fail('You are not in a clan.'); end if;
  select active into v_active from gali_clan_pools where clan_id = v_clan for update;
  select lamports into v_have from gali_clan_stakes where clan_id = v_clan and wallet = p_wallet;
  v_have := coalesce(v_have, 0) - case when v_owner = p_wallet and v_active then gali_clan_lock() else 0 end;
  if p_lamports is null or p_lamports < 10000000 then perform gali_clan_fail('The smallest withdrawal is 0.01 SOL.'); end if;
  if p_lamports > v_have then
    perform gali_clan_fail(case when v_owner = p_wallet then 'The owner keeps 1 SOL in the pool.' else 'That is more than you have in the pool.' end);
  end if;
  if exists (select 1 from gali_clan_payouts where clan_id = v_clan and wallet = p_wallet and kind = 'sol' and created_at > now() - interval '10 minutes') then
    perform gali_clan_fail('One withdrawal every 10 minutes.');
  end if;
  begin
    insert into gali_clan_payouts (clan_id, wallet, kind, amount) values (v_clan, p_wallet, 'sol', p_lamports);
  exception when unique_violation then perform gali_clan_fail('A withdrawal is already on its way.');
  end;
end $$;

-- Leaving or kicked: everything this wallet has in the pool goes back when the pool is next idle.
create or replace function public.gali_clan_cash_out(p_clan bigint, p_wallet text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform 1 from gali_clan_pools where clan_id = p_clan for update;
  if not found then return; end if;
  insert into gali_clan_past (clan_id, wallet) values (p_clan, p_wallet) on conflict (clan_id, wallet) do update set left_at = now();
  update gali_clan_payouts set everything = true where clan_id = p_clan and wallet = p_wallet and kind = 'sol' and status = 'queued';
  if found then return; end if;
  if exists (select 1 from gali_clan_stakes where clan_id = p_clan and wallet = p_wallet and lamports > 0)
     or exists (select 1 from gali_clan_deposits where clan_id = p_clan and wallet = p_wallet and not applied) then
    insert into gali_clan_payouts (clan_id, wallet, kind, amount, everything) values (p_clan, p_wallet, 'sol', 1, true);
  end if;
end $$;

-- While idle: add waiting deposits, then turn queued withdrawals into payouts to send. Returns false while a round is open.
create or replace function public.gali_clan_apply(p_clan bigint)
returns boolean language plpgsql security definer set search_path = public as $$
declare p gali_clan_pools; d record; q record; v_have bigint; v_pay bigint; v_owner text;
begin
  select * into p from gali_clan_pools where clan_id = p_clan for update;
  if not found or p.open_round is not null then return false; end if;
  select owner into v_owner from gali_clans where id = p_clan;
  for d in select * from gali_clan_deposits where clan_id = p_clan and not applied order by created_at, sig loop
    insert into gali_clan_stakes (clan_id, wallet, lamports) values (p_clan, d.wallet, d.lamports)
      on conflict (clan_id, wallet) do update set lamports = gali_clan_stakes.lamports + excluded.lamports;
    update gali_clan_deposits set applied = true where sig = d.sig and clan_id = d.clan_id and wallet = d.wallet;
    update gali_clan_pools set lamports = lamports + d.lamports where clan_id = p_clan;
    -- someone who left before their deposit counted gets it straight back
    if not exists (select 1 from gali_clan_members where clan_id = p_clan and wallet = d.wallet) then
      perform gali_clan_cash_out(p_clan, d.wallet);
    end if;
  end loop;
  update gali_clan_pools set active = true where clan_id = p_clan and not active
    and exists (select 1 from gali_clan_stakes where clan_id = p_clan and wallet = v_owner and lamports >= gali_clan_min());
  for q in select * from gali_clan_payouts where clan_id = p_clan and kind = 'sol' and status = 'queued' order by id loop
    select lamports into v_have from gali_clan_stakes where clan_id = p_clan and wallet = q.wallet for update;
    v_have := coalesce(v_have, 0);
    v_pay := case when q.everything then v_have
                  when q.wallet = v_owner and (select active from gali_clan_pools where clan_id = p_clan) then least(q.amount::bigint, greatest(v_have - gali_clan_lock(), 0))
                  else least(q.amount::bigint, v_have) end;
    if v_pay <= 0 then delete from gali_clan_payouts where id = q.id; continue; end if;
    update gali_clan_stakes set lamports = lamports - v_pay where clan_id = p_clan and wallet = q.wallet;
    update gali_clan_pools set lamports = lamports - v_pay where clan_id = p_clan;
    update gali_clan_payouts set amount = v_pay, status = 'ready' where id = q.id;
  end loop;
  return true;
end $$;

-- Record a signed payout before it is sent. p_old: the expired signature it replaces, or null.
create or replace function public.gali_clan_payout_claim(p_id bigint, p_old text, p_sig text, p_tx text, p_last_valid bigint)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update gali_clan_payouts set sig = p_sig, tx = p_tx, last_valid = p_last_valid
   where id = p_id and status = 'ready' and sig is not distinct from p_old;
  return found;
end $$;
create or replace function public.gali_clan_payout_done(p_id bigint, p_sig text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update gali_clan_payouts set status = 'paid', paid_at = now() where id = p_id and sig = p_sig and status = 'ready';
  return found;
end $$;

-- It can't land now (simulation failed): try again later, and let the pool go on meanwhile.
create or replace function public.gali_clan_payout_park(p_id bigint, p_secs int)
returns void language sql security definer set search_path = public as $$
  update gali_clan_payouts set retry_at = now() + make_interval(secs => p_secs) where id = p_id and status = 'ready'
$$;

/* ---------------- rounds ---------------- */
-- Open a round with the signed deploy recorded, before it is sent. False when the pool is busy, not active or too small,
-- or when a payout is still waiting to go out (members' money first).
create or replace function public.gali_clan_round_open(p_clan bigint, p_round bigint, p_stake bigint, p_fee bigint, p_sig text, p_tx text, p_last_valid bigint, p_ore_before numeric default 0, p_sol_before numeric default 0)
returns boolean language plpgsql security definer set search_path = public as $$
declare p gali_clan_pools;
begin
  select * into p from gali_clan_pools where clan_id = p_clan for update;
  if not found or not p.active or p.open_round is not null or p_stake + p_fee > p.lamports then return false; end if;
  if exists (select 1 from gali_clan_payouts where clan_id = p_clan and kind = 'sol' and status <> 'paid' and retry_at <= now())
     or exists (select 1 from gali_clan_claims where clan_id = p_clan and status = 'open') then return false; end if;
  insert into gali_clan_rounds (clan_id, round_id, stake, gali_fee, deploy_sig, deploy_tx, deploy_last_valid, ore_before, sol_before)
    values (p_clan, p_round, p_stake, p_fee, p_sig, p_tx, p_last_valid, p_ore_before, p_sol_before) on conflict do nothing;
  if not found then return false; end if;
  update gali_clan_pools set open_round = p_round where clan_id = p_clan;
  return true;
end $$;

-- Record the signed collect before it is sent. p_old: the expired signature it replaces, or null.
create or replace function public.gali_clan_collect_claim(p_clan bigint, p_round bigint, p_old text, p_sig text, p_tx text, p_last_valid bigint)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update gali_clan_rounds set collect_sig = p_sig, collect_tx = p_tx, collect_last_valid = p_last_valid
   where clan_id = p_clan and round_id = p_round and status = 'open' and collect_sig is not distinct from p_old;
  return found;
end $$;

-- The deploy never landed and no longer can: nothing moved.
create or replace function public.gali_clan_round_void(p_clan bigint, p_round bigint)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform 1 from gali_clan_pools where clan_id = p_clan for update;
  update gali_clan_rounds set status = 'void', settled_at = now() where clan_id = p_clan and round_id = p_round and status = 'open';
  if not found then return false; end if;
  update gali_clan_pools set open_round = null where clan_id = p_clan;
  return true;
end $$;

-- Close a round. p_net: the pool wallet's signed change over the round's transactions, read from the chain.
-- p_ore: grams mined this round. p_ore_total: all ORE in the miner account now (unrefined + refined), p_ore included.
-- The SOL change is split by stake, rounding to the last lamport (largest remainders first), so stakes always add up to the pool.
create or replace function public.gali_clan_round_settle(p_clan bigint, p_round bigint, p_net bigint, p_ore numeric, p_ore_total numeric, p_solo boolean)
returns boolean language plpgsql security definer set search_path = public as $$
declare p gali_clan_pools; r gali_clan_rounds; v_new bigint; v_units numeric; v_mint numeric;
begin
  select * into p from gali_clan_pools where clan_id = p_clan for update;
  select * into r from gali_clan_rounds where clan_id = p_clan and round_id = p_round and status = 'open';
  if not found then return false; end if;
  if p_ore < 0 or p_ore_total < p_ore or p_net < -(r.stake + r.gali_fee + 20000000) then raise exception 'clan % round %: net % is out of range', p_clan, p_round, p_net; end if;
  v_new := p.lamports + p_net;
  if v_new < 0 or p.lamports <= 0 then raise exception 'clan % round %: pool would be %', p_clan, p_round, v_new; end if;
  select sum(ore_units) into v_units from gali_clan_stakes where clan_id = p_clan;
  v_mint := case when coalesce(v_units, 0) = 0 or p_ore_total = p_ore then p_ore else p_ore * v_units / (p_ore_total - p_ore) end;
  with x as (
    select wallet, lamports as old, trunc(lamports::numeric * v_new / p.lamports) as base,
      (lamports::numeric * v_new) % p.lamports as rem
    from gali_clan_stakes where clan_id = p_clan and lamports > 0
  ), y as (
    select *, row_number() over (order by rem desc, wallet) as n, v_new - sum(base) over () as left_over from x
  )
  update gali_clan_stakes s set lamports = y.base + case when y.n <= y.left_over then 1 else 0 end,
    ore_units = s.ore_units + v_mint * y.old / p.lamports
  from y where s.clan_id = p_clan and s.wallet = y.wallet;
  update gali_clan_rounds set status = 'settled', net = p_net, ore = p_ore, solo = p_solo, settled_at = now()
    where clan_id = p_clan and round_id = p_round;
  update gali_clan_pools set lamports = v_new, open_round = null, total_ore = total_ore + p_ore where clan_id = p_clan;
  if (select coalesce(sum(lamports), 0) from gali_clan_stakes where clan_id = p_clan) <> v_new then
    raise exception 'clan % ledger does not add up', p_clan;
  end if;
  return true;
end $$;

/* ---------------- ORE shares and claims ---------------- */
-- The mined ORE stays unclaimed in the pool's ORE miner account and earns refined ORE. Members own units of it, like
-- shares of a fund: new ORE mints units by SOL stake, refined ORE raises what every unit is worth, a claim burns units.
-- ORE claims a fraction (basis points) of the whole account, refined and unrefined evenly, so burning the same fraction
-- of the units leaves everyone else's ORE as it was. ORE's 10% fee falls on the claimer alone. The clan owner gets 1%
-- of what each member's claim brings. Someone who left keeps their units and can still claim.

-- p_part: 1 to 100 percent of this wallet's own ORE.
create or replace function public.gali_clan_claim(p_wallet text, p_clan bigint, p_part int)
returns void language plpgsql security definer set search_path = public as $$
declare v_units numeric; v_all numeric; v_bps int;
begin
  perform 1 from gali_clan_pools where clan_id = p_clan for update;
  if p_part is null or p_part not between 1 and 100 then perform gali_clan_fail('Pick 1 to 100 percent.'); end if;
  select ore_units into v_units from gali_clan_stakes where clan_id = p_clan and wallet = p_wallet;
  select sum(ore_units) into v_all from gali_clan_stakes where clan_id = p_clan;
  if coalesce(v_units, 0) <= 0 then perform gali_clan_fail('You have no ORE in this pool yet.'); end if;
  v_bps := trunc(10000 * v_units * p_part / 100 / v_all);
  if v_bps < 1 then perform gali_clan_fail('That is too little ORE to claim yet.'); end if;
  -- each claim costs Gali's fee wallet network fees and maybe a token account
  if exists (select 1 from gali_clan_claims where clan_id = p_clan and wallet = p_wallet and status = 'done' and grams > 0 and created_at > now() - interval '24 hours') then
    perform gali_clan_fail('One claim a day. Try again tomorrow.');
  end if;
  begin
    insert into gali_clan_claims (clan_id, wallet, part) values (p_clan, p_wallet, p_part);
  exception when unique_violation then perform gali_clan_fail('A claim is already on its way.');
  end;
end $$;

-- What the next claim takes out of the miner account now, in basis points (units may have changed since it was asked for).
create or replace function public.gali_clan_claim_bps(p_id bigint)
returns int language sql stable security definer set search_path = public as $$
  select least(10000, case when s.ore_units = t.total and c.part = 100 then 10000 else trunc(10000 * s.ore_units * c.part / 100 / nullif(t.total, 0)) end)::int
  from gali_clan_claims c join gali_clan_stakes s on s.clan_id = c.clan_id and s.wallet = c.wallet,
    lateral (select sum(ore_units) as total from gali_clan_stakes x where x.clan_id = c.clan_id) t
  where c.id = p_id
$$;
-- Record the signed claim before it is sent. Only while the pool is idle, so units can't change under it.
create or replace function public.gali_clan_claim_sent(p_id bigint, p_old text, p_bps int, p_sig text, p_tx text, p_last_valid bigint)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_clan bigint;
begin
  select clan_id into v_clan from gali_clan_claims where id = p_id;
  perform 1 from gali_clan_pools where clan_id = v_clan and open_round is null for update;
  if not found then return false; end if;
  update gali_clan_claims set bps = p_bps, sig = p_sig, tx = p_tx, last_valid = p_last_valid
   where id = p_id and status = 'open' and sig is not distinct from p_old and p_bps between 1 and 10000;
  return found;
end $$;
-- The claim landed and brought p_grams (read from the chain): burn the units and owe the ORE, 1% of it to the owner.
create or replace function public.gali_clan_claim_done(p_id bigint, p_sig text, p_grams numeric)
returns boolean language plpgsql security definer set search_path = public as $$
declare c gali_clan_claims; v_owner text; v_cut numeric; v_all numeric;
begin
  select * into c from gali_clan_claims where id = p_id;
  perform 1 from gali_clan_pools where clan_id = c.clan_id for update;
  update gali_clan_claims set status = 'done', grams = p_grams, done_at = now() where id = p_id and sig = p_sig and status = 'open';
  if not found then return false; end if;
  select owner into v_owner from gali_clans where id = c.clan_id;
  select sum(ore_units) into v_all from gali_clan_stakes where clan_id = c.clan_id;
  update gali_clan_stakes set ore_units = greatest(ore_units - v_all * c.bps / 10000, 0) where clan_id = c.clan_id and wallet = c.wallet;
  v_cut := case when c.wallet = v_owner then 0 else trunc(p_grams / 100) end;
  if p_grams - v_cut >= 1 then insert into gali_clan_payouts (clan_id, wallet, kind, amount, status) values (c.clan_id, c.wallet, 'ore', p_grams - v_cut, 'ready'); end if;
  if v_cut >= 1 then insert into gali_clan_payouts (clan_id, wallet, kind, amount, status) values (c.clan_id, v_owner, 'ore', v_cut, 'ready'); end if;
  return true;
end $$;

-- The claimer's share fell under 0.01% before it could be sent (the smallest part ORE can claim): close it, burn nothing.
create or replace function public.gali_clan_claim_drop(p_id bigint)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update gali_clan_claims set status = 'done', grams = 0, done_at = now() where id = p_id and status = 'open';
  return found;
end $$;

-- The owner's settings: percent of the pool per round (1 to 50) and the skip switch.
create or replace function public.gali_clan_settings(p_owner text, p_bps int, p_skip boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_bps is null or p_bps not between 100 and 5000 then perform gali_clan_fail('Pick 1% to 50% of the pool a round.'); end if;
  update gali_clan_pools p set round_bps = p_bps, skip_expensive = coalesce(p_skip, false) from gali_clans c where c.id = p.clan_id and c.owner = p_owner;
  if not found then perform gali_clan_fail('Only the clan owner can do that.'); end if;
end $$;

/* ---------------- the social side, with a pool ---------------- */
alter table public.gali_clans add column if not exists logo text; -- public URL in the clan-logos bucket
alter table public.gali_clans add column if not exists logo_at timestamptz;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('clan-logos', 'clan-logos', true, 307200, array['image/png', 'image/jpeg']) on conflict (id) do nothing;

create or replace function public.gali_clan_pool_open(p_clan bigint, p_owner text, p_address text)
returns void language sql security definer set search_path = public as $$
  insert into gali_clan_pools (clan_id, address) select id, p_address from gali_clans where id = p_clan and owner = p_owner on conflict (clan_id) do nothing
$$;
create or replace function public.gali_clan_logo(p_owner text, p_url text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from gali_clans where owner = p_owner) then perform gali_clan_fail('Only the clan owner can do that.'); end if;
  update gali_clans set logo = p_url, logo_at = now() where owner = p_owner and (logo_at is null or logo_at < now() - interval '1 hour');
  if not found then perform gali_clan_fail('Change the logo once an hour.'); end if;
end $$;

-- A clan's ORE is what its pool mined, nothing else: a member's own mining never counts, so a new clan starts at 0.
create or replace function public.gali_clan_board(p_period text)
returns table (id bigint, name text, tag text, members int, ore numeric, rank int)
language sql stable security definer set search_path = public as $$
  with o as (
    select clan_id, round(sum(ore) / 1e11, 6) as ore from gali_clan_rounds
    where status = 'settled' and (p_period <> 'week' or settled_at >= date_trunc('week', now() at time zone 'UTC') at time zone 'UTC') group by clan_id
  ), n as (select clan_id, count(*)::int as n from gali_clan_members group by clan_id)
  select c.id, c.name, c.tag, coalesce(n.n, 0), coalesce(o.ore, 0), (row_number() over (order by coalesce(o.ore, 0) desc, c.created_at, c.id))::int
  from gali_clans c left join o on o.clan_id = c.id left join n on n.clan_id = c.id
$$;

-- A clan with a pool can't be closed: the owner leaves only when someone can take over. Before the 1 SOL is in it can be dropped.
create or replace function public.gali_clan_leave(p_wallet text)
returns void language plpgsql security definer set search_path = public as $$
declare v_clan bigint; v_owner text; v_next text;
begin
  select clan_id into v_clan from gali_clan_members where wallet = p_wallet;
  if v_clan is null then perform gali_clan_fail('You are not in a clan.'); end if;
  select owner into v_owner from gali_clans where id = v_clan for update;
  perform 1 from gali_clan_pools where clan_id = v_clan for update;
  if v_owner = p_wallet then
    select wallet into v_next from gali_clan_members where clan_id = v_clan and wallet <> p_wallet order by joined_at, wallet limit 1;
    if v_next is null then
      if exists (select 1 from gali_clan_deposits where clan_id = v_clan) or exists (select 1 from gali_clan_pools where clan_id = v_clan and active) then
        perform gali_clan_fail('A clan can''t be closed. Invite a member who can take over first.');
      end if;
      delete from gali_clan_pools where clan_id = v_clan;
      delete from gali_clans where id = v_clan;
      return;
    end if;
    update gali_clans set owner = v_next where id = v_clan;
  end if;
  delete from gali_clan_members where wallet = p_wallet;
  perform gali_clan_cash_out(v_clan, p_wallet);
end $$;
create or replace function public.gali_clan_kick(p_owner text, p_wallet text)
returns void language plpgsql security definer set search_path = public as $$
declare v_clan bigint;
begin
  select id into v_clan from gali_clans where owner = p_owner for update;
  if v_clan is null then perform gali_clan_fail('Only the clan owner can kick.'); end if;
  if p_wallet = p_owner then perform gali_clan_fail('Use Leave instead.'); end if;
  delete from gali_clan_members where wallet = p_wallet and clan_id = v_clan;
  if not found then perform gali_clan_fail('That player is not in your clan.'); end if;
  perform gali_clan_cash_out(v_clan, p_wallet);
end $$;

-- What the pool screen shows this wallet: every pool it has a stake, ORE or a payout in (also after leaving).
create or replace function public.gali_clan_pool_view(p_wallet text)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'clan', p.clan_id, 'name', c.name, 'tag', c.tag, 'logo', c.logo, 'mine', m.wallet is not null, 'owner', c.owner = p_wallet,
    'address', p.address, 'active', p.active, 'min', gali_clan_min(), 'lock', gali_clan_lock(), 'lamports', p.lamports, 'bps', p.round_bps, 'skip', p.skip_expensive, 'ore', p.total_ore,
    'stake', coalesce(s.lamports, 0), 'units', coalesce(s.ore_units, 0)::text, 'allUnits', (select coalesce(sum(ore_units), 0) from gali_clan_stakes where clan_id = p.clan_id)::text,
    'waiting', (select coalesce(sum(lamports), 0) from gali_clan_deposits where clan_id = p.clan_id and wallet = p_wallet and not applied),
    'claiming', exists (select 1 from gali_clan_claims where clan_id = p.clan_id and wallet = p_wallet and status = 'open'),
    'payouts', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'amount', amount::text, 'status', status, 'sig', case when status = 'paid' then sig end) order by id desc), '[]')
      from (select * from gali_clan_payouts where clan_id = p.clan_id and wallet = p_wallet order by id desc limit 5) q),
    'stakes', case when m.wallet is not null then (select coalesce(jsonb_agg(jsonb_build_object('wallet', wallet, 'lamports', lamports)), '[]') from gali_clan_stakes where clan_id = p.clan_id and lamports > 0) end,
    'rounds', case when m.wallet is not null then (select coalesce(jsonb_agg(jsonb_build_object('round', round_id, 'stake', stake, 'fee', gali_fee, 'net', net, 'ore', ore::text, 'solo', solo, 'at', settled_at) order by round_id desc), '[]')
      from (select * from gali_clan_rounds where clan_id = p.clan_id and status = 'settled' order by round_id desc limit 20) r) end
  )), '[]'::jsonb)
  from gali_clan_pools p join gali_clans c on c.id = p.clan_id
    left join gali_clan_members m on m.clan_id = p.clan_id and m.wallet = p_wallet
    left join gali_clan_stakes s on s.clan_id = p.clan_id and s.wallet = p_wallet
  where m.wallet is not null or s.lamports > 0 or s.ore_units > 0
    or exists (select 1 from gali_clan_payouts x where x.clan_id = p.clan_id and x.wallet = p_wallet and x.status <> 'paid')
$$;

-- One worker at a time: a run holds the lease until it ends or 90 seconds pass.
create table if not exists public.gali_clan_lease (id int primary key check (id = 1), holder text, until timestamptz not null default 'epoch');
insert into public.gali_clan_lease (id) values (1) on conflict do nothing;
alter table public.gali_clan_lease enable row level security;
revoke all on public.gali_clan_lease from anon, authenticated;
create or replace function public.gali_clan_lease_take(p_holder text, p_secs int)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update gali_clan_lease set holder = p_holder, until = now() + make_interval(secs => p_secs) where id = 1 and (until < now() or holder = p_holder);
  return found;
end $$;

do $$ declare f text; begin
  for f in select p.oid::regprocedure::text from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
    ('gali_clan_min', 'gali_clan_lock', 'gali_clan_deposit', 'gali_clan_withdraw', 'gali_clan_cash_out', 'gali_clan_apply', 'gali_clan_payout_claim', 'gali_clan_payout_done', 'gali_clan_payout_park', 'gali_clan_claim_drop',
     'gali_clan_round_open', 'gali_clan_collect_claim', 'gali_clan_round_void', 'gali_clan_round_settle', 'gali_clan_pool_open', 'gali_clan_logo', 'gali_clan_board', 'gali_clan_leave', 'gali_clan_kick', 'gali_clan_pool_view', 'gali_clan_lease_take', 'gali_clan_settings', 'gali_clan_claim', 'gali_clan_claim_bps', 'gali_clan_claim_sent', 'gali_clan_claim_done') loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
