-- Connect a Discord account to a Gali wallet. The game asks the discord-link function for a short code, the player types
-- /link CODE in Discord, and the bot gives the Miner role (and Founding Miner, for wallets with beta rounds).
-- One Discord account per wallet. Codes are stored hashed, work once and last 10 minutes.

create table if not exists public.discord_link_codes (
  wallet text primary key,                           -- a new code replaces the old one
  code_hash text not null unique,
  expires_at timestamptz not null
);
create table if not exists public.discord_links (
  discord_user_id text primary key,
  wallet text not null unique,
  discord_name text,
  miner text check (miner in ('bot', 'had')),        -- 'bot' = this bot gave the role, 'had' = they already had it
  founding text check (founding in ('bot', 'had')),
  next_try timestamptz not null default now(),
  created_at timestamptz not null default now()
);
-- roles still to take back after an unlink (only roles this bot gave)
create table if not exists public.discord_unlinks (
  discord_user_id text primary key,
  miner boolean not null,
  founding boolean not null,
  next_try timestamptz not null default now()
);
-- wrong codes per Discord user
create table if not exists public.discord_link_tries (discord_user_id text not null, at timestamptz not null default now());
create index if not exists discord_link_tries_user on public.discord_link_tries (discord_user_id, at);

alter table public.discord_link_codes enable row level security;
alter table public.discord_links enable row level security;
alter table public.discord_unlinks enable row level security;
alter table public.discord_link_tries enable row level security;
revoke all on public.discord_link_codes, public.discord_links, public.discord_unlinks, public.discord_link_tries from anon, authenticated;

-- same rule as the nft function: any beta round, or a minted certificate
create or replace function public.discord_is_founding(p_wallet text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from founding_miners f where f.wallet = p_wallet and f.rounds > 0)
      or exists (select 1 from cert_claims c where c.wallet = p_wallet and c.status = 'minted')
$$;

create or replace function public.discord_drop_link(p_user_id text) returns boolean
language plpgsql security definer set search_path = public as $$
declare l discord_links;
begin
  delete from discord_links where discord_user_id = p_user_id returning * into l;
  if l.discord_user_id is null then return false; end if;
  if l.miner = 'bot' or l.founding = 'bot' then
    insert into discord_unlinks (discord_user_id, miner, founding)
    values (p_user_id, coalesce(l.miner = 'bot', false), coalesce(l.founding = 'bot', false))
    on conflict (discord_user_id) do update set miner = discord_unlinks.miner or excluded.miner,
      founding = discord_unlinks.founding or excluded.founding, next_try = now();
  end if;
  return true;
end $$;

-- ---------- called by the discord-link function, for the signed-in wallet ----------
create or replace function public.discord_link_code(p_wallet text, p_hash text) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare v timestamptz := now() + interval '10 minutes';
begin
  if not exists (select 1 from gali_miners where wallet = p_wallet) then raise exception 'Play Gali once first'; end if;
  if exists (select 1 from discord_links where wallet = p_wallet) then raise exception 'Discord is already connected'; end if;
  insert into discord_link_codes values (p_wallet, p_hash, v)
  on conflict (wallet) do update set code_hash = excluded.code_hash, expires_at = excluded.expires_at;
  return v;
end $$;

