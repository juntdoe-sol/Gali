-- Player reports: someone in Gali reports another player, a chat line, a message or a clan. Written only by the `dm`
-- function (the reporter is the wallet that signed in), read only by the `team` function (Lobby chat tab of the admin
-- page). Closed to the public key. Kept for a year.
create table if not exists public.player_reports (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  reporter text not null check (reporter ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  -- the reported wallet, worked out by the server when it can be; null for a guest or a clan
  wallet text check (wallet is null or wallet ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  name text not null default '' check (char_length(name) <= 32),
  place text not null check (place in ('chat', 'dm', 'lobby', 'island', 'other')),
  reason text not null check (reason in ('abuse', 'scam', 'cheat', 'name', 'other')),
  note text not null default '' check (char_length(note) <= 300),
  -- what the server saved: the reported chat line, or that player's last messages to the reporter
  proof text not null default '' check (char_length(proof) <= 3000),
  done_at timestamptz,
  done_by text
);
create index if not exists player_reports_open on public.player_reports (id desc) where done_at is null;
create index if not exists player_reports_reporter on public.player_reports (reporter, at desc);
alter table public.player_reports enable row level security;
revoke all on public.player_reports from anon, authenticated;
select cron.unschedule('gali-player-reports-cleanup') where exists (select 1 from cron.job where jobname = 'gali-player-reports-cleanup');
select cron.schedule('gali-player-reports-cleanup', '23 20 * * *', $$ delete from public.player_reports where at < now() - interval '1 year' $$);
