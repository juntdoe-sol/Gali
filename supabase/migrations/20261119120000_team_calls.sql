-- Video calls on the team page (admin.gali.lol, Talk tab): a team member rings the owner while the owner is online.
-- Only the `call` edge function reads and writes these, with the service key, like the other team_* tables.
-- The owner's online flag lives in team_settings under 'owner_online' ({ online, wallet, at, seen }).

-- one row per call; the ringing/accepted one is "the live call", there is never more than one
create table if not exists team_calls (
  id bigint generated always as identity primary key,
  caller text not null,
  state text not null default 'ringing' check (state in ('ringing', 'accepted', 'declined', 'cancelled', 'missed', 'ended')),
  created_at timestamptz not null default now(),
  touched_at timestamptz not null default now(),
  answered_by text,
  answered_at timestamptz,
  ended_by text,
  ended_at timestamptz
);
create index if not exists team_calls_live_idx on team_calls (id) where state in ('ringing', 'accepted');

-- WebRTC signalling for one call: the offer, the answer and ICE candidates, each read once by the other side
create table if not exists team_call_signals (
  id bigint generated always as identity primary key,
  call_id bigint not null references team_calls(id) on delete cascade,
  sender text not null,
  kind text not null check (kind in ('offer', 'answer', 'ice')),
  payload jsonb not null,
  at timestamptz not null default now()
);
create index if not exists team_call_signals_idx on team_call_signals (call_id, id);

alter table team_calls enable row level security;
alter table team_call_signals enable row level security;
revoke all on team_calls, team_call_signals from anon, authenticated;
revoke all on sequence team_calls_id_seq, team_call_signals_id_seq from anon, authenticated;
