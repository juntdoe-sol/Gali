-- Fix queue for the daily bug check's findings (tv_reports.details.findings).
-- The admin page's Bug check tab queues a finding (Fix / Fix all), the bug-fix worker on the owner's Mac claims it,
-- Claude prepares the fix (status ready), a team member presses Ship, the worker deploys it and marks the finding
-- fixed in tv_reports with a remark. Only the team function (service role) and the worker RPCs touch this table.
create table if not exists public.bugcheck_fixes (
  id bigserial primary key,
  report_id bigint not null references public.tv_reports(id) on delete cascade,
  idx int not null,
  finding jsonb not null,
  status text not null default 'queued'
    check (status in ('queued', 'fixing', 'ready', 'shipping', 'shipped', 'failed', 'cancelled')),
  requested_by text,
  requested_at timestamptz not null default now(),
  started_at timestamptz,
  done_at timestamptz,
  summary text,
  files text[],
  hashes jsonb,
  ship_by text,
  ship_at timestamptz,
  shipped_at timestamptz,
  unique (report_id, idx)
);
alter table public.bugcheck_fixes enable row level security;
revoke all on public.bugcheck_fixes from anon, authenticated;

-- The worker claims one job at a time: an approved ship first, else the oldest queued finding.
create or replace function public.bugcheck_claim(p_token text)
returns table(id bigint, mode text, report_id bigint, idx int, finding jsonb, files text[], hashes jsonb, summary text)
language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare v_id bigint; v_mode text;
begin
  if not exists (select 1 from bugfix_worker w where w.token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')) then
    raise exception 'not the worker';
  end if;
  -- stuck jobs: a fix running 45 minutes or a ship running 30 counts as failed
  update bugcheck_fixes f set status = 'failed', summary = coalesce(f.summary, '') || ' Timed out.', done_at = now()
   where f.status = 'fixing' and f.started_at < now() - interval '45 minutes';
  update bugcheck_fixes f set status = 'ready', summary = coalesce(f.summary, '') || ' The ship timed out; press Ship again.', started_at = null
   where f.status = 'shipping' and f.started_at < now() - interval '30 minutes';
  if exists (select 1 from bugcheck_fixes f where f.status = 'fixing' or (f.status = 'shipping' and f.started_at is not null)) then return; end if;
  select f.id into v_id from bugcheck_fixes f where f.status = 'shipping' and f.started_at is null order by f.ship_at limit 1 for update skip locked;
  if v_id is not null then
    v_mode := 'ship';
    update bugcheck_fixes f set started_at = now() where f.id = v_id;
  else
    select f.id into v_id from bugcheck_fixes f where f.status = 'queued' order by f.requested_at limit 1 for update skip locked;
    if v_id is null then return; end if;
    v_mode := 'fix';
    update bugcheck_fixes f set status = 'fixing', started_at = now(), summary = null, files = null, hashes = null where f.id = v_id;
  end if;
  return query select f.id, v_mode, f.report_id, f.idx, f.finding, f.files, f.hashes, f.summary from bugcheck_fixes f where f.id = v_id;
end $$;

-- The worker reports back: ready / failed after a fix, shipped / failed after a ship.
-- Shipped also marks the finding fixed in tv_reports, with the summary as its remark.
create or replace function public.bugcheck_done(p_token text, p_id bigint, p_status text, p_summary text, p_files text[] default null, p_hashes jsonb default null)
returns boolean
language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare r bugcheck_fixes;
begin
  if not exists (select 1 from bugfix_worker w where w.token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')) then
    raise exception 'not the worker';
  end if;
  select * into r from bugcheck_fixes where id = p_id for update;
  if not found then return false; end if;
  if r.status = 'fixing' and p_status in ('ready', 'failed') then
    update bugcheck_fixes set status = p_status, summary = left(coalesce(p_summary, ''), 1500), files = p_files, hashes = p_hashes, done_at = now() where id = p_id;
  elsif r.status = 'shipping' and p_status = 'shipped' then
    update bugcheck_fixes set status = 'shipped', shipped_at = now(), done_at = now(),
      summary = left(coalesce(nullif(p_summary, ''), r.summary, ''), 1500) where id = p_id;
    update tv_reports t set details = jsonb_set(
        jsonb_set(t.details, array['findings', r.idx::text, 'status'], '"fixed"'),
        array['findings', r.idx::text, 'remark'],
        to_jsonb(to_char(now() at time zone 'Asia/Kuala_Lumpur', 'FMDD Mon') || ': fixed by Claude, shipped. ' || left(coalesce(nullif(p_summary, ''), r.summary, ''), 600)))
     where t.id = r.report_id and jsonb_typeof(t.details -> 'findings' -> r.idx) = 'object';
  elsif r.status = 'shipping' and p_status = 'failed' then
    update bugcheck_fixes set status = 'ready', started_at = null, summary = left(coalesce(r.summary, '') || ' Ship failed: ' || coalesce(p_summary, ''), 1500) where id = p_id;
  else
    return false;
  end if;
  return true;
end $$;
revoke all on function public.bugcheck_claim(text) from public;
revoke all on function public.bugcheck_done(text, bigint, text, text, text[], jsonb) from public;
grant execute on function public.bugcheck_claim(text) to anon;
grant execute on function public.bugcheck_done(text, bigint, text, text, text[], jsonb) to anon;
