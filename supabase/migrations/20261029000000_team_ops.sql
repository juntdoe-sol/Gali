-- Releases start as hidden drafts on the admin page; gali.lol/beta never sees a draft.
alter table public.beta_builds drop constraint beta_builds_status_check;
alter table public.beta_builds add constraint beta_builds_status_check check (status in ('draft','next','live','old'));
drop policy "builds are public" on public.beta_builds;
create policy "builds are public" on public.beta_builds for select to anon, authenticated using (status <> 'draft');
