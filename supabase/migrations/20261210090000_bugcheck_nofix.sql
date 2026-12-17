-- Bug check: a finding that needs no code change (a quota note, an outside outage, already fixed) is reported as
-- 'nofix' instead of 'failed', so the admin page offers Close instead of a Try again that can only fail again.
alter table public.bugcheck_fixes drop constraint if exists bugcheck_fixes_status_check;
alter table public.bugcheck_fixes add constraint bugcheck_fixes_status_check
  check (status in ('queued', 'fixing', 'ready', 'shipping', 'shipped', 'failed', 'nofix', 'cancelled'));

create or replace function public.bugcheck_done(p_token text, p_id bigint, p_status text, p_summary text, p_files text[] default null, p_hashes jsonb default null, p_diff text default null)
returns boolean
language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare r bugcheck_fixes;
begin
  if not exists (select 1 from bugfix_worker w where w.token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')) then
    raise exception 'not the worker';
  end if;
  select * into r from bugcheck_fixes where id = p_id for update;
  if not found then return false; end if;
  if r.status = 'fixing' and p_status in ('ready', 'failed', 'nofix') then
    update bugcheck_fixes set status = p_status, summary = left(coalesce(p_summary, ''), 1500), files = p_files, hashes = p_hashes,
      diff = left(p_diff, 200000), done_at = now() where id = p_id;
  elsif r.status = 'shipping' and p_status = 'shipped' then
    update bugcheck_fixes set status = 'shipped', shipped_at = now(), done_at = now(),
      summary = left(coalesce(nullif(p_summary, ''), r.summary, ''), 1500) where id = p_id;
    update tv_reports t set details = jsonb_set(
        jsonb_set(t.details, array['findings', r.idx::text, 'status'], '"fixed"'),
        array['findings', r.idx::text, 'remark'],
        to_jsonb(to_char(now() at time zone 'UTC', 'FMDD Mon') || ': fixed by Claude, shipped. ' || left(coalesce(nullif(p_summary, ''), r.summary, ''), 600)))
     where t.id = r.report_id and jsonb_typeof(t.details -> 'findings' -> r.idx) = 'object';
  elsif r.status = 'shipping' and p_status = 'failed' then
    update bugcheck_fixes set status = 'ready', started_at = null, summary = left(coalesce(r.summary, '') || ' Ship failed: ' || coalesce(p_summary, ''), 1500) where id = p_id;
  else
    return false;
  end if;
  return true;
end $$;
revoke all on function public.bugcheck_done(text, bigint, text, text, text[], jsonb, text) from public;
grant execute on function public.bugcheck_done(text, bigint, text, text, text[], jsonb, text) to anon;
