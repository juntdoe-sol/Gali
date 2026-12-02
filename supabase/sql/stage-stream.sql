-- The live stage on gali.lol/event: a team host shares their screen from Gali Ops, viewers watch in the browser.
-- Signalling only goes through the `stage` function (a team session for the host), so nobody can pose as the host.
-- Applied 2026-11-23 as migration gali_stage_stream.
create table if not exists public.stage_sessions (
  id bigserial primary key,
  title text not null default '',
  host text not null,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  touched_at timestamptz not null default now()
);
create table if not exists public.stage_viewers (
  id uuid primary key default gen_random_uuid(),
  session bigint not null references public.stage_sessions (id) on delete cascade,
  offer text,
  answer text,
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now()
);
create index if not exists stage_viewers_session on public.stage_viewers (session, seen_at);
create table if not exists public.stage_chat (
  id bigserial primary key,
  session bigint not null references public.stage_sessions (id) on delete cascade,
  viewer text,
  name text not null check (char_length(name) between 1 and 20),
  body text not null check (char_length(body) between 1 and 200),
  host boolean not null default false,
  at timestamptz not null default now()
);
create index if not exists stage_chat_session on public.stage_chat (session, id);
alter table public.stage_sessions enable row level security;
alter table public.stage_viewers enable row level security;
alter table public.stage_chat enable row level security;
revoke all on public.stage_sessions, public.stage_viewers, public.stage_chat from anon, authenticated;
