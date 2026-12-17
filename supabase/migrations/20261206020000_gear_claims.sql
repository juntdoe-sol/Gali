-- Gali Gear NFT claims: free event items minted straight into the Gali Gear collection (Christmas 2026: the
-- Santa Hat, item G587). One per wallet per event; serials count per event. Written only by the nft function.
create table if not exists public.gear_claims (
  id bigint generated always as identity primary key,
  wallet text not null,
  event text not null check (event in ('xmas26')),
  item text not null,
  serial integer not null,
  asset text not null,
  status text not null default 'reserved' check (status in ('reserved', 'minted')),
  sig text,
  reserved_at timestamptz not null default now(),
  minted_at timestamptz,
  unique (wallet, event),
  unique (event, serial)
);
alter table public.gear_claims enable row level security;
-- no policies: only the service role (the nft function) reads and writes it
-- block height until which the last signed mint can land (nft refuses a second mint before then)
alter table public.gear_claims add column if not exists valid_until bigint;
