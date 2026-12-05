-- Invite friends (Profile > INVITE FRIENDS, app/src/game/referrals.ts; play function actions refs and reflink).
--   A player's invite code is the first 8 characters of their wallet; the link is betatest.gali.lol/?ref=CODE.
--   A new player (no mining round counted yet) can be linked to one inviter, once, never to themselves.
--   Their first counted mining round "activates" the invite: both get 1,000 points and 100 NUGS (1,000 NUGS until 2026-12-05).
--   After that, every round the friend mines gives the inviter 10% of that round's points (the friend loses nothing).
-- Invite points live in gali_miners.ref_points and count in the normal points total; NUGS go to nugs_bonus.
-- gali_ref_ranks is the inviters' board, for rewards later.
-- Applied 2026-11-20.

alter table public.gali_miners add column if not exists ref_points bigint not null default 0;

create table if not exists public.gali_referrals (
  invitee text primary key,
  referrer text not null,
  linked_at timestamptz not null default now(),
  activated_at timestamptz,
  earned_pts bigint not null default 0,
  check (invitee <> referrer)
);
create index if not exists gali_referrals_referrer on public.gali_referrals (referrer);
alter table public.gali_referrals enable row level security;
revoke all on public.gali_referrals from anon, authenticated;

-- points now include invite points
create or replace function public.gali_recompute(p_wallet text)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_xp bigint;
  v_pts bigint;
begin
  select coalesce(m.legacy_xp, 0) + m.bonus_xp + coalesce(sum(r.xp), 0),
         coalesce(m.legacy_points, 0) + m.ref_points + coalesce(sum(r.points), 0)
    into v_xp, v_pts
  from gali_miners m left join gali_rounds r on r.wallet = m.wallet
  where m.wallet = p_wallet
  group by m.wallet, m.legacy_xp, m.bonus_xp, m.legacy_points, m.ref_points;
  if v_xp is null then return; end if;
  v_xp := least(v_xp, 50000000);
  v_pts := least(v_pts, 500000000);
  update gali_miners set xp = v_xp, points = v_pts, level = gali_level_of(v_xp), seen = now() where wallet = p_wallet;
  insert into gali_miner_days as d (wallet, day, xp_open, xp_close, pts_open, pts_close)
  values (p_wallet, gali_today(), v_xp, v_xp, v_pts, v_pts)
  on conflict (wallet, day) do update set
    xp_open = coalesce(d.xp_open, excluded.xp_open),
    pts_open = coalesce(d.pts_open, excluded.pts_open),
    xp_close = greatest(coalesce(d.xp_close, 0), excluded.xp_close),
    pts_close = greatest(coalesce(d.pts_close, 0), excluded.pts_close);
end $function$;

-- link a new player to the inviter whose code this is: 'ok', 'self', 'already', 'old' (has mined), 'unknown'
create or replace function public.gali_ref_link(p_invitee text, p_code text)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $$
declare v_ref text; v_n int;
begin
  if p_code !~ '^[1-9A-HJ-NP-Za-km-z]{8}$' then return 'unknown'; end if;
  select count(*), min(wallet) into v_n, v_ref from gali_miners where left(wallet, 8) = p_code and coalesce(name, '') <> '';
  if v_n <> 1 then return 'unknown'; end if;
  if v_ref = p_invitee then return 'self'; end if;
  if exists (select 1 from gali_referrals where invitee = p_invitee) then return 'already'; end if;
  if exists (select 1 from gali_rounds where wallet = p_invitee) then return 'old'; end if;
  insert into gali_referrals (invitee, referrer) values (p_invitee, v_ref) on conflict do nothing;
  return 'ok';
end $$;

-- called for every newly counted round: activation bonus once, then 10% of the round's points to the inviter
create or replace function public.gali_ref_on_round(p_wallet text, p_points bigint)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $$
declare r gali_referrals; v_cut bigint;
begin
  select * into r from gali_referrals where invitee = p_wallet for update;
  if not found then return; end if;
  if r.activated_at is null then
    update gali_referrals set activated_at = now(), earned_pts = earned_pts + 1000 where invitee = p_wallet;
    update gali_miners set ref_points = ref_points + 1000, nugs_bonus = nugs_bonus + 100 where wallet in (p_wallet, r.referrer);
    perform gali_recompute(p_wallet);
  end if;
  v_cut := greatest(floor(coalesce(p_points, 0) * 0.10)::bigint, 0);
  if v_cut > 0 then
    update gali_referrals set earned_pts = earned_pts + v_cut where invitee = p_wallet;
    update gali_miners set ref_points = ref_points + v_cut where wallet = r.referrer;
  end if;
  perform gali_recompute(r.referrer);
end $$;

-- rounds: unchanged, plus the invite rewards
create or replace function public.gali_score_round(p_wallet text, p_round bigint, p_covered integer, p_won boolean, p_motherlode boolean, p_points bigint, p_xp integer)
returns boolean language plpgsql security definer set search_path to 'public' as $function$
declare
  v_new boolean;
begin
  if p_wallet is null or p_wallet !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' then return false; end if;
  if not exists (select 1 from gali_miners where wallet = p_wallet and coalesce(name, '') <> '') then return false; end if;
  insert into gali_rounds (wallet, round_id, covered, won, motherlode, points, xp)
  values (p_wallet, p_round, p_covered, p_won, p_motherlode, p_points, p_xp)
  on conflict (wallet, round_id) do nothing;
  v_new := found;
  if p_motherlode and p_won then
    insert into ore_hits (round_id, kind, wallet, ore, at, approx) values (p_round, 'motherlode', p_wallet, null, now(), false)
    on conflict (round_id, kind, wallet) do nothing;
  end if;
  if v_new then
    perform gali_recompute(p_wallet);
    perform gali_ref_on_round(p_wallet, p_points);
  end if;
  return v_new;
end $function$;

-- one player's invites: their friends, mining or not, and what each brought in
create or replace function public.gali_ref_stats(p_wallet text)
 returns table(invitee text, name text, linked_at timestamptz, activated_at timestamptz, earned_pts bigint)
 language sql stable security definer set search_path to 'public'
as $$
  select r.invitee, m.name, r.linked_at, r.activated_at, r.earned_pts
  from gali_referrals r left join gali_miners m on m.wallet = r.invitee
  where r.referrer = p_wallet order by r.earned_pts desc, r.linked_at desc limit 200
$$;

-- the inviters' board: friends mining, then points from invites
create or replace function public.gali_ref_ranks(p_limit int default 50)
 returns table(wallet text, name text, friends bigint, mining bigint, earned_pts bigint)
 language sql stable security definer set search_path to 'public'
as $$
  select r.referrer, m.name, count(*), count(r.activated_at), coalesce(sum(r.earned_pts), 0)::bigint
  from gali_referrals r join gali_miners m on m.wallet = r.referrer
  group by r.referrer, m.name
  order by count(r.activated_at) desc, sum(r.earned_pts) desc
  limit least(greatest(p_limit, 1), 200)
$$;

revoke all on function public.gali_ref_link(text, text) from public, anon, authenticated;
revoke all on function public.gali_ref_on_round(text, bigint) from public, anon, authenticated;
revoke all on function public.gali_ref_stats(text) from public, anon, authenticated;
revoke all on function public.gali_score_round(text, bigint, integer, boolean, boolean, bigint, integer) from public, anon, authenticated;
grant execute on function public.gali_score_round(text, bigint, integer, boolean, boolean, bigint, integer) to service_role;
grant execute on function public.gali_ref_ranks(int) to anon, authenticated, service_role;
