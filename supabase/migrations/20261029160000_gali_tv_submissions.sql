-- Fan art sent in from tv.gali.lol: one per wallet per 7 days, reviewed on the admin page before it airs.
create table if not exists public.gali_tv_submissions (
  id uuid primary key default gen_random_uuid(),
  wallet text not null,
  title text not null check (char_length(title) between 1 and 80),
  credit text not null check (char_length(credit) between 1 and 40),
  description text not null default '' check (char_length(description) <= 300),
  file_path text not null,
  file_type text not null,
  file_size bigint,
  width int, height int, duration_s numeric,
  status text not null default 'uploading' check (status in ('uploading', 'pending', 'approved', 'rejected')),
  token_hash text,
  reason text,
  video_id uuid,
  reviewed_by text,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists gali_tv_submissions_wallet on public.gali_tv_submissions (wallet, created_at desc);
create index if not exists gali_tv_submissions_status on public.gali_tv_submissions (status, created_at);
alter table public.gali_tv_submissions enable row level security;
revoke all on public.gali_tv_submissions from anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('gali-tv-submissions', 'gali-tv-submissions', false, 52428800,
  array['video/mp4', 'video/webm', 'video/quicktime', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