create or replace function public.discord_link_status(p_wallet text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(discord_name, 'Discord user') from discord_links where wallet = p_wallet
$$;

create or replace function public.discord_unlink_wallet(p_wallet text) returns boolean
language plpgsql security definer set search_path = public as $$
declare v text;
begin
  delete from discord_link_codes where wallet = p_wallet;
  select discord_user_id into v from discord_links where wallet = p_wallet;
  return v is not null and discord_drop_link(v);
end $$;

-- ---------- called by the bot ----------
-- Returns a status, never an error, for a wrong code: an exception would roll back the count of wrong tries.
create or replace function public.discord_link(p_token text, p_user_id text, p_name text, p_code text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_wallet text; v_name text; v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
begin
  perform discord_check(p_token);
  if p_user_id is null or p_user_id !~ '^\d{5,24}$' then return jsonb_build_object('error', 'Bad Discord user'); end if;
  perform pg_advisory_xact_lock(hashtext('discord_link:' || p_user_id));
  if exists (select 1 from discord_links where discord_user_id = p_user_id) then
    return jsonb_build_object('error', 'Your Discord is already connected. Use /unlink first to change it.');
  end if;
  delete from discord_link_tries where at < now() - interval '1 day';
  if (select count(*) from discord_link_tries where discord_user_id = p_user_id and at > now() - interval '10 minutes') >= 5 then
    return jsonb_build_object('error', 'Too many wrong codes. Wait 10 minutes.');
  end if;
  delete from discord_link_codes where code_hash = encode(digest(v_code, 'sha256'), 'hex') and expires_at > now() returning wallet into v_wallet;
  if v_wallet is null then
    insert into discord_link_tries (discord_user_id) values (p_user_id);
    return jsonb_build_object('error', 'That code is wrong or expired. Get a new one in Gali.');
  end if;
  insert into discord_links (discord_user_id, wallet, discord_name) values (p_user_id, v_wallet, left(p_name, 40)) on conflict do nothing;
  if not found then return jsonb_build_object('error', 'That Gali account is already connected to a Discord account.'); end if;
  -- linked again before the old roles were taken back: they are the bot's to manage again
  update discord_links l set miner = case when u.miner then 'bot' end, founding = case when u.founding and discord_is_founding(v_wallet) then 'bot' end
    from discord_unlinks u where u.discord_user_id = p_user_id and l.discord_user_id = p_user_id;
  if discord_is_founding(v_wallet) then delete from discord_unlinks where discord_user_id = p_user_id;
  else
    update discord_unlinks set miner = false where discord_user_id = p_user_id;
    delete from discord_unlinks where discord_user_id = p_user_id and not founding;
  end if;
  select name into v_name from gali_miners where wallet = v_wallet;
  return jsonb_build_object('name', v_name, 'founding', discord_is_founding(v_wallet));
end $$;

create or replace function public.discord_unlink(p_token text, p_user_id text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform discord_check(p_token);
  return discord_drop_link(p_user_id);
end $$;

-- No wallet in here: profiles are shown in public channels.
create or replace function public.discord_profile(p_token text, p_user_id text) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  perform discord_check(p_token);
  return (select jsonb_build_object('name', m.name, 'level', m.level, 'xp', m.xp, 'first_seen', m.first_seen,
      'rank', (select count(*) + 1 from gali_miners o where o.xp > m.xp), 'founding', discord_is_founding(m.wallet))
    from discord_links l join gali_miners m on m.wallet = l.wallet where l.discord_user_id = p_user_id);
end $$;

-- Roles to give ('add') or take back ('remove'). A failed one is tried again later; next_try is moved up front.
create or replace function public.discord_role_work(p_token text, p_user_id text default null)
returns table (discord_user_id text, kind text, miner boolean, founding boolean)
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform discord_check(p_token);
  return query
  with a as (
    select l.discord_user_id u, l.miner is null m, (l.founding is null and discord_is_founding(l.wallet)) f from discord_links l
     where l.next_try <= now() and (p_user_id is null or l.discord_user_id = p_user_id)
       and (l.miner is null or (l.founding is null and discord_is_founding(l.wallet)))
     order by l.next_try limit 5 for update of l skip locked
  ), b as (
    update discord_links l set next_try = now() + interval '15 minutes' from a where l.discord_user_id = a.u returning a.u, a.m, a.f
  ), c as (
    select x.discord_user_id u from discord_unlinks x
     where x.next_try <= now() and (p_user_id is null or x.discord_user_id = p_user_id) order by x.next_try limit 5 for update skip locked
  ), d as (
    update discord_unlinks x set next_try = now() + interval '15 minutes' from c where x.discord_user_id = c.u returning x.discord_user_id u, x.miner m, x.founding f
  )
  select b.u, 'add'::text, b.m, b.f from b union all select d.u, 'remove'::text, d.m, d.f from d;
end $$;

create or replace function public.discord_role_done(p_token text, p_user_id text, p_kind text, p_miner text default null, p_founding text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  perform discord_check(p_token);
  if p_kind = 'remove' then delete from discord_unlinks u where u.discord_user_id = p_user_id;
  else
    update discord_links l set miner = coalesce(l.miner, p_miner), founding = coalesce(l.founding, p_founding), next_try = now()
     where l.discord_user_id = p_user_id;
  end if;
end $$;

revoke execute on function public.discord_is_founding(text), public.discord_drop_link(text), public.discord_link_code(text, text),
  public.discord_link_status(text), public.discord_unlink_wallet(text) from public, anon, authenticated;
grant execute on function public.discord_link_code(text, text), public.discord_link_status(text), public.discord_unlink_wallet(text) to service_role;
revoke execute on function public.discord_link(text, text, text, text), public.discord_unlink(text, text), public.discord_profile(text, text),
  public.discord_role_work(text, text), public.discord_role_done(text, text, text, text, text) from public, authenticated;
grant execute on function public.discord_link(text, text, text, text), public.discord_unlink(text, text), public.discord_profile(text, text),
  public.discord_role_work(text, text), public.discord_role_done(text, text, text, text, text) to anon;
-- Applied 2026-12-02.
