-- Whitelist (4 Dec 2026): wallets that get a free mint of NFT items when the market opens.
-- One live list, built every time it is read:
--   cert holders        automatic, 1 free mint per wallet
--   Mining Card buyers  automatic, 1 free mint per wallet that bought a card
--   added by the team   whitelist_entries, source 'manual'
--   collabs             whitelist_entries, source 'collab' with the partner project's name (bulk adds)
-- Only the team function (service role) reads or writes this.

create table if not exists public.whitelist_entries (
  id bigserial primary key,
  wallet text not null check (wallet ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  source text not null check (source in ('manual', 'collab')),
  project text not null default '' check (length(project) <= 60),
  mints int not null default 1 check (mints between 1 and 100),
  note text not null default '' check (length(note) <= 200),
  added_by text not null,
  added_at timestamptz not null default now()
);
create unique index if not exists whitelist_entries_one on public.whitelist_entries (wallet, source, project);
alter table public.whitelist_entries enable row level security;
revoke all on public.whitelist_entries from anon, authenticated;
revoke all on sequence public.whitelist_entries_id_seq from anon, authenticated;

create or replace function public.team_whitelist()
 returns table (id bigint, source text, project text, wallet text, name text, mints int, note text, added_by text, added_at timestamptz)
 language sql
 stable
 security definer
 set search_path to 'public'
as $$
  with raw as (
    select null::bigint id, 'cert'::text src, ''::text proj, c.wallet w, 1 n,
           'Cert #' || c.serial || case when c.status = 'minted' then '' else ' (reserved, not minted yet)' end note,
           null::text by_w, coalesce(c.minted_at, c.reserved_at) at
      from cert_claims c
    union all
    select null, 'card', '', m.owner, 1,
           count(*) || ' card' || case when count(*) > 1 then 's' else '' end || ' bought, $' || sum(m.value),
           null, min(m.bought_at)
      from mining_cards m
     where m.paid_sig is not null
     group by m.owner
    union all
    select e.id, e.source, e.project, e.wallet, e.mints, e.note, e.added_by, e.added_at
      from whitelist_entries e
  )
  select r.id, r.src, r.proj, r.w, coalesce(nullif(g.name, ''), ''), r.n, r.note, coalesce(nullif(t.name, ''), r.by_w), r.at
    from raw r
    left join gali_miners g on g.wallet = r.w
    left join team_members t on t.wallet = r.by_w
   order by r.at desc nulls last;
$$;

revoke all on function public.team_whitelist() from public, anon, authenticated;
grant execute on function public.team_whitelist() to service_role;
