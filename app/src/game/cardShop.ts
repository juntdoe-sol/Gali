/**
 * Buying a Mining Card with SOL (play function cardquote / cardbuy, supabase/sql/mining-card-sales.sql).
 *
 * 1. The server prices the card in SOL at that moment (fixed for 10 minutes).
 * 2. The player's wallet sends the card's SOL to Gali's card wallet and Gali's 1% to the revenue wallet, in one
 *    transaction (both addresses fixed in the app: chain/client.ts payCardSol).
 * 3. The server checks the payment on chain and issues the card's code. The card's SOL waits in the card wallet
 *    until someone redeems the code: the buyer, or a friend they give it to.
 * A payment that went through but has no code yet (app closed, no connection) is kept on this device and sent again
 * the next time the player signs in, so a paid card never gets lost.
 */
import { txCard } from './txNotice';
import { loadChain } from '../chain/lazy';
import { needPass, onPlayPass, playAsk, playWallet } from './play';
import { loadJson, saveJson } from './storage';

interface Quote { id: string; value: number; sol_lamports: number; pay_lamports: number; fee_lamports: number; to: string; feeTo: string; expires: string }
interface Bought { code: string; value: number; sol_lamports: number }
interface Pending { wallet: string; id: string; sig: string; value: number }
const PENDING_KEY = 'gali-card-pending-v1';

/** Ask the server what a card costs in SOL right now. */
export async function quoteCard(value: number): Promise<Quote | string> {
  const no = await needPass();
  if (no) return no;
  const r = await playAsk<Quote>('cardquote', { value });
  return r.ok ? r : r.error;
}

async function issue(p: Pending): Promise<Bought | string> {
  // the payment may still be confirming: try a few times before giving up for now
  let last = '';
  for (let i = 0; i < 4; i++) {
    const r = await playAsk<Bought>('cardbuy', { id: p.id, sig: p.sig });
    if (r.ok) {
      saveJson(PENDING_KEY, { p: null }, 0);
      return { code: r.code, value: r.value, sol_lamports: r.sol_lamports };
    }
    last = r.error;
    if (!/not on chain yet|No connection|Could not issue/.test(last)) break;
    await new Promise((res) => setTimeout(res, 3000));
  }
  return last;
}

/** Pay a quote with the wallet and get the card's code. The card, or the message to show. */
export async function payCard(q: Quote): Promise<Bought | string> {
  const wallet = playWallet();
  if (!wallet) return 'Connect your wallet and sign in first.';
  if (Date.parse(q.expires) - Date.now() < 30_000) return 'This price ran out. Pick the card again for a fresh one.';
  const chain = await loadChain();
  let sig: string;
  try {
    sig = await chain.payCardSol(q.value, q.to, q.pay_lamports, q.feeTo, q.fee_lamports, wallet);
  } catch (e) {
    // sent, but not confirmed in time: keep the signature, so a payment that lands later still gives the card
    const s = (e as { signature?: unknown })?.signature;
    if (typeof s === 'string') {
      const late: Pending = { wallet, id: q.id, sig: s, value: q.value };
      saveJson(PENDING_KEY, { p: late }, 0);
      const got = await issue(late);
      if (typeof got !== 'string') return got;
      return `${txCard('Buy card', e) ?? (e instanceof Error ? e.message : '')} If the payment goes through, your card shows in your Bag the next time you sign in.`;
    }
    return txCard('Buy card', e) ?? (e instanceof Error ? e.message : 'The payment did not go through.');
  }
  const p: Pending = { wallet, id: q.id, sig, value: q.value };
  saveJson(PENDING_KEY, { p }, 0);
  const r = await issue(p);
  return typeof r === 'string' ? `Your payment went through. ${r} Your card shows in your Bag the next time you sign in.` : r;
}

// a paid card without its code yet: ask again once this wallet signs in
onPlayPass((w) => {
  if (!w) return;
  void loadJson<{ p: Pending | null }>(PENDING_KEY, { p: null }).then(({ p }) => {
    if (p && p.wallet === w) void issue(p);
  });
});
