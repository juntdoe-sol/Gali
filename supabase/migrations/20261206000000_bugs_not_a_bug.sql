-- "Not a bug": spam, promos and off-topic posts. Kept for the team, hidden from the public board.
alter table public.beta_bugs drop constraint beta_bugs_status_check;
alter table public.beta_bugs add constraint beta_bugs_status_check
  check (status = any (array['new','confirmed','fixing','fixed','wontfix','duplicate','cantrepro','notabug']));
drop policy "bugs are public" on public.beta_bugs;
create policy "bugs are public" on public.beta_bugs for select to anon, authenticated using (status <> 'notabug');
