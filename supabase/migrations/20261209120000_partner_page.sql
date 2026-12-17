-- Partner page (admin.gali.lol/ORE): what Gali shares with a partner team. Read only through the `partner` function,
-- which checks the partner's passcode; written only through the `team` function. Players and anon have no access.
create table if not exists public.partner_access (
  partner text primary key,                 -- 'ore'
  code_sha256 text not null,                -- sha256 hex of the passcode given to the partner
  targets jsonb not null default '{}',      -- monthly KPI targets shown next to the live numbers
  updated_at timestamptz not null default now()
);
create table if not exists public.partner_posts (
  id bigserial primary key,
  partner text not null references public.partner_access(partner) on delete cascade,
  kind text not null check (kind in ('update', 'minutes', 'plan')),
  title text not null check (length(title) between 2 and 160),
  body text not null check (length(body) <= 60000),  -- markdown (headings, lists, tables, bold)
  happened_on date not null default (now() at time zone 'utc')::date,
  posted_by text,
  posted_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists partner_posts_partner_idx on public.partner_posts (partner, happened_on desc, id desc);
alter table public.partner_access enable row level security;
alter table public.partner_posts enable row level security;
revoke all on public.partner_access, public.partner_posts from public, anon, authenticated;
revoke all on sequence public.partner_posts_id_seq from public, anon, authenticated;

-- Live Gali numbers for partners: totals only, never a wallet, name or email. UTC throughout.
create or replace function public.partner_stats()
returns jsonb language sql stable security definer set search_path to 'public'
as $$
  with m as (select first_seen, seen, country from gali_miners),
  -- ORE mined in Gali, the same rule as gali_ore_mined(): Gali deploys plus Gali solo wins not yet checkpointed
  r as (select wallet, round_id, ore, at from gali_round_ore where gali),
  o as (
    select wallet, ore, at from r
    union all
    select h.wallet, h.ore::numeric, h.at from ore_hits h
    where h.in_gali and not exists (select 1 from r where r.wallet = h.wallet and r.round_id = h.round_id::bigint and r.ore >= h.ore::numeric)
  ),
  month_start as (select date_trunc('month', now() at time zone 'utc') at time zone 'utc' as t)
  select jsonb_build_object(
    'as_of', now(),
    'miners_total', (select count(*) from m),
    'miners_new_7d', (select count(*) from m where first_seen > now() - interval '7 days'),
    'miners_new_30d', (select count(*) from m where first_seen > now() - interval '30 days'),
    'miners_new_month', (select count(*) from m, month_start where first_seen >= month_start.t),
    'active_24h', (select count(*) from m where seen > now() - interval '24 hours'),
    'active_7d', (select count(*) from m where seen > now() - interval '7 days'),
    'waitlist', (select count(*) from waitlist),
    'wallets_mining', (select count(distinct wallet) from o),
    'wallets_mining_30d', (select count(distinct wallet) from o where at > now() - interval '30 days'),
    'deploys', (select count(*) from r),
    'ore_mined', (select coalesce(round(sum(ore)::numeric, 3), 0) from o),
    -- ORE Gali players have mined since they joined, on any site (the in-game Ranks number)
    'ore_since_joining', (select round(t.ore, 2) from gali_ore_total() t),
    'miners_since_joining', (select t.miners from gali_ore_total() t),
    'holders_1_ore', (select count(*) from (select wallet from o group by wallet having sum(ore) >= 1) h),
    'weekly_new', (select coalesce(jsonb_agg(jsonb_build_object('week', w, 'n', n) order by w), '[]') from (
        select date_trunc('week', first_seen at time zone 'utc')::date w, count(*) n from m
        where first_seen > now() - interval '16 weeks' group by 1) x),
    'weekly_mining', (select coalesce(jsonb_agg(jsonb_build_object('week', w, 'wallets', n, 'ore', ore) order by w), '[]') from (
        select date_trunc('week', at at time zone 'utc')::date w, count(distinct wallet) n, round(sum(ore)::numeric, 3) ore from o
        where at > now() - interval '16 weeks' group by 1) x),
    'regions_month', (select jsonb_build_object(
        'known', count(*) filter (where country is not null and country <> ''),
        'id', count(*) filter (where country = 'ID'),
        'my', count(*) filter (where country = 'MY'),
        'ng', count(*) filter (where country = 'NG'))
      from m, month_start where first_seen >= month_start.t),
    'regions_since', '2026-12-09'
  );
$$;
revoke execute on function public.partner_stats() from public, anon, authenticated;

-- wrong passcodes, per network (salted IP hash), so a passcode can't be guessed by trying many
create table if not exists public.partner_tries (
  id bigserial primary key,
  ip_hash text not null,
  partner text,
  at timestamptz not null default now()
);
create index if not exists partner_tries_ip_idx on public.partner_tries (ip_hash, at desc);
alter table public.partner_tries enable row level security;
revoke all on public.partner_tries from public, anon, authenticated;

-- 9 Dec: baseline corrected to the gali_ore_mined() rule (6.39 ORE, 3 wallets with 1+ ORE); holder targets raised to match
-- (applied live as partner_stats_gali_ore_rule; the passcode row itself is seeded by hand, never in a migration)
