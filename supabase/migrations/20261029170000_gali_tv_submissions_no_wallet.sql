-- Fan art no longer needs a wallet: one post a week per name ("Made by") and per browser, with a per-network backstop.
alter table public.gali_tv_submissions alter column wallet drop not null;
alter table public.gali_tv_submissions add column if not exists handle_norm text;
alter table public.gali_tv_submissions add column if not exists device_hash text;
alter table public.gali_tv_submissions add column if not exists ip_hash text;
create index if not exists gali_tv_submissions_handle on public.gali_tv_submissions (handle_norm, created_at desc);
create index if not exists gali_tv_submissions_device on public.gali_tv_submissions (device_hash, created_at desc);
create index if not exists gali_tv_submissions_ip on public.gali_tv_submissions (ip_hash, created_at desc);
