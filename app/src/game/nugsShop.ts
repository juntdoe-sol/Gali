/**
 * NUGS packs in the Market, paid in SKR or ORE (supabase/sql/nugs-shop.sql, play function nugsquote / nugsbuy).
 *
 * 1. The server quotes the token amount at Jupiter's price (fixed for 10 minutes).
 * 2. The player's wallet sends that amount to Gali's revenue wallet.
 * 3. The server checks the transfer on chain and adds the NUGS.
 * A payment that went through but was not credited yet (app closed, no connection) is kept on this device and
 * sent again the next time the player signs in, so paid NUGS never get lost.
 */
import { txCard } from './txNotice';
import { loadChain } from '../chain/lazy';
import { needPass, onPlayPass, playAsk, playWallet } from './play';
import { useSkills } from './skills';
import { loadJson, saveJson } from './storage';

export type PayToken = 'SKR' | 'ORE';
/** Keep in step with supabase/functions/play/index.ts NUGS_PACKS. */
export const PACKS = [
  { id: 1, nugs: 5500, usd: 25 },
  { id: 2, nugs: 15000, usd: 50, tag: 'BEST START' },
  { id: 3, nugs: 50000, usd: 100, tag: 'BEST VALUE' },
] as const;
export type Pack = (typeof PACKS)[number];

interface Quote { id: string; token: PayToken; amount: number; to: string; nugs: number; usd: number; expires: string }
interface Pending { wallet: string; id: string; sig: string; nugs: number }
const PENDING_KEY = 'gali-nugs-pending-v1';

/** Ask the server how much SKR or ORE a pack costs right now. */
export async function quotePack(pack: number, token: PayToken): Promise<Quote | string> {
  const no = await needPass();
  if (no) return no;
  const r = await playAsk<Quote>('nugsquote', { pack, token });
  return r.ok ? r : r.error;
}

async function credit(p: Pending): Promise<string | null> {
  // the payment may still be confirming: try a few times before giving up for now
  let last = '';
  for (let i = 0; i < 4; i++) {
    const r = await playAsk<{ nugs: number; added: number }>('nugsbuy', { id: p.id, sig: p.sig });
    if (r.ok) {
      useSkills.setState({ nugs: r.nugs });
      await savePending(null);
      return null;
    }
    last = r.error;
    if (!/not on chain yet|No connection|Could not add/.test(last)) break;
    await new Promise((res) => setTimeout(res, 3000));
  }
  return last;
}
async function savePending(p: Pending | null) {
  saveJson(PENDING_KEY, { p }, 0);
}

/** Pay a quote with the wallet and add the NUGS. Null when done, else the message to show. */
export async function payQuote(q: Quote): Promise<string | null> {
  const wallet = playWallet();
  if (!wallet) return 'Connect your wallet and sign in first.';
  if (Date.parse(q.expires) - Date.now() < 30_000) return 'This price ran out. Pick the pack again for a fresh one.';
  if (!PACKS.some((p) => p.nugs === q.nugs && p.usd === q.usd)) return 'This price does not match a NUGS pack. Pick the pack again.';
  const chain = await loadChain();
  let sig: string;
  try {
    sig = await chain.payToken(q.token, q.to, q.amount, wallet);
  } catch (e) {
    // sent, but not confirmed in time: keep the signature, so a payment that lands later still adds the NUGS
    const s = (e as { signature?: unknown })?.signature;
    if (typeof s === 'string') {
      const late: Pending = { wallet, id: q.id, sig: s, nugs: q.nugs };
      await savePending(late);
      if ((await credit(late)) === null) return null;
      return `${txCard('Buy NUGS', e) ?? (e instanceof Error ? e.message : '')} If the payment goes through, the NUGS are added the next time you sign in.`;
    }
    return txCard('Buy NUGS', e) ?? (e instanceof Error ? e.message : 'The payment did not go through.');
  }
  const p: Pending = { wallet, id: q.id, sig, nugs: q.nugs };
  await savePending(p);
  const err = await credit(p);
  return err ? `Your payment went through. ${err} The NUGS are added the next time you sign in.` : null;
}

// a paid order that was not credited yet: send it again once this wallet signs in
onPlayPass((w) => {
  if (!w) return;
  void loadJson<{ p: Pending | null }>(PENDING_KEY, { p: null }).then(({ p }) => {
    if (p && p.wallet === w) void credit(p);
  });
});
