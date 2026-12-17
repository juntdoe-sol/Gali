-- The block height until which a claim's last signed mint transaction can still land. The nft function refuses to
-- sign a second mint for the same claim before then, so one claim can never mint twice.
alter table public.cert_claims add column if not exists valid_until bigint;
alter table public.milestone_claims add column if not exists valid_until bigint;
-- gear_claims gets the same column in 20261206020000_gear_claims.sql (not applied live yet)
