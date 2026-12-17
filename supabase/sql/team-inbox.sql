-- Mail sent to hello@gali.lol, saved by the gali-mail Cloudflare Email Worker (through the team function's
-- inbox-in action) and read in the admin page's Inbox tab. Only the service role touches this table.
create table if not exists public.team_inbox (
  id          bigint generated always as identity primary key,
  received_at timestamptz not null default now(),
  message_id  text unique,
  from_addr   text not null default '',
  from_name   text not null default '',
  to_addr     text not null default '',
  reply_to    text not null default '',
  subject     text not null default '',
  body_text   text not null default '',
  attachments jsonb not null default '[]'::jsonb,   -- [{name, type, size}], the files themselves stay in Gmail
  raw_size    integer not null default 0,
  read_at     timestamptz,
  read_by     text
);
create index if not exists team_inbox_received_idx on public.team_inbox (received_at desc);
create index if not exists team_inbox_unread_idx on public.team_inbox (id) where read_at is null;

alter table public.team_inbox enable row level security;
revoke all on table public.team_inbox from anon, authenticated;
