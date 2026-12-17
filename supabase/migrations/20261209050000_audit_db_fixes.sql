-- Security audit 9 Dec 2026: database fixes.

-- beta_review: the name is not proven, so a review is never overwritten (someone else could replace a player's review)
create or replace function public.beta_review(p_username text, p_wallet text, p_platform text, p_build text, p_stars integer, p_tags text[], p_loved text, p_wish text)
 returns bigint language plpgsql security definer set search_path to ''
as $function$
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
  on conflict (username_norm, build) do nothing
  returning id into v_id;
  if v_id is null then raise exception 'This name already reviewed this build'; end if;
  perform public.beta_review_reward(v_id);
  return v_id;
end $function$;

-- beta_me_too: at most 30 new "me too"s per bug per hour, so a script can't push a bug up the list
create or replace function public.beta_me_too(p_bug bigint, p_username text)
 returns integer language plpgsql security definer set search_path to ''
as $function$
declare v_user text := lower(public.beta_clean(p_username, 24)); v_n int;
begin
  if v_user is null or length(v_user) < 2 then raise exception 'Add your Gali name first'; end if;
  if (select count(*) from public.beta_bug_metoo where bug_id = p_bug and created_at > now() - interval '1 hour') < 30 then
    insert into public.beta_bug_metoo (bug_id, username_norm) values (p_bug, v_user) on conflict do nothing;
    if found then update public.beta_bugs set me_too = me_too + 1 where id = p_bug; end if;
  end if;
  select me_too into v_n from public.beta_bugs where id = p_bug;
  return v_n;
end $function$;

-- join_waitlist: the same answer for a new and an existing email, so nobody can test whether an email is on the list
create or replace function public.join_waitlist(p_email text, p_x_handle text, p_mined_before boolean, p_protocols text default null, p_ref text default null, p_source text default null)
 returns json language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_email  text := lower(btrim(coalesce(p_email, '')));
  v_handle text := lower(regexp_replace(btrim(coalesce(p_x_handle, '')), '^@+', ''));
  v_ref    text := nullif(lower(regexp_replace(coalesce(p_ref, ''), '[^A-Za-z0-9_]', '', 'g')), '');
begin
  if length(v_email) > 254 or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' then raise exception 'invalid_email'; end if;
  if v_handle !~ '^[a-z0-9_]{1,15}$' then raise exception 'invalid_handle'; end if;
  if p_mined_before is null then raise exception 'invalid_mined'; end if;
  if v_ref = v_handle then v_ref := null; end if;
  insert into public.waitlist (email, email_norm, x_handle, mined_before, protocols, referred_by, source)
  values (btrim(p_email), v_email, v_handle, p_mined_before,
    case when p_mined_before then left(nullif(btrim(p_protocols), ''), 200) end,
    left(v_ref, 15), left(nullif(btrim(p_source), ''), 60))
  on conflict (email_norm) do nothing;
  return json_build_object('position', (select count(*) from public.waitlist), 'handle', v_handle);
end;
$function$;

-- gali_miners: players can read only the public columns (no NUGS, referrals or country)
revoke select on public.gali_miners from anon, authenticated;
grant select (wallet, name, level, xp, points, first_seen, seen, ore_base, sol_in_base, sol_back_base) on public.gali_miners to anon, authenticated;

-- another wallet's bot settings are private (AI mining is off; the app reads it only for its own wallet)
revoke execute on function public.gali_bot_settings_of(text) from anon, authenticated, public;

-- pg_net: the queued requests carry the cron secret; players never need this schema
revoke all on all tables in schema net from anon, authenticated;
revoke execute on all functions in schema net from anon, authenticated;
revoke usage on schema net from anon, authenticated;

-- tables with RLS and no policy: players were already blocked; drop the leftover grants too
revoke all on public.gali_autopilot_prefs, public.gali_ore_rate, public.gali_tv_admins, public.gali_uni_tip_votes,
  public.board_votes, public.board_posts, public.board_replies, public.bugfix_worker, public.gali_ore_wallets,
  public.gali_ore_state, public.gali_mining_events, public.gali_round_ore from anon, authenticated;
