-- Server on/off switches the game reads once at startup (never polled). First: `xmas`, the Christmas 2026 look
-- (snow, decorations, music, the snowy Fight Club). The game also turns it off by itself after 6 Jan 2027 UTC.
-- Turn on:  update public.game_switches set "on" = true,  updated_at = now() where key = 'xmas';
-- Turn off: update public.game_switches set "on" = false, updated_at = now() where key = 'xmas';
create table if not exists public.game_switches (
  key text primary key,
  "on" boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.game_switches enable row level security;
drop policy if exists game_switches_read on public.game_switches;
create policy game_switches_read on public.game_switches for select to anon, authenticated using (true);
insert into public.game_switches (key, "on") values ('xmas', false) on conflict (key) do nothing;
