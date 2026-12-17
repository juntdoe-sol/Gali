-- APK links are not public until the APK and web browser open to everyone (6 Dec 2026).
-- The public can still read the build list (version, notes); only the admin (service role) reads apk_url.
revoke select on public.beta_builds from anon, authenticated;
grant select (version, version_code, status, released_on, headline, notes, focus, created_at) on public.beta_builds to anon, authenticated;
