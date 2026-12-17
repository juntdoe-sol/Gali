-- Waitlist emails made in the admin page (Growth > Broadcast > New email). The page fills a ready-made
-- Gali template from a form, draws each section as an image, and uploads the images (and any video) to the
-- public bucket gali-email. The finished HTML and plain text are kept here so they can be tested and sent.
-- Only the `broadcast` edge function touches this table, with the service key.

create table if not exists email_drafts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  subject text not null,
  fields jsonb not null default '{}'::jsonb,   -- what was typed in the form, so the email can be edited later
  html text,
  text_body text,
  status text not null default 'draft' check (status in ('draft', 'sent')),
  created_by text,
  updated_by text,
  sent_at timestamptz,
  sent_by text,
  broadcast_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists email_drafts_updated_idx on email_drafts (updated_at desc);
alter table email_drafts enable row level security;
revoke all on email_drafts from anon, authenticated;

-- email images must stay public for good: inboxes load them every time someone opens the email
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('gali-email', 'gali-email', true, 52428800, array['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4', 'video/webm'])
on conflict (id) do nothing;
