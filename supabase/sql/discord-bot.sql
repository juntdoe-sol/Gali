-- Gali Discord bot (Cloudflare Worker deploy/gali-discord).
-- Bug reports from /bug land in beta_bugs with source = 'discord', so the team sees them in the admin Bugs tab.
-- The bot calls these functions with the anon key plus its own token; only sha256(token) is stored here.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.discord_bot (
  id int primary key default 1 check (id = 1),
  token_hash text not null,
  state jsonb not null default '{}'::jsonb,       -- cursors: last welcome message id, last announced build
  updated_at timestamptz not null default now()
);
alter table public.discord_bot enable row level security;
revoke all on public.discord_bot from anon, authenticated;

-- Which Discord user filed a bug, and what they were last told about it.
create table if not exists public.discord_bug_links (
  bug_id bigint primary key references public.beta_bugs(id) on delete cascade,
  discord_user_id text not null,
  discord_name text,
  seen_status text not null default 'new',
  seen_note text,
  seen_fixed_in text,
  created_at timestamptz not null default now()
);
create index if not exists discord_bug_links_user on public.discord_bug_links (discord_user_id);
alter table public.discord_bug_links enable row level security;
revoke all on public.discord_bug_links from anon, authenticated;

create table if not exists public.discord_me_too (
  bug_id bigint references public.beta_bugs(id) on delete cascade,
  discord_user_id text not null,
  primary key (bug_id, discord_user_id)
);
alter table public.discord_me_too enable row level security;
revoke all on public.discord_me_too from anon, authenticated;

-- Posts written in admin (Game > Discord). post_at in the future = an event reminder.
create table if not exists public.discord_posts (
  id bigserial primary key,
  channel text not null default 'announce' check (channel in ('announce', 'events')),
  text text not null check (length(text) between 1 and 1800),
  ping boolean not null default false,               -- ping @everyone
  post_at timestamptz not null default now(),
  posted_at timestamptz,
  error text,
  created_by text,
  created_at timestamptz not null default now()
);
alter table public.discord_posts enable row level security;
revoke all on public.discord_posts from anon, authenticated;

