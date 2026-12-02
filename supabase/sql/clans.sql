-- Gali social clans. Run once in the Supabase SQL Editor. Do NOT run again once clan-pool.sql is in: this file's leave, kick
-- and board would replace the pool's versions, which pay SOL back. Run after miner-ranks.sql,
-- ranks-periods.sql, gali-since-join.sql and name-change.sql.
--
-- Social only: no vault, no deposits, no money. A miner at level 10+ makes a clan (name + tag), up to 10 members.
-- The owner invites by Gali name; anyone can apply and the owner approves. Members leave, the owner kicks. When the
-- owner leaves, the longest member takes over; an owner alone deletes the clan.
--
-- Clan ranks: the ORE its members mined in Gali (same source as gali_ore_ranks: gali_miner_days marks minus the
-- join baseline ore_base). This week starts Monday 00:00 UTC. gali_miner_days rows are keyed by day only, so the
-- week's start mark is the last daily mark before that Monday's date.
--
-- Tables are closed (RLS on, nothing granted to anon/authenticated). Only the clan edge function calls these
-- functions, with the service role, always for the signed-in wallet. Errors the player should read are raised with
-- errcode P0001; the function passes those messages on.

/* ---------------- tables ---------------- */
create table if not exists public.gali_clans (
  id bigint generated always as identity primary key,
  name text not null check (name ~ '^[A-Za-z0-9]([A-Za-z0-9 ]{1,14})[A-Za-z0-9]$' and name !~ '  '),
  tag text not null check (tag ~ '^[A-Z0-9]{2,4}$'),
  owner text not null references public.gali_miners (wallet),
  created_at timestamptz not null default now()
);
create unique index if not exists gali_clans_name_uq on public.gali_clans (lower(name));
create unique index if not exists gali_clans_tag_uq on public.gali_clans (upper(tag));

-- one row per player: the primary key makes "one clan per player" hold
create table if not exists public.gali_clan_members (
  wallet text primary key references public.gali_miners (wallet) on delete cascade,
  clan_id bigint not null references public.gali_clans (id) on delete cascade,
  joined_at timestamptz not null default now()
);
create index if not exists gali_clan_members_clan on public.gali_clan_members (clan_id, joined_at);

-- 'invite': the owner asked this wallet to join. 'apply': this wallet asked to join.
create table if not exists public.gali_clan_requests (
  clan_id bigint not null references public.gali_clans (id) on delete cascade,
  wallet text not null references public.gali_miners (wallet) on delete cascade,
  kind text not null check (kind in ('invite', 'apply')),
  created_at timestamptz not null default now(),
  primary key (clan_id, wallet, kind)
);
create index if not exists gali_clan_requests_wallet on public.gali_clan_requests (wallet);

alter table public.gali_clans enable row level security;
alter table public.gali_clan_members enable row level security;
alter table public.gali_clan_requests enable row level security;
revoke all on public.gali_clans from anon, authenticated;
revoke all on public.gali_clan_members from anon, authenticated;
revoke all on public.gali_clan_requests from anon, authenticated;

/* ---------------- helpers ---------------- */
-- Keep in step with app/src/game/clanRules.ts.
create or replace function public.gali_clan_bad_word(p_text text) returns boolean
language sql immutable set search_path = public as $$
  select exists (
    select 1 from unnest(array['nigg', 'n1gg', 'fagg', 'f4gg', 'faggot', 'retard', 'kike', 'chink', 'tranny', 'nazi', 'hitler']) w
    where regexp_replace(lower(coalesce(p_text, '')), '[^a-z0-9]', '', 'g') like '%' || w || '%'
  ) or upper(regexp_replace(coalesce(p_text, ''), '[^A-Za-z0-9]', '', 'g')) in ('KKK', 'FAG', 'NIG', 'NGR', 'SS')
$$;

create or replace function public.gali_clan_fail(p_msg text) returns void
language plpgsql as $$
begin
  raise exception using message = p_msg, errcode = 'P0001';
end $$;

-- ORE each clan member mined in Gali: this week (from Monday 00:00 UTC) and since joining Gali.
create or replace function public.gali_clan_member_ore()
returns table (wallet text, clan_id bigint, week numeric, total numeric)
language sql stable security definer set search_path = public as $$
  with s as (select (date_trunc('week', now() at time zone 'UTC'))::date as d0),
  x as (
    select c.wallet, c.clan_id, m.ore_base,
      (select max(d.ore_close) from gali_miner_days d where d.wallet = c.wallet) as l,
      coalesce(
        (select d.ore_close from gali_miner_days d, s where d.wallet = c.wallet and d.day < s.d0 and d.ore_close is not null order by d.day desc limit 1),
        (select d.ore_open from gali_miner_days d, s where d.wallet = c.wallet and d.day >= s.d0 and d.ore_open is not null order by d.day limit 1)
      ) as wk
    from gali_clan_members c join gali_miners m on m.wallet = c.wallet
  )
  select x.wallet, x.clan_id,
    -- no join baseline yet: nothing counted (same rule as gali_ore_ranks)
    case when x.ore_base is null then 0 else round(greatest(coalesce(x.l - greatest(x.ore_base, coalesce(x.wk, x.ore_base)), 0), 0), 6) end,
    case when x.ore_base is null then 0 else round(greatest(coalesce(x.l - x.ore_base, 0), 0), 6) end
  from x
