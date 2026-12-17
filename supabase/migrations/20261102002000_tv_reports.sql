-- Daily bug check counts for the hall TV. One row per run, written with the service role only.
-- Read through the team edge function, action tv-report (tv_key gated).
-- Applied on 2 Nov 2026.
create table public.tv_reports (
  id bigint generated always as identity primary key,
  title text not null,
  broken int not null default 0 check (broken >= 0),
  critical int not null default 0 check (critical >= 0),
  high int not null default 0 check (high >= 0),
  medium int not null default 0 check (medium >= 0),
  low int not null default 0 check (low >= 0),
  fixed int not null default 0 check (fixed >= 0),
  todo text not null default '' check (char_length(todo) <= 300),
  created_at timestamptz not null default now()
);
create index tv_reports_created_at_idx on public.tv_reports (created_at desc);
alter table public.tv_reports enable row level security;
revoke all on table public.tv_reports from anon, authenticated;
revoke all on sequence public.tv_reports_id_seq from anon, authenticated;
