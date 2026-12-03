-- Gali Tester Cup: a 16-player knockout in Fight Club. Applied 2026-11-23 as migration tester_cup.
--
-- Sign-up: in the game (play function, actions cup / cupjoin / cupleave), with the player's X handle. The first 16
-- by sign-up time play; later ones are alternates. Hosts seed it from the admin page (team function, cup-* actions):
-- seeds go by Fight Club rating, then sign-up time; 1v16, 8v9, 5v12, 4v13, 6v11, 3v14, 7v10, 2v15.
-- Results: each cup match has its own private room code. A Fight Club match between exactly those two wallets,
-- agreed by both (fc_results, see fightclub.sql), counts automatically: round of 16 and quarterfinals best of 1,
-- semifinals and final best of 3. Hosts can set a winner by hand (a no-show, a disconnect).
-- Public view: gali.lol/event reads cup_public() with the public key. It shows names and X handles, never wallets.

create table if not exists public.cup_events (
  id text primary key check (id ~ '^[a-z0-9-]{3,40}$'),
  title text not null,
  blurb text not null default '',
  starts_at timestamptz,
  status text not null default 'signup' check (status in ('signup', 'live', 'done')),
  size int not null default 16 check (size in (4, 8, 16, 32)),
  prize text not null default '',
  champion text,
  created_at timestamptz not null default now()
);
create table if not exists public.cup_entries (
  event text not null references public.cup_events (id) on delete cascade,
  wallet text not null check (char_length(wallet) between 32 and 44),
  x_handle text not null check (x_handle ~ '^[A-Za-z0-9_]{1,15}$'),
  joined_at timestamptz not null default now(),
  seed int,
  primary key (event, wallet)
);
create unique index if not exists cup_entries_x on public.cup_entries (event, lower(x_handle));
create table if not exists public.cup_matches (
  event text not null references public.cup_events (id) on delete cascade,
  round int not null check (round between 1 and 5),
  slot int not null check (slot >= 0),
  a text,
  b text,
  a_wins int not null default 0,
  b_wins int not null default 0,
  winner text,
  decided_at timestamptz,
  decided_by text,
  primary key (event, round, slot)
);
alter table public.cup_events enable row level security;
alter table public.cup_entries enable row level security;
alter table public.cup_matches enable row level security;
revoke all on public.cup_events, public.cup_entries, public.cup_matches from anon, authenticated;

/** Rounds in a cup of this size (16 -> 4). */
create or replace function public.cup_rounds(p_size int) returns int language sql immutable set search_path = public, pg_temp as $$
  select (ln(p_size) / ln(2))::int
$$;
/** Wins a match needs: the last two rounds (semifinals and final) are best of 3, earlier ones best of 1. */
create or replace function public.cup_need(p_round int, p_size int) returns int language sql immutable set search_path = public, pg_temp as $$
  select case when p_round >= public.cup_rounds(p_size) - 1 then 2 else 1 end
$$;
/** The private Fight Club room for a cup match: 4 letters from the same alphabet as the game (no I or O). */
create or replace function public.cup_room(p_event text, p_round int, p_slot int) returns text language sql immutable set search_path = public, pg_temp as $$
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ', 1 + (get_byte(decode(md5('gali-cup:' || p_event || ':' || p_round || ':' || p_slot), 'hex'), i) % 24), 1), '' order by i)
  from generate_series(0, 3) i
$$;

/** Put a decided match's winner into the next round; the final's winner is the champion. */
create or replace function public.cup_advance(p_event text, p_round int, p_slot int) returns void
 language plpgsql security definer set search_path = public as $$
