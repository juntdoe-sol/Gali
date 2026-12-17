-- Weekly tasks: every Monday 00:00 Malaysia time (Sunday 16:00 UTC) each team member gets their weekly tasks on the
-- admin task board, due that Sunday. A task whose last copy is still open is not added again. The same run adds the
-- Monday 3pm UTC team meeting if none is set at that time. The list lives in team_weekly; edit rows to change it.
create table if not exists public.team_weekly (
  id bigserial primary key,
  sort int not null default 0,
  assignee text not null,
  title text not null,
  notes text not null default '',
  active boolean not null default true
);
alter table public.team_weekly enable row level security;
revoke all on public.team_weekly from anon, authenticated;

insert into public.team_weekly (sort, assignee, title, notes) values
  (10, 'VNJ1Jm1Nbm3sRTjD21uxv44couFoQHWVDCntJSv9QCD', 'Follow up with every partner and sponsor in Partners', 'Update each one''s stage and next step in the Partners tab.'),
  (11, 'VNJ1Jm1Nbm3sRTjD21uxv44couFoQHWVDCntJSv9QCD', 'Reach out to 3 new potential partners or sponsors', 'Add each one to the Partners tab.'),
  (12, 'VNJ1Jm1Nbm3sRTjD21uxv44couFoQHWVDCntJSv9QCD', 'Check in with Solana Mobile and ORE on co-marketing', ''),
  (20, 'C7C1AvPuk2WTkhkE5Tr9FBgxZABsSzvTDXnoKL633qJ', 'Plan next week''s posts in the Content calendar', 'X, TikTok, Gali TV and Discord.'),
  (21, 'C7C1AvPuk2WTkhkE5Tr9FBgxZABsSzvTDXnoKL633qJ', 'Post on X every day and reply to mentions', ''),
  (22, 'C7C1AvPuk2WTkhkE5Tr9FBgxZABsSzvTDXnoKL633qJ', 'Make one Gali TV video or weekly update visual', ''),
  (30, '8Sdc2BikvVRtR4iX7D2mLzGv6N1mPvTBiMPbcxzqz19a', 'Answer Discord and hello@gali.lol every day', ''),
  (31, '8Sdc2BikvVRtR4iX7D2mLzGv6N1mPvTBiMPbcxzqz19a', 'Post the weekly community update', 'On Discord and as an in-game banner (Announcements).'),
  (32, '8Sdc2BikvVRtR4iX7D2mLzGv6N1mPvTBiMPbcxzqz19a', 'Reply to new tester reviews and run this week''s Forest Fest event', ''),
  (40, 'HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw', 'Triage new bugs and the daily bug check, and ship fixes', ''),
  (41, 'HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw', 'Review Health and costs (RPC, Supabase)', ''),
  (42, 'HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw', 'Approve payouts and update Books', ''),
  (43, 'HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw', 'Plan this week''s release in Releases', '');

-- p_dry: count what would be added without writing anything
create or replace function public.team_weekly_run(p_dry boolean default false)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_local date := (now() at time zone 'Asia/Kuala_Lumpur')::date;
  v_monday date := date_trunc('week', v_local)::date;
  v_due date := v_monday + 6;
  v_meet timestamptz := (v_monday::timestamp + interval '15 hours') at time zone 'UTC';
  v_n int := 0; v_skip int := 0; v_meeting boolean := false; r record;
begin
  for r in select w.* from team_weekly w join team_members m on m.wallet = w.assignee where w.active order by w.sort loop
    if exists (select 1 from team_tasks t where t.assignee = r.assignee and t.title = r.title and t.status <> 'done') then
      v_skip := v_skip + 1; continue;
    end if;
    v_n := v_n + 1;
    if not p_dry then
      insert into team_tasks (title, notes, status, priority, assignee, due_on, created_by)
      values (r.title, trim('Weekly. ' || r.notes), 'todo', 'normal', r.assignee, v_due, null);
    end if;
  end loop;
  if not exists (select 1 from team_meetings where starts_at = v_meet) then
    v_meeting := true;
    if not p_dry then
      insert into team_meetings (title, agenda, starts_at, minutes, created_by)
      values ('Weekly team meeting', 'What got done, what is next, and anything blocking.', v_meet, 30, null);
    end if;
  end if;
  if not p_dry and (v_n > 0 or v_meeting) then
    insert into team_activity (actor, kind, text, ref)
    values (null, 'task', format('Weekly tasks added: %s for the team, due %s%s', v_n, to_char(v_due, 'FMDD Mon'), case when v_meeting then '. Team meeting set for Monday 3pm UTC' else '' end), null);
  end if;
  return jsonb_build_object('added', v_n, 'still_open', v_skip, 'meeting', v_meeting, 'due', v_due, 'meeting_at', v_meet);
end $$;
revoke all on function public.team_weekly_run(boolean) from public, anon, authenticated;

-- Monday 00:00 Malaysia time = Sunday 16:00 UTC
select cron.schedule('gali-team-weekly', '0 16 * * 0', $$select public.team_weekly_run()$$);

-- 22 Nov: the weekly meeting is added only when no meeting is set for that Monday (Malaysia date) at any time,
-- so moving a meeting to another hour does not create a second one. (Applied as migration team_weekly_meeting_any_time.)

-- 22 Nov: everything in UTC (the team is worldwide). The job runs Monday 00:00 UTC ('0 0 * * 1'), the week and the
-- "meeting already set" check use the UTC date. (Applied as migration team_weekly_utc.)
