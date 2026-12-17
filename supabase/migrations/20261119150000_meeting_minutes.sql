-- Meeting recordings and minutes: a team call opened from a meeting records each participant's own microphone in
-- short segments (stored in the private bucket meeting-audio); "Generate minutes" transcribes them and writes a
-- summary onto the meeting. Only the `call` and `minutes` edge functions touch these, with the service key.

alter table team_calls add column if not exists meeting_id uuid references team_meetings(id) on delete set null;

-- the minutes themselves (team_meetings.minutes is the meeting length, so these are "summary")
alter table team_meetings add column if not exists summary text;
alter table team_meetings add column if not exists summary_at timestamptz;
alter table team_meetings add column if not exists summary_by text;

create table if not exists team_call_audio (
  id bigint generated always as identity primary key,
  call_id bigint not null references team_calls(id) on delete cascade,
  meeting_id uuid references team_meetings(id) on delete cascade,
  wallet text not null,
  seq int not null,
  path text not null,
  started_at timestamptz not null,
  seconds int not null default 0,
  bytes int not null default 0,
  transcript text,
  transcribed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (call_id, wallet, seq)
);
create index if not exists team_call_audio_meeting_idx on team_call_audio (meeting_id, started_at);
alter table team_call_audio enable row level security;
revoke all on team_call_audio from anon, authenticated;
revoke all on sequence team_call_audio_id_seq from anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('meeting-audio', 'meeting-audio', false, 26214400, array['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav'])
on conflict (id) do nothing;