create or replace function public.discord_check(p_token text) returns void
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  if not exists (select 1 from discord_bot b where b.token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')) then
    raise exception 'not the bot';
  end if;
end $$;
revoke execute on function public.discord_check(text) from public, anon, authenticated;

-- /bug: the beta board's own checks and limits, plus 10 a day per Discord user.
create or replace function public.discord_report_bug(p_token text, p_user_id text, p_name text, p_platform text,
  p_area text, p_severity text, p_title text, p_details text)
returns bigint language plpgsql security definer set search_path = public, extensions as $$
declare v_id bigint; v_uid text := beta_clean(p_user_id, 24);
begin
  perform discord_check(p_token);
  if v_uid is null or v_uid !~ '^\d{5,24}$' then raise exception 'Bad Discord user'; end if;
  if (select count(*) from discord_bug_links l where l.discord_user_id = v_uid and l.created_at > now() - interval '1 day') >= 10 then
    raise exception 'That is 10 reports today. Come back tomorrow';
  end if;
  v_id := beta_report_bug(coalesce(beta_clean(p_name, 24), 'discord user'), null, p_platform, 'Discord', p_area, p_severity, p_title, p_details, null, null);
  update beta_bugs set source = 'discord' where id = v_id;
  insert into discord_bug_links (bug_id, discord_user_id, discord_name) values (v_id, v_uid, beta_clean(p_name, 40));
  return v_id;
end $$;

-- "Me too" button under a bug posted in #bugs. Returns the new count.
create or replace function public.discord_me_too(p_token text, p_bug bigint, p_user_id text)
returns int language plpgsql security definer set search_path = public, extensions as $$
declare v int;
begin
  perform discord_check(p_token);
  insert into discord_me_too values (p_bug, p_user_id) on conflict do nothing;
  if found then update beta_bugs set me_too = coalesce(me_too, 0) + 1 where id = p_bug; end if;
  select coalesce(me_too, 0) into v from beta_bugs where id = p_bug;
  return v;
end $$;

-- /mybugs
create or replace function public.discord_my_bugs(p_token text, p_user_id text)
returns table (id bigint, title text, status text, fixed_in text, team_note text, created_at timestamptz)
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform discord_check(p_token);
  return query select b.id, b.title, b.status, b.fixed_in, b.team_note, b.created_at
    from discord_bug_links l join beta_bugs b on b.id = l.bug_id
   where l.discord_user_id = p_user_id order by b.id desc limit 10;
end $$;

-- Cron: bugs whose status, note or fixed version changed since the reporter was last told. Marks them told.
create or replace function public.discord_bug_changes(p_token text)
returns table (bug_id bigint, discord_user_id text, title text, status text, team_note text, fixed_in text)
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform discord_check(p_token);
  return query
  with changed as (
    select l.bug_id from discord_bug_links l join beta_bugs b on b.id = l.bug_id
     where b.status is distinct from l.seen_status or b.team_note is distinct from l.seen_note or b.fixed_in is distinct from l.seen_fixed_in
     order by l.bug_id limit 25 for update of l skip locked
  ), upd as (
    update discord_bug_links l set seen_status = b.status, seen_note = b.team_note, seen_fixed_in = b.fixed_in
      from beta_bugs b, changed c where l.bug_id = c.bug_id and b.id = l.bug_id
    returning l.bug_id, l.discord_user_id, b.title, b.status, b.team_note, b.fixed_in
  ) select * from upd;
end $$;

-- Cron: posts that are due. Claims them so each goes out once.
create or replace function public.discord_due_posts(p_token text)
returns table (id bigint, channel text, text text, ping boolean)
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform discord_check(p_token);
  return query update discord_posts p set posted_at = now()
    where p.id in (select q.id from discord_posts q where q.posted_at is null and q.post_at <= now() order by q.post_at limit 5 for update skip locked)
    returning p.id, p.channel, p.text, p.ping;
end $$;

create or replace function public.discord_post_failed(p_token text, p_id bigint, p_error text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  perform discord_check(p_token);
  update discord_posts set error = beta_clean(p_error, 300) where id = p_id;
end $$;

-- Cron cursors (last welcomed join message, last announced build).
create or replace function public.discord_state(p_token text, p_patch jsonb default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v jsonb;
begin
  perform discord_check(p_token);
  if p_patch is not null then
    update discord_bot set state = state || p_patch, updated_at = now() where id = 1 returning state into v;
  else
    select state into v from discord_bot where id = 1;
  end if;
  return v;
end $$;

-- /stats and the release post. All public numbers.
create or replace function public.discord_stats()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'miners', (select miners from gali_ore_total()),
    'ore', (select round(ore, 2) from gali_ore_total()),
    'active_week', (select count(*) from gali_miners where seen > now() - interval '7 days'),
    'bugs_open', (select count(*) from beta_bugs where status in ('new', 'confirmed', 'fixing')),
    'bugs_fixed', (select count(*) from beta_bugs where status = 'fixed'),
    'build', (select jsonb_build_object('version', version, 'headline', headline, 'notes', notes, 'released_on', released_on)
                from beta_builds where status = 'live' order by released_on desc nulls last limit 1)
  )
$$;

revoke execute on function public.discord_report_bug(text, text, text, text, text, text, text, text) from public;
revoke execute on function public.discord_me_too(text, bigint, text) from public;
revoke execute on function public.discord_my_bugs(text, text) from public;
revoke execute on function public.discord_bug_changes(text) from public;
revoke execute on function public.discord_due_posts(text) from public;
revoke execute on function public.discord_post_failed(text, bigint, text) from public;
revoke execute on function public.discord_state(text, jsonb) from public;
grant execute on function public.discord_report_bug(text, text, text, text, text, text, text, text) to anon;
grant execute on function public.discord_me_too(text, bigint, text) to anon;
grant execute on function public.discord_my_bugs(text, text) to anon;
grant execute on function public.discord_bug_changes(text) to anon;
grant execute on function public.discord_due_posts(text) to anon;
grant execute on function public.discord_post_failed(text, bigint, text) to anon;
grant execute on function public.discord_state(text, jsonb) to anon;
grant execute on function public.discord_stats() to anon, authenticated;

-- The token row is set once, outside this file:
--   insert into discord_bot (id, token_hash) values (1, '<sha256 hex of the bot db token>')
--   on conflict (id) do update set token_hash = excluded.token_hash;
-- Applied 2026-11-21 (migration discord_bot); token row set, token in ~/.gali-discord/db_token.
