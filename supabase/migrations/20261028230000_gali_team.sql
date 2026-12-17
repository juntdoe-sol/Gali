-- Gali team space on the admin page (applied to rckvfpwtdyvvvjqqlffn on 28 Oct 2026).
-- No public access: every read and write goes through the `team` edge function (service role).
create table if not exists public.team_members (
  wallet text primary key check (wallet ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  name text check (name is null or char_length(name) between 1 and 40),
  role text not null default 'member' check (role in ('owner', 'member')),
  added_by text,
  added_at timestamptz not null default now(),
  last_seen timestamptz
);
create table if not exists public.team_tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 140),
  notes text not null default '' check (char_length(notes) <= 2000),
  status text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  assignee text references public.team_members(wallet) on delete set null,
  due_on date,
  bug_id bigint references public.beta_bugs(id) on delete set null,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  done_at timestamptz
);
create table if not exists public.team_meetings (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 140),
  agenda text not null default '' check (char_length(agenda) <= 2000),
  starts_at timestamptz not null,
  minutes int not null default 30 check (minutes between 5 and 480),
  meet_url text check (meet_url is null or meet_url ~ '^https://meet\.google\.com/'),
  created_by text,
  created_at timestamptz not null default now()
);
create table if not exists public.team_activity (
  id bigserial primary key,
  actor text,
  kind text not null,
  text text not null,
  ref text,
  created_at timestamptz not null default now()
);
create index if not exists team_activity_recent on public.team_activity (created_at desc);
alter table public.team_members enable row level security;
alter table public.team_tasks enable row level security;
alter table public.team_meetings enable row level security;
alter table public.team_activity enable row level security;
revoke all on public.team_members, public.team_tasks, public.team_meetings, public.team_activity from anon, authenticated;
revoke all on sequence public.team_activity_id_seq from anon, authenticated;
insert into public.team_members (wallet, role, added_by)
values ('HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw', 'owner', 'setup')
on conflict (wallet) do update set role = 'owner';
