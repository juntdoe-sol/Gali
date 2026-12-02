-- Mining Card sales (2 Dec 2026): a card is bought with SOL. The buyer sends the card's SOL to Gali's card wallet
-- (CARD_KEY on the play function) plus Gali's 1% to the revenue wallet, in one transaction. The play function checks
-- it on chain and issues a code. Whoever redeems the code gets that SOL from the card wallet, paid once.
-- Only the play function (service role) reads or writes these tables.

alter table public.mining_cards drop constraint if exists mining_cards_paid_token_check;
alter table public.mining_cards add constraint mining_cards_paid_token_check check (paid_token in ('SKR', 'ORE', 'SOL'));
alter table public.mining_cards add column if not exists payout_tx text;          -- signed payout bytes (base64), resent with the same bytes
alter table public.mining_cards add column if not exists payout_last_valid bigint; -- the payout's last valid block height
alter table public.mining_cards add column if not exists payout_ok boolean not null default false; -- the payout landed on chain

create table if not exists public.mining_card_orders (
  id uuid primary key default gen_random_uuid(),
  wallet text not null,
  value int not null check (value in (10, 25, 50, 75, 100, 250, 500, 1000)),
  sol_lamports bigint not null check (sol_lamports > 0),   -- goes on the card: what the redeemer receives
  pay_lamports bigint not null check (pay_lamports >= sol_lamports), -- to the card wallet (card SOL + its payout fee)
  fee_lamports bigint not null check (fee_lamports >= 0),  -- Gali's 1% to the revenue wallet
  price_usd numeric not null,
  status text not null default 'new' check (status in ('new', 'paid')),
  sig text unique,
  code text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists mining_card_orders_wallet on public.mining_card_orders (wallet, created_at desc);
alter table public.mining_card_orders enable row level security;
revoke all on public.mining_card_orders from anon, authenticated;

-- Pay an order: marks it paid and issues the card, once. Returns the code (the same one if it was already issued
-- for this signature), or an error word: 'unknown', 'other-sig'.
create or replace function public.mining_card_issue(p_order uuid, p_wallet text, p_sig text, p_code text)
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  o mining_card_orders;
begin
  select * into o from mining_card_orders where id = p_order and wallet = p_wallet for update;
  if not found then return 'unknown'; end if;
  if o.status = 'paid' then
    return case when o.sig = p_sig then o.code else 'other-sig' end;
  end if;
  insert into mining_cards (code, value, sol_lamports, owner, paid_token, paid_amount, paid_sig)
  values (p_code, o.value, o.sol_lamports, p_wallet, 'SOL', (o.pay_lamports + o.fee_lamports) / 1e9, p_sig);
  update mining_card_orders set status = 'paid', sig = p_sig, code = p_code where id = p_order;
  return p_code;
end $function$;

-- Claim the right to pay a redeemed card out: records the signed payout once. Returns true when this call claimed it.
-- p_old: the payout signature being replaced (an expired one that never landed), or null for the first payout.
create or replace function public.mining_card_payout_claim(p_code text, p_wallet text, p_old text, p_sig text, p_tx text, p_last_valid bigint)
 returns boolean
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  update mining_cards set payout_sig = p_sig, payout_tx = p_tx, payout_last_valid = p_last_valid
   where code = p_code and redeemed_by = p_wallet and status = 'redeemed' and not payout_ok
     and payout_sig is not distinct from p_old;
  return found;
end $function$;

revoke all on function public.mining_card_issue(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.mining_card_issue(uuid, text, text, text) to service_role;
revoke all on function public.mining_card_payout_claim(text, text, text, text, text, bigint) from public, anon, authenticated;
grant execute on function public.mining_card_payout_claim(text, text, text, text, text, bigint) to service_role;