$$;

-- Every clan with its members, ORE and rank for 'week' or 'all'.
create or replace function public.gali_clan_board(p_period text)
returns table (id bigint, name text, tag text, members int, ore numeric, rank int)
language sql stable security definer set search_path = public as $$
  with o as (
    select clan_id, count(*)::int as n,
      sum(case when p_period = 'week' then week else total end) as ore
    from gali_clan_member_ore() group by clan_id
  )
  select c.id, c.name, c.tag, coalesce(o.n, 0), coalesce(o.ore, 0),
    (row_number() over (order by coalesce(o.ore, 0) desc, c.created_at, c.id))::int
  from gali_clans c left join o on o.clan_id = c.id
$$;

-- Put a wallet in a clan (invite accepted or application approved). Caller holds the clan row lock.
create or replace function public.gali_clan_join(p_clan bigint, p_wallet text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from gali_clan_members where wallet = p_wallet) then
    perform gali_clan_fail('That player is already in a clan.');
  end if;
  if (select count(*) from gali_clan_members where clan_id = p_clan) >= 10 then
    perform gali_clan_fail('The clan is full (10 members).');
  end if;
  insert into gali_clan_members (wallet, clan_id) values (p_wallet, p_clan);
  delete from gali_clan_requests where wallet = p_wallet;
end $$;

/* ---------------- actions (all for the signed-in wallet) ---------------- */
create or replace function public.gali_clan_create(p_wallet text, p_name text, p_tag text)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_tag text := upper(btrim(coalesce(p_tag, '')));
  v_level int;
  v_id bigint;
begin
  select level into v_level from gali_miners where wallet = p_wallet;
  if v_level is null then perform gali_clan_fail('Play a round first.'); end if;
  if v_level < 10 then perform gali_clan_fail('Reach level 10 to make a clan.'); end if;
  if exists (select 1 from gali_clan_members where wallet = p_wallet) then perform gali_clan_fail('Leave your clan first.'); end if;
  if v_name !~ '^[A-Za-z0-9 ]{3,16}$' then perform gali_clan_fail('Name: 3-16 letters, numbers or spaces.'); end if;
  if v_tag !~ '^[A-Z0-9]{2,4}$' then perform gali_clan_fail('Tag: 2-4 letters or numbers.'); end if;
  if gali_clan_bad_word(v_name) or gali_clan_bad_word(v_tag) then perform gali_clan_fail('Pick another name or tag.'); end if;
  begin
    insert into gali_clans (name, tag, owner) values (v_name, v_tag, p_wallet) returning id into v_id;
  exception when unique_violation then
    perform gali_clan_fail('That name or tag is taken.');
  end;
  insert into gali_clan_members (wallet, clan_id) values (p_wallet, v_id);
  delete from gali_clan_requests where wallet = p_wallet;
  return v_id;
end $$;