declare w text; sz int; nr int; ns int;
begin
  select winner into w from cup_matches where event = p_event and round = p_round and slot = p_slot;
  select size into sz from cup_events where id = p_event;
  if w is null then return; end if;
  if p_round >= cup_rounds(sz) then
    update cup_events set champion = w, status = 'done' where id = p_event;
    return;
  end if;
  nr := p_round + 1; ns := p_slot / 2;
  insert into cup_matches (event, round, slot) values (p_event, nr, ns) on conflict do nothing;
  if p_slot % 2 = 0 then update cup_matches set a = w where event = p_event and round = nr and slot = ns;
  else update cup_matches set b = w where event = p_event and round = nr and slot = ns; end if;
end $$;

/** Sign up (or change your X handle). 'ok', 'closed', 'taken' (that X handle is someone else's) or 'bad'. */
create or replace function public.cup_join(p_event text, p_wallet text, p_x text) returns text
 language plpgsql security definer set search_path = public as $$
declare st text; x text := regexp_replace(coalesce(p_x, ''), '^@', '');
begin
  if x !~ '^[A-Za-z0-9_]{1,15}$' then return 'bad'; end if;
  select status into st from cup_events where id = p_event;
  if st is distinct from 'signup' then return 'closed'; end if;
  if exists (select 1 from cup_entries where event = p_event and lower(x_handle) = lower(x) and wallet <> p_wallet) then return 'taken'; end if;
  insert into cup_entries (event, wallet, x_handle) values (p_event, p_wallet, x)
  on conflict (event, wallet) do update set x_handle = excluded.x_handle;
  return 'ok';
end $$;
create or replace function public.cup_leave(p_event text, p_wallet text) returns text
 language plpgsql security definer set search_path = public as $$
begin
  if (select status from cup_events where id = p_event) is distinct from 'signup' then return 'closed'; end if;
  delete from cup_entries where event = p_event and wallet = p_wallet;
  return 'ok';
end $$;

/** Close sign-ups and draw the bracket (hosts only, through the team function). Empty spots are byes. */
create or replace function public.cup_seed(p_event text) returns text
 language plpgsql security definer set search_path = public as $$
declare sz int; st text; order16 int[] := array[1,16,8,9,5,12,4,13,6,11,3,14,7,10,2,15]; order8 int[] := array[1,8,4,5,3,6,2,7];
  order4 int[] := array[1,4,2,3]; ord int[]; seeds text[]; i int; va text; vb text;
begin
  select size, status into sz, st from cup_events where id = p_event;
  if st is null then return 'missing'; end if;
  if st <> 'signup' then return 'started'; end if;
  if (select count(*) from cup_entries where event = p_event) < 2 then return 'few'; end if;
  -- the first `size` by sign-up time play; seed them by Fight Club rating, then sign-up time
  update cup_entries set seed = null where event = p_event;
  with players as (select e.wallet, e.joined_at from cup_entries e where e.event = p_event order by e.joined_at limit sz),
  ranked as (select p.wallet, row_number() over (order by coalesce(r.rating, 1000) desc, p.joined_at) as s from players p left join fc_ratings r on r.wallet = p.wallet)
  update cup_entries e set seed = ranked.s from ranked where e.event = p_event and e.wallet = ranked.wallet;
  select array_agg(wallet order by seed) into seeds from cup_entries where event = p_event and seed is not null;
  ord := case sz when 16 then order16 when 8 then order8 when 4 then order4 else order16 end;
  delete from cup_matches where event = p_event;
  for i in 0 .. sz / 2 - 1 loop
    va := seeds[ord[i * 2 + 1]]; vb := seeds[ord[i * 2 + 2]];
    insert into cup_matches (event, round, slot, a, b) values (p_event, 1, i, va, vb);
    if va is null or vb is null then -- a bye: the one player goes through
      update cup_matches set winner = coalesce(va, vb), decided_at = now(), decided_by = 'bye' where event = p_event and round = 1 and slot = i;
      perform cup_advance(p_event, 1, i);
    end if;
  end loop;
  update cup_events set status = 'live' where id = p_event;
  return 'ok';
end $$;

/** A host sets (or corrects) a match's winner. Later rounds that winner already reached are cleared again. */
create or replace function public.cup_set_winner(p_event text, p_round int, p_slot int, p_winner text, p_by text) returns text
 language plpgsql security definer set search_path = public as $$
