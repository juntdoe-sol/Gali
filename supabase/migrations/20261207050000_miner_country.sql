-- Where Gali players come from: the country Cloudflare reports for the player's request (cf-ipcountry), passed in by
-- the play function at check-in and saved on the miner's row. Only the 2-letter country code, never the IP address.
-- Players get it the next time they open the game. Shown in admin.gali.lol > Players > Players by country.
alter table public.gali_miners add column if not exists country text;
alter table public.gali_miners add column if not exists country_at timestamptz;

drop function if exists public.gali_checkin(text, text);
create or replace function public.gali_checkin(p_wallet text, p_name text, p_country text default null)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  c text := upper(nullif(trim(coalesce(p_country, '')), ''));
begin
  if p_wallet is null or p_wallet !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$' then return; end if;
  if c !~ '^[A-Z]{2}$' or c in ('XX', 'T1') then c := null; end if; -- unknown and Tor
  insert into gali_miners as m (wallet, name, country, country_at) values (p_wallet, left(coalesce(p_name, ''), 24), c, case when c is not null then now() end)
  on conflict (wallet) do update set name = case when coalesce(m.name, '') = '' and excluded.name <> '' then excluded.name else m.name end, seen = now(),
    country = coalesce(excluded.country, m.country), country_at = case when excluded.country is not null then now() else m.country_at end;
  perform gali_recompute(p_wallet);
end $function$;
revoke all on function public.gali_checkin(text, text, text) from public, anon, authenticated;