create or replace function public.gali_clan_invite(p_owner text, p_name text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_clan bigint;
  v_to text;
begin
  select id into v_clan from gali_clans where owner = p_owner for update;
  if v_clan is null then perform gali_clan_fail('Only the clan owner can invite.'); end if;
  select wallet into v_to from gali_miners where name <> '' and lower(name) = lower(btrim(coalesce(p_name, ''))) limit 1;
  if v_to is null then perform gali_clan_fail('No player with that name.'); end if;
  if exists (select 1 from gali_clan_members where wallet = v_to) then perform gali_clan_fail('That player is already in a clan.'); end if;
  if (select count(*) from gali_clan_members where clan_id = v_clan) >= 10 then perform gali_clan_fail('The clan is full (10 members).'); end if;
  if (select count(*) from gali_clan_requests where clan_id = v_clan and kind = 'invite') >= 20 then
    perform gali_clan_fail('Too many open invites.');
  end if;
  -- they already applied: inviting them means yes
  if exists (select 1 from gali_clan_requests where clan_id = v_clan and wallet = v_to and kind = 'apply') then
    perform gali_clan_join(v_clan, v_to);
    return;
  end if;
  insert into gali_clan_requests (clan_id, wallet, kind) values (v_clan, v_to, 'invite') on conflict do nothing;
end $$;

create or replace function public.gali_clan_apply(p_wallet text, p_clan bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform 1 from gali_clans where id = p_clan for update;
  if not found then perform gali_clan_fail('That clan is gone.'); end if;
  if exists (select 1 from gali_clan_members where wallet = p_wallet) then perform gali_clan_fail('Leave your clan first.'); end if;
  if (select count(*) from gali_clan_members where clan_id = p_clan) >= 10 then perform gali_clan_fail('The clan is full (10 members).'); end if;
  -- they were invited: applying means yes
  if exists (select 1 from gali_clan_requests where clan_id = p_clan and wallet = p_wallet and kind = 'invite') then
    perform gali_clan_join(p_clan, p_wallet);
    return;
  end if;
  if (select count(*) from gali_clan_requests where wallet = p_wallet and kind = 'apply') >= 5 then
    perform gali_clan_fail('You can wait on 5 clans at once.');
  end if;
  insert into gali_clan_requests (clan_id, wallet, kind) values (p_clan, p_wallet, 'apply') on conflict do nothing;
end $$;

-- Withdraw an application.
create or replace function public.gali_clan_unapply(p_wallet text, p_clan bigint)
returns void language sql security definer set search_path = public as $$
  delete from gali_clan_requests where clan_id = p_clan and wallet = p_wallet and kind = 'apply'
$$;

-- Accept or decline an invite sent to this wallet.
create or replace function public.gali_clan_answer(p_wallet text, p_clan bigint, p_yes boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform 1 from gali_clans where id = p_clan for update;
  if not exists (select 1 from gali_clan_requests where clan_id = p_clan and wallet = p_wallet and kind = 'invite') then
    perform gali_clan_fail('That invite is gone.');
  end if;
  if coalesce(p_yes, false) then
    perform gali_clan_join(p_clan, p_wallet);
  else
    delete from gali_clan_requests where clan_id = p_clan and wallet = p_wallet and kind = 'invite';
  end if;
end $$;

-- The owner approves or rejects an application. Also cancels an open invite (p_yes false).
create or replace function public.gali_clan_review(p_owner text, p_wallet text, p_yes boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_clan bigint;
begin
  select id into v_clan from gali_clans where owner = p_owner for update;
  if v_clan is null then perform gali_clan_fail('Only the clan owner can do that.'); end if;
  if coalesce(p_yes, false) then
    if not exists (select 1 from gali_clan_requests where clan_id = v_clan and wallet = p_wallet and kind = 'apply') then
      perform gali_clan_fail('That request is gone.');
    end if;
    perform gali_clan_join(v_clan, p_wallet);
  else
    delete from gali_clan_requests where clan_id = v_clan and wallet = p_wallet;
  end if;
end $$;

create or replace function public.gali_clan_leave(p_wallet text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_clan bigint;
  v_owner text;
  v_next text;
begin
  select clan_id into v_clan from gali_clan_members where wallet = p_wallet;
  if v_clan is null then perform gali_clan_fail('You are not in a clan.'); end if;
  select owner into v_owner from gali_clans where id = v_clan for update;
  if v_owner = p_wallet then
    select wallet into v_next from gali_clan_members
      where clan_id = v_clan and wallet <> p_wallet order by joined_at, wallet limit 1;
    if v_next is null then
      delete from gali_clans where id = v_clan; -- members and requests go with it
      return;
    end if;
    update gali_clans set owner = v_next where id = v_clan;
  end if;
  delete from gali_clan_members where wallet = p_wallet;
end $$;

create or replace function public.gali_clan_kick(p_owner text, p_wallet text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_clan bigint;
begin
  select id into v_clan from gali_clans where owner = p_owner for update;
  if v_clan is null then perform gali_clan_fail('Only the clan owner can kick.'); end if;
  if p_wallet = p_owner then perform gali_clan_fail('Use Leave instead.'); end if;
  delete from gali_clan_members where wallet = p_wallet and clan_id = v_clan;
  if not found then perform gali_clan_fail('That player is not in your clan.'); end if;
end $$;

/* ---------------- reads ---------------- */
-- Clan list for the board: by rank for the period, optional name/tag search.
create or replace function public.gali_clan_list(p_period text, p_search text, p_limit int default 50)
returns table (id bigint, name text, tag text, members int, ore numeric, rank int)
language sql stable security definer set search_path = public as $$
  select b.id, b.name, b.tag, b.members, b.ore, b.rank
  from gali_clan_board(case when p_period = 'week' then 'week' else 'all' end) b
  where coalesce(btrim(p_search), '') = ''
     or position(lower(btrim(p_search)) in lower(b.name)) > 0
     or upper(b.tag) = upper(btrim(p_search))
  order by b.rank
  limit least(greatest(coalesce(p_limit, 50), 1), 100)
$$;

-- Everything the clan page needs for this wallet.
create or replace function public.gali_clan_view(p_wallet text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_clan bigint;
  v_owner text;
  v_out jsonb;
begin
  select m.clan_id, c.owner into v_clan, v_owner from gali_clan_members m join gali_clans c on c.id = m.clan_id where m.wallet = p_wallet;
  v_out := jsonb_build_object(
    'level', (select level from gali_miners where wallet = p_wallet),
    'invites', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'tag', c.tag) order by r.created_at desc)
      from gali_clan_requests r join gali_clans c on c.id = r.clan_id where r.wallet = p_wallet and r.kind = 'invite'), '[]'::jsonb),
    'applied', coalesce((
      select jsonb_agg(r.clan_id) from gali_clan_requests r where r.wallet = p_wallet and r.kind = 'apply'), '[]'::jsonb)
  );
  if v_clan is null then return v_out; end if;
  v_out := v_out || jsonb_build_object(
    'clan', (
      select jsonb_build_object('id', c.id, 'name', c.name, 'tag', c.tag, 'owner', c.owner = p_wallet,
        'rankWeek', (select b.rank from gali_clan_board('week') b where b.id = c.id),
        'rankAll', (select b.rank from gali_clan_board('all') b where b.id = c.id))
      from gali_clans c where c.id = v_clan),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object('wallet', o.wallet, 'name', m.name, 'level', m.level, 'owner', o.wallet = v_owner,
        'me', o.wallet = p_wallet, 'week', o.week, 'total', o.total) order by o.total desc, cm.joined_at)
      from gali_clan_member_ore() o join gali_miners m on m.wallet = o.wallet join gali_clan_members cm on cm.wallet = o.wallet
      where o.clan_id = v_clan), '[]'::jsonb)
  );
  if v_owner = p_wallet then
    v_out := v_out || jsonb_build_object(
      'requests', coalesce((
        select jsonb_agg(jsonb_build_object('wallet', r.wallet, 'name', m.name, 'level', m.level, 'kind', r.kind) order by r.created_at)
        from gali_clan_requests r join gali_miners m on m.wallet = r.wallet where r.clan_id = v_clan), '[]'::jsonb));
  end if;
  return v_out;