declare m cup_matches;
begin
  select * into m from cup_matches where event = p_event and round = p_round and slot = p_slot;
  if m is null then return 'missing'; end if;
  if p_winner is not null and p_winner not in (coalesce(m.a, ''), coalesce(m.b, '')) then return 'not-in-match'; end if;
  update cup_matches set winner = p_winner, decided_at = case when p_winner is null then null else now() end, decided_by = p_by
  where event = p_event and round = p_round and slot = p_slot;
  -- clear the next match's spot if this changed
  if p_round < cup_rounds((select size from cup_events where id = p_event)) then
    if p_slot % 2 = 0 then update cup_matches set a = null, a_wins = 0, b_wins = 0 where event = p_event and round = p_round + 1 and slot = p_slot / 2 and winner is null;
    else update cup_matches set b = null, a_wins = 0, b_wins = 0 where event = p_event and round = p_round + 1 and slot = p_slot / 2 and winner is null; end if;
  else
    update cup_events set champion = null, status = 'live' where id = p_event;
  end if;
  if p_winner is not null then perform cup_advance(p_event, p_round, p_slot); end if;
  return 'ok';
end $$;

/** Fight Club result -> cup: a match agreed by exactly the two players of an open cup match adds a game win. */
create or replace function public.cup_on_fight() returns trigger
 language plpgsql security definer set search_path = public as $$
declare pl text[]; m record; need int;
begin
  if new.place <> 1 then return new; end if;
  select players into pl from fc_matches where mid = new.mid;
  if pl is null or array_length(pl, 1) <> 2 then return new; end if;
  for m in
    select cm.*, ce.size from cup_matches cm join cup_events ce on ce.id = cm.event
    where ce.status = 'live' and cm.winner is null and cm.a is not null and cm.b is not null
      and ((cm.a = pl[1] and cm.b = pl[2]) or (cm.a = pl[2] and cm.b = pl[1]))
  loop
    need := cup_need(m.round, m.size);
    if new.wallet = m.a then update cup_matches set a_wins = a_wins + 1 where event = m.event and round = m.round and slot = m.slot;
    elsif new.wallet = m.b then update cup_matches set b_wins = b_wins + 1 where event = m.event and round = m.round and slot = m.slot;
    end if;
    update cup_matches set winner = case when a_wins >= need then a when b_wins >= need then b end,
      decided_at = now(), decided_by = 'fightclub'
    where event = m.event and round = m.round and slot = m.slot and (a_wins >= need or b_wins >= need) and winner is null;
    if found then perform cup_advance(m.event, m.round, m.slot); end if;
  end loop;
  return new;
end $$;
drop trigger if exists cup_on_fight on public.fc_results;
create trigger cup_on_fight after insert on public.fc_results for each row execute function public.cup_on_fight();

/** What gali.lol/event shows: names and X handles, never wallets. */
create or replace function public.cup_public(p_event text default null) returns json
 language sql stable security definer set search_path = public as $$
  with ev as (select * from cup_events where id = coalesce(p_event, (select id from cup_events order by created_at desc limit 1))),
  who as (
    select e.wallet, e.x_handle, e.seed, e.joined_at, coalesce(nullif(m.name, ''), e.x_handle) as name,
      row_number() over (order by e.joined_at) as n
    from cup_entries e join ev on ev.id = e.event left join gali_miners m on m.wallet = e.wallet
  )
  select json_build_object(
    'id', ev.id, 'title', ev.title, 'blurb', ev.blurb, 'starts_at', ev.starts_at, 'status', ev.status, 'size', ev.size, 'prize', ev.prize,
    'rounds', cup_rounds(ev.size),
    'champion', (select json_build_object('name', name, 'x', x_handle) from who where wallet = ev.champion),
    'count', (select count(*) from who),
    'players', (select coalesce(json_agg(json_build_object('name', name, 'x', x_handle, 'seed', seed, 'alt', n > ev.size) order by n), '[]') from who),
    'matches', (select coalesce(json_agg(json_build_object('round', cm.round, 'slot', cm.slot,
        'a', (select json_build_object('name', name, 'x', x_handle, 'seed', seed) from who where wallet = cm.a),
        'b', (select json_build_object('name', name, 'x', x_handle, 'seed', seed) from who where wallet = cm.b),
        'a_wins', cm.a_wins, 'b_wins', cm.b_wins, 'need', cup_need(cm.round, ev.size),
        'winner', case when cm.winner is null then null when cm.winner = cm.a then 'a' else 'b' end, 'bye', cm.decided_by = 'bye')
      order by cm.round, cm.slot), '[]') from cup_matches cm where cm.event = ev.id)
  ) from ev
