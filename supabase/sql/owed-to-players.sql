-- Owed to players (4 Dec 2026): one live list of everything Gali has promised players and not yet handed over.
-- Built from the source tables every time it is read, so it never goes stale:
--   cert holders            1 free mint each
--   Mining Cards            used cards: the pack's items (owed when the NFT market opens) and extras;
--                           unused cards: listed as waiting, owed to whoever uses the code
--   Tester Cup              every fighter 1 free mint (sign-ups, then only the drawn 16); when the cup is finished 1st 10, 2nd 5, 3rd 2
-- XP, NUGS and the card's SOL are paid the moment a card is used, so they are not on the list.
-- The team marks a row sent in admin (owed_sent). Only the team function (service role) reads or writes this.

create table if not exists public.owed_sent (
  source text not null,
  ref text not null,
  sent_at timestamptz not null default now(),
  sent_by text not null,
  primary key (source, ref)
);
alter table public.owed_sent enable row level security;
revoke all on public.owed_sent from anon, authenticated;

create or replace function public.team_owed()
 returns table (source text, ref text, wallet text, name text, what text, qty int, state text, detail text, since timestamptz, sent_at timestamptz)
 language sql
 stable
 security definer
 set search_path to 'public'
as $$
  with raw as (
    -- cert holders
    select 'cert'::text src, 'cert-' || c.serial ref, c.wallet w, 'Free mint'::text what, 1 qty,
           'owed'::text st, 'Cert #' || c.serial || case when c.status = 'minted' then '' else ' (cert reserved, not minted yet)' end det,
           coalesce(c.minted_at, c.reserved_at) at
      from cert_claims c
    union all
    -- used cards: one row per item group and per extra (codes never leave the database: refs use a hash)
    select 'card', 'card-' || left(md5(m.code), 10) || '-i' || i.ord, m.redeemed_by,
           (i.it->>'rarity') || ' item' || case when (i.it->>'n')::int > 1 then 's' else '' end, (i.it->>'n')::int,
           'owed', '$' || m.value || ' card, used. Items arrive when the NFT market opens', m.redeemed_at
      from mining_cards m, jsonb_array_elements(coalesce(m.rewards, mining_card_pack(m.value))->'items') with ordinality i(it, ord)
     where m.status = 'redeemed'
    union all
    select 'card', 'card-' || left(md5(m.code), 10) || '-x' || x.ord, m.redeemed_by, x.ex #>> '{}', 1,
           'owed', '$' || m.value || ' card, used', m.redeemed_at
      from mining_cards m, jsonb_array_elements(coalesce(m.rewards, mining_card_pack(m.value))->'extras') with ordinality x(ex, ord)
     where m.status = 'redeemed'
    union all
    -- unused cards: the buyer holds the code; the pack goes to whoever uses it
    select 'card', 'card-' || left(md5(m.code), 10), m.owner, '$' || m.value || ' card pack', 1,
           'waiting', 'Bought, code not used yet. The pack goes to whoever uses it', m.bought_at
      from mining_cards m
     where m.status = 'unused'
    union all
    -- Tester Cup: every fighter
    select 'cup', 'cup-' || e.event || '-' || e.wallet, e.wallet, 'Free mint', 1,
           case when ev.status = 'done' then 'owed' else 'waiting' end,
           ev.title || ': fighter' || case when ev.status = 'done' then '' else ' (cup not finished)' end, e.joined_at
      from cup_entries e join cup_events ev on ev.id = e.event
     where ev.status = 'signup' or e.seed is not null -- after the draw, alternates (no seed) are not fighters
    union all
    -- Tester Cup placings, once the cup is finished: the final decides 1st and 2nd, the semifinal losers share 3rd
    select 'cup', 'cup-' || p.event || '-place-' || p.wallet, p.wallet, 'Free mint', p.n,
           'owed', p.title || ': ' || p.place, p.at
      from (
        select f.event, ev.title, f.winner wallet, '1st'::text place, 10 n, f.decided_at at
          from cup_matches f join cup_events ev on ev.id = f.event
         where ev.status = 'done' and f.winner is not null and f.round = (select max(round) from cup_matches where event = f.event)
        union all
        select f.event, ev.title, case when f.winner = f.a then f.b else f.a end, '2nd', 5, f.decided_at
          from cup_matches f join cup_events ev on ev.id = f.event
         where ev.status = 'done' and f.winner is not null and f.round = (select max(round) from cup_matches where event = f.event)
        union all
        select s.event, ev.title, case when s.winner = s.a then s.b else s.a end, '3rd (semifinal)', 2, s.decided_at
          from cup_matches s join cup_events ev on ev.id = s.event
         where ev.status = 'done' and s.winner is not null and s.round = (select max(round) from cup_matches where event = s.event) - 1
      ) p
     where p.wallet is not null
  )
  select r.src, r.ref, r.w, coalesce(nullif(g.name, ''), left(r.w, 4) || '…' || right(r.w, 4)), r.what, r.qty,
         case when s.ref is not null then 'sent' else r.st end, r.det, r.at, s.sent_at
    from raw r
    left join gali_miners g on g.wallet = r.w
    left join owed_sent s on s.source = r.src and s.ref = r.ref
   where r.w is not null
   order by (s.ref is not null), r.src, r.at nulls last;
$$;

revoke all on function public.team_owed() from public, anon, authenticated;
grant execute on function public.team_owed() to service_role;
