-- Beta is over (Gali on the Solana dApp Store, 6 Dec 2026). Every beta tester who leaves a review on
-- gali.lol/beta gets 2,000 NUGS once, as nugs_bonus on their game account.
-- A tester = a gali_miners row that existed before 2026-12-05 00:00 UTC (founding miners), so new players cannot farm it.
-- The review is matched by the wallet typed in the form, else by the Gali name when exactly one tester has it.

create table if not exists public.beta_review_rewards (
  wallet     text primary key,
  review_id  bigint,
  nugs       integer not null,
  at         timestamptz not null default now()
);
alter table public.beta_review_rewards enable row level security;
revoke all on public.beta_review_rewards from anon, authenticated;

create or replace function public.beta_review_reward(p_review bigint)
returns text language plpgsql security definer set search_path to '' as $$
declare r record; v_wallet text;
begin
  if now() >= '2026-12-14 00:00+00' then return null; end if;  -- closes after 13 Dec 23:59 UTC
  select id, wallet, username_norm into r from public.beta_reviews where id = p_review;
  if not found then return null; end if;
  select m.wallet into v_wallet from public.gali_miners m
    where m.wallet = r.wallet and m.first_seen < '2026-12-05 00:00+00';
  if v_wallet is null then
    select min(m.wallet) into v_wallet from public.gali_miners m
      where lower(m.name) = r.username_norm and m.first_seen < '2026-12-05 00:00+00'
      having count(*) = 1;
  end if;
  if v_wallet is null then return null; end if;
  insert into public.beta_review_rewards (wallet, review_id, nugs) values (v_wallet, r.id, 2000)
    on conflict (wallet) do nothing;
  if not found then return null; end if;
  update public.gali_miners set nugs_bonus = nugs_bonus + 2000 where wallet = v_wallet;
  return v_wallet;
end $$;
revoke all on function public.beta_review_reward(bigint) from public, anon, authenticated;

create or replace function public.beta_review(p_username text, p_wallet text, p_platform text, p_build text, p_stars integer, p_tags text[], p_loved text, p_wish text)
 returns bigint language plpgsql security definer set search_path to '' as $function$
declare v_user text := public.beta_clean(p_username, 24); v_id bigint; v_tags text[];
begin
  if v_user is null or length(v_user) < 2 then raise exception 'Add your Gali name first'; end if;
  if p_stars is null or p_stars not between 1 and 5 then raise exception 'Pick 1 to 5 stars'; end if;
  if p_platform not in ('android','desktop','both') then raise exception 'Pick a platform'; end if;
  if public.beta_clean(p_loved, 800) is null and public.beta_clean(p_wish, 800) is null then
    raise exception 'Write a line about what you loved or what we should fix';
  end if;
  select coalesce(array_agg(t), '{}') into v_tags
    from (select left(x, 20) t from unnest(coalesce(p_tags, '{}')) x limit 8) s;
  insert into public.beta_reviews (username, username_norm, wallet, platform, build, stars, tags, loved, wish)
  values (v_user, lower(v_user), public.beta_clean(p_wallet, 60), p_platform, coalesce(public.beta_clean(p_build, 20), ''),
          p_stars, v_tags, public.beta_clean(p_loved, 800), public.beta_clean(p_wish, 800))
  on conflict (username_norm, build) do update set
    username = excluded.username,
    wallet = coalesce(excluded.wallet, public.beta_reviews.wallet),
    platform = excluded.platform, stars = excluded.stars, tags = excluded.tags,
    loved = excluded.loved, wish = excluded.wish
  returning id into v_id;
  perform public.beta_review_reward(v_id);  -- 2,000 NUGS once per tester
  return v_id;
end $function$;

-- reviews already in: pay those that match a tester
select public.beta_review_reward(id) from public.beta_reviews order by id;

-- lets gali.lol/beta tell a reviewer whether their 2,000 NUGS were paid (yes/no only)
create or replace function public.beta_review_rewarded(p_review bigint)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.beta_review_rewards where review_id = p_review)
$$;
grant execute on function public.beta_review_rewarded(bigint) to anon, authenticated;

-- Beta testers = founding miners = registered before 2026-12-05 00:00 UTC. Everyone after is a regular miner.
create or replace function public.beta_tester_count()
returns bigint language sql stable security definer set search_path to 'public' as $$
  select count(*) from public.gali_miners where first_seen < '2026-12-05 00:00+00'
$$;

-- gali.lol/beta check-in: is this an in-game name, how many players use it, is one of them a founding miner. Never takes or returns wallets.
create or replace function public.beta_name_info(p_name text)
returns table(name text, level integer, players integer, founding boolean)
language sql stable security definer set search_path to '' as $$
  with m as (select * from public.gali_miners where lower(btrim(name)) = lower(btrim(p_name)))
  select (select x.name from m x order by x.seen desc nulls last limit 1),
         (select x.level from m x order by x.seen desc nulls last limit 1),
         (select count(*)::int from m),
         exists (select 1 from m where first_seen < '2026-12-05 00:00+00')
$$;
grant execute on function public.beta_name_info(text) to anon, authenticated;