$$;
grant execute on function public.cup_public(text) to anon, authenticated;

/** One player's view in the game: their entry, place in line and current match (with its room). */
create or replace function public.cup_me(p_wallet text, p_event text default null) returns json
 language sql stable security definer set search_path = public as $$
  with ev as (select * from cup_events where id = coalesce(p_event, (select id from cup_events order by created_at desc limit 1))),
  me as (select e.*, (select count(*) from cup_entries x where x.event = e.event and x.joined_at <= e.joined_at) as n from cup_entries e join ev on ev.id = e.event where e.wallet = p_wallet),
  cur as (select cm.* from cup_matches cm join ev on ev.id = cm.event where cm.winner is null and (cm.a = p_wallet or cm.b = p_wallet) order by cm.round limit 1),
  opp as (select coalesce(nullif(m.name, ''), e.x_handle) as name, e.x_handle from cur
          join cup_entries e on e.event = cur.event and e.wallet = case when cur.a = p_wallet then cur.b else cur.a end
          left join gali_miners m on m.wallet = e.wallet)
  select json_build_object(
    'id', ev.id, 'title', ev.title, 'status', ev.status, 'starts_at', ev.starts_at, 'size', ev.size, 'prize', ev.prize,
    'count', (select count(*) from cup_entries where event = ev.id),
    'joined', exists (select 1 from me), 'x', (select x_handle from me), 'place', (select n from me),
    'out', ev.status <> 'signup' and exists (select 1 from me) and not exists (select 1 from cur) and coalesce(ev.champion, '') <> p_wallet,
    'champion', ev.champion = p_wallet,
    'match', (select json_build_object('round', cur.round, 'rounds', cup_rounds(ev.size), 'need', cup_need(cur.round, ev.size),
        'room', cup_room(cur.event, cur.round, cur.slot), 'ready', cur.a is not null and cur.b is not null,
        'me', case when cur.a = p_wallet then cur.a_wins else cur.b_wins end, 'them', case when cur.a = p_wallet then cur.b_wins else cur.a_wins end,
        'opponent', (select json_build_object('name', name, 'x', x_handle) from opp)) from cur)
  ) from ev
$$;
revoke execute on function public.cup_me(text, text), public.cup_join(text, text, text), public.cup_leave(text, text),
  public.cup_seed(text), public.cup_set_winner(text, int, int, text, text), public.cup_advance(text, int, int) from public, anon, authenticated;

insert into public.cup_events (id, title, blurb, prize)
values ('tester-cup-1', 'Gali Tester Cup', 'A 16-player Fight Club knockout for Gali testers. Win your matches, take the championship belt, and get your name on the first Gali title.', 'Championship belt NFT')
on conflict (id) do nothing;

/** Every match's room code, for hosts (team function cup-get). */
create or replace function public.cup_rooms(p_event text) returns json
 language sql stable security definer set search_path = public as $$
  select coalesce(json_object_agg(round || '.' || slot, cup_room(event, round, slot)), '{}') from cup_matches where event = p_event
$$;
revoke execute on function public.cup_rooms(text) from public, anon, authenticated;