end $$;

/* ---------------- access: service role only ---------------- */
revoke all on function public.gali_clan_bad_word(text) from public, anon, authenticated;
grant execute on function public.gali_clan_bad_word(text) to service_role;
revoke all on function public.gali_clan_fail(text) from public, anon, authenticated;
grant execute on function public.gali_clan_fail(text) to service_role;
revoke all on function public.gali_clan_member_ore() from public, anon, authenticated;
grant execute on function public.gali_clan_member_ore() to service_role;
revoke all on function public.gali_clan_board(text) from public, anon, authenticated;
grant execute on function public.gali_clan_board(text) to service_role;
revoke all on function public.gali_clan_join(bigint, text) from public, anon, authenticated;
grant execute on function public.gali_clan_join(bigint, text) to service_role;
revoke all on function public.gali_clan_create(text, text, text) from public, anon, authenticated;
grant execute on function public.gali_clan_create(text, text, text) to service_role;
revoke all on function public.gali_clan_invite(text, text) from public, anon, authenticated;
grant execute on function public.gali_clan_invite(text, text) to service_role;
revoke all on function public.gali_clan_apply(text, bigint) from public, anon, authenticated;
grant execute on function public.gali_clan_apply(text, bigint) to service_role;
revoke all on function public.gali_clan_unapply(text, bigint) from public, anon, authenticated;
grant execute on function public.gali_clan_unapply(text, bigint) to service_role;
revoke all on function public.gali_clan_answer(text, bigint, boolean) from public, anon, authenticated;
grant execute on function public.gali_clan_answer(text, bigint, boolean) to service_role;
revoke all on function public.gali_clan_review(text, text, boolean) from public, anon, authenticated;
grant execute on function public.gali_clan_review(text, text, boolean) to service_role;
revoke all on function public.gali_clan_leave(text) from public, anon, authenticated;
grant execute on function public.gali_clan_leave(text) to service_role;
revoke all on function public.gali_clan_kick(text, text) from public, anon, authenticated;
grant execute on function public.gali_clan_kick(text, text) to service_role;
revoke all on function public.gali_clan_list(text, text, int) from public, anon, authenticated;
grant execute on function public.gali_clan_list(text, text, int) to service_role;
revoke all on function public.gali_clan_view(text) from public, anon, authenticated;
grant execute on function public.gali_clan_view(text) to service_role;
