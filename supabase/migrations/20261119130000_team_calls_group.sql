-- Calls v2: every member has an online status, anyone can call anyone, and there is a team call (group) room.
-- Still only the `call` edge function touches these, with the service key.

-- who is online for calls (effective online = online and seen within the last 75 s)
create table if not exists team_presence (
  wallet text primary key,
  online boolean not null default false,
  seen timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- a call is either direct (caller -> callee, rings first) or team (a room anyone can join while it is live)
alter table team_calls add column if not exists kind text not null default 'direct' check (kind in ('direct', 'team'));
alter table team_calls add column if not exists callee text;
alter table team_calls drop constraint if exists team_calls_state_check;
alter table team_calls add constraint team_calls_state_check check (state in ('ringing', 'live', 'declined', 'cancelled', 'missed', 'ended'));
drop index if exists team_calls_live_idx;
create index if not exists team_calls_live_idx on team_calls (id) where state in ('ringing', 'live');

-- who is in a call right now (left_at null); touched_at is the last time that page asked for signals
create table if not exists team_call_members (
  call_id bigint not null references team_calls(id) on delete cascade,
  wallet text not null,
  joined_at timestamptz not null default now(),
  left_at timestamptz,
  touched_at timestamptz not null default now(),
  primary key (call_id, wallet)
);

-- signals now go to one named recipient (mesh: each pair of participants has its own connection)
alter table team_call_signals add column if not exists recipient text;
create index if not exists team_call_signals_to_idx on team_call_signals (call_id, recipient, id);

alter table team_presence enable row level security;
alter table team_call_members enable row level security;
revoke all on team_presence, team_call_members from anon, authenticated;
