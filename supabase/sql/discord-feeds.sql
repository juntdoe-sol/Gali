-- Gali Discord bot feeds: #market (NFT mints and Market buys) and #GaliTV (new videos). See discord-bot.sql.

create table if not exists public.discord_tv_posted (
  video_id uuid primary key,
  posted_at timestamptz not null default now()
);
alter table public.discord_tv_posted enable row level security;
revoke all on public.discord_tv_posted from anon, authenticated;

-- Market activity after a time, oldest first. Names come from gali_miners; nothing private.
create or replace function public.discord_market_events(p_token text, p_after timestamptz)
returns table (at timestamptz, kind text, who text, item text, amount text, asset text)
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform discord_check(p_token);
  return query
  with ev as (
    select c.minted_at as at, 'cert'::text as kind, c.wallet, ('Founding Miner #' || c.serial)::text as item, null::text as amount, c.asset::text as asset
      from cert_claims c where c.status = 'minted' and c.minted_at > p_after
    union all
    select m.minted_at, 'milestone', m.wallet, ('Level ' || regexp_replace(m.kind, '\D', '', 'g') || ' certificate' || coalesce(' #' || m.serial, ''))::text, null, m.asset::text
      from milestone_claims m where m.status = 'minted' and m.minted_at > p_after
    union all
    select o.paid_at, 'nugs', o.wallet, (o.nugs || ' NUGS')::text, ('$' || o.usd)::text, null
      from gali_nugs_orders o where o.paid_at is not null and o.paid_at > p_after
    union all
    select k.bought_at, 'card', k.owner, ('Mining Card ' || k.value)::text, null, null
      from mining_cards k where k.bought_at is not null and k.bought_at > p_after
    union all
    select s.bought_at, 'skill', s.wallet, s.skill::text, (s.price || ' NUGS')::text, null
      from gali_skills s where s.bought_at > p_after
  )
  select ev.at, ev.kind, coalesce(nullif(g.name, ''), left(ev.wallet, 4) || '…' || right(ev.wallet, 4)), ev.item, ev.amount, ev.asset
    from ev left join gali_miners g on g.wallet = ev.wallet
   order by ev.at limit 20;
end $$;

-- New published Gali TV videos, each returned once. p_init marks everything as seen without returning it.
create or replace function public.discord_tv_new(p_token text, p_init boolean default false)
returns table (id uuid, series text, title text, description text, episode int, poster_path text, video_path text, credit text)
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform discord_check(p_token);
  if p_init then
    insert into discord_tv_posted (video_id) select v.id from gali_tv_videos v where v.published on conflict do nothing;
    return;
  end if;
  return query
  with fresh as (
    select v.* from gali_tv_videos v
     where v.published and not exists (select 1 from discord_tv_posted p where p.video_id = v.id)
     order by v.created_at limit 3
  ), mark as (
    insert into discord_tv_posted (video_id) select f.id from fresh f on conflict do nothing returning video_id
  )
  select f.id, f.series, f.title, f.description, f.episode, f.poster_path, f.video_path, f.credit from fresh f;
end $$;

revoke execute on function public.discord_market_events(text, timestamptz) from public;
revoke execute on function public.discord_tv_new(text, boolean) from public;
grant execute on function public.discord_market_events(text, timestamptz) to anon;
grant execute on function public.discord_tv_new(text, boolean) to anon;

-- 2026-11-21 (migration discord_posts_media): admin posts can carry a link and an image or video
-- (uploaded to the public bucket gali-content under discord/), and can go to #x-posts (channel 'x').
alter table public.discord_posts add column if not exists link text;
alter table public.discord_posts add column if not exists media_url text;
alter table public.discord_posts add column if not exists media_type text check (media_type in ('image', 'video'));
-- channel in ('announce','events','x'); text may be empty when there is a link or media.
-- discord_due_posts now also returns link, media_url, media_type.
