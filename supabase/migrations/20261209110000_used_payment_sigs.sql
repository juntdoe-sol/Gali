-- One shared list of on-chain payment signatures that have bought something, so one SOL transfer can buy only one
-- product (before this, gali_name_payments and gali_ai_payments were separate, so one 0.1 SOL payment could buy both
-- a rename and an AI pass; a Mining Card purchase's 1% fee to the revenue wallet could also count as a rename).
-- The edge functions (play: rename, cardbuy; ai-pass: pay) claim a signature with claim_payment_sig before they
-- give anything. Service role only: RLS on, no policies, no anon/authenticated grants.

create table if not exists public.used_payment_sigs (
  sig text primary key,
  product text not null,
  wallet text not null,
  at timestamptz not null default now()
);
alter table public.used_payment_sigs enable row level security;
revoke all on public.used_payment_sigs from public, anon, authenticated;

-- Backfill from the per-product tables (first one wins if a signature was ever used twice).
insert into public.used_payment_sigs (sig, product, wallet)
  select sig, 'rename', wallet from public.gali_name_payments
  on conflict (sig) do nothing;
insert into public.used_payment_sigs (sig, product, wallet)
  select signature, 'ai-pass', wallet from public.gali_ai_payments
  on conflict (sig) do nothing;
insert into public.used_payment_sigs (sig, product, wallet)
  select sig, 'card', wallet from public.mining_card_orders where status = 'paid' and sig is not null
  on conflict (sig) do nothing;

-- true: this signature is now (or already was) claimed for this product by this wallet, so the product's own table
-- decides about repeats (retries stay idempotent). false: it was used for another product or by another wallet.
create or replace function public.claim_payment_sig(p_sig text, p_product text, p_wallet text)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $$
declare v used_payment_sigs;
begin
  if coalesce(p_sig, '') = '' or coalesce(p_product, '') = '' or coalesce(p_wallet, '') = '' then return false; end if;
  insert into used_payment_sigs (sig, product, wallet) values (p_sig, p_product, p_wallet) on conflict (sig) do nothing;
  if found then return true; end if;
  select * into v from used_payment_sigs where sig = p_sig;
  return v.product = p_product and v.wallet = p_wallet;
end $$;
revoke all on function public.claim_payment_sig(text, text, text) from public, anon, authenticated;
grant execute on function public.claim_payment_sig(text, text, text) to service_role;
