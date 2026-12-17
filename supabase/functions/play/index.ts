// Gali play records: everything the game saves about a wallet goes through here, signed in with the same pass as
// messages (../_shared/pass.ts). The tables are closed to the public key (sql/signed-reports.sql), so a player can
// only ever write for their own wallet, and numbers the server can check it works out itself
// (sql/verified-scores.sql).
//
// Calls (POST, JSON body with `a` for the action and `pass`):
//   seen   { name }                     check in this wallet's name; level, XP and points are the server's own
//   round  { round }                    score a finished live round, read from ORE's own Round and Miner accounts
//   bonus  { n }                        XP from fights, quests and the like: at most 100 a report, 600 a day
//   cave   { n }                        Cave Run XP: its own pool, at most 100 a report, 400 a day
//   ore    {}                           write down this wallet's lifetime ORE mined, read from ORE's Miner account
//   ko     { killer, scope }            this wallet was knocked out by `killer` (a wallet)
//   win    { mode, players }            this wallet won an arena match or a raid
//   chat   { mid, sender, name, body }  save one of this wallet's lobby chat lines
//   ticket { id }                       a signed arena ticket for this wallet and player id (see below)
//   fight  { mid, mode, ord }           Gali Fightclub: this wallet's view of an online match's finishing order
//                                       (wallets, 1st first). Ranks change once every wallet in it agrees (below).
//   tip     { body }                    University of ORE: share a mining tip (8-200 characters, 3 a day, no links;
//                                       needs a Gali name). sql/uni-tips.sql
//   tipvote { id, kind }                upvote ('up') or report ('report') someone else's tip, once each
//   rename  { name, sig? }              change this wallet's Gali name: free once every 30 days, sooner needs `sig`,
//                                       a confirmed transfer of 0.1 SOL to Gali's revenue wallet (sql/name-change.sql)
//   cards   {}                          this wallet's Mining Cards: unused ones it bought, and ones it redeemed
//   skills  {}                          this wallet's NUGS (in-game coin) and the Fight Club skills it owns
//   buyskill { skill }                  buy a skill with NUGS (sql/nugs-skills.sql)
//   redeem  { code }                    use a Mining Card code: XP and the pack now, and the card's SOL from Gali's
//                                       card wallet (sql/mining-cards.sql, sql/mining-card-sales.sql)
//   cardquote { value }                 price a Mining Card in SOL: the card's SOL to the card wallet, 1% to Gali
//   cardbuy { id, sig }                 issue the card's code once that payment is confirmed on chain
//   candies {}                          Christmas 2026: this wallet's candy canes, today's, and gifts not back yet
//   gift    { gift }                    smash a town gift for a candy cane (the server checks the limits)
//   rewards {}                          daily / weekly / monthly NUGS rewards: streak step and what is claimable
//   reward  { kind }                    claim one: 'day', 'week' or 'month' (UTC periods, once each; sql:
//                                       migrations/20261214090000_gali_rewards.sql)
// Deploy: npx supabase functions deploy play
// Secrets: DM_SECRET (shared with dm), SOLANA_RPC, CARD_KEY (the card wallet, solana-keygen JSON), TICKET_KEY (32-byte ed25519 seed, hex; see scripts/ticket-key.mjs)
//
// Arena tickets: only a wallet that has played ORE (its ORE Miner account exists, which costs real SOL to create)
// gets one. The app pins the ticket key's public half, so only tickets from here count, and the arena host is
// chosen among ticketed players by a hash nobody can steer (app/src/game/arena.ts).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { ed25519 } from 'npm:@noble/curves@2.4.0/ed25519.js';
import { isWallet, readPass } from '../_shared/pass.ts';
import { readMinerRound } from '../_shared/ore.ts';
import { scoreRound } from '../_shared/score.ts';
import { scrub } from '../_shared/scrub.ts';
import { b58dec, b58enc, cardPrice, seedOf, signedTransfer, transferMessage } from '../_shared/cardPay.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

/**
 * Gali counts ORE and SOL from when a wallet joined (supabase/sql/gali-since-join.sql): the first check-in writes
 * down ORE's lifetime counters as the wallet's baseline. A wallet that never mined on ORE starts at zero.
 */
async function setBase(wallet: string) {
  const { data } = await db.from('gali_miners').select('ore_base, sol_in_base, sol_back_base').eq('wallet', wallet).maybeSingle();
  if (!data || (data.ore_base !== null && data.sol_in_base !== null && data.sol_back_base !== null)) return;
  const { miner } = await readMinerRound(wallet);
  const ore = miner ? Number(miner.lifetimeRewardsOre) / 1e11 : 0;
  const solIn = miner ? Number(miner.lifetimeDeployed) / 1e9 : 0;
  const solBack = miner ? Number(miner.lifetimeRewardsSol) / 1e9 : 0;
  await db.rpc('gali_set_base', { p_wallet: wallet, p_ore: ore, p_sol_in: solIn, p_sol_back: solBack });
}
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
function fail(e: unknown) {
  console.error('play', scrub(e)); // an RPC error can quote the SOLANA_RPC URL, which carries the api-key
  return reply(500, { error: 'Something went wrong. Try again.' });
}
const cleanName = (n: unknown) => String(n ?? '').replace(/[^A-Za-z0-9 _.-]/g, '').trim().slice(0, 14);
const cleanBody = (b: unknown) => String(b ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80);
const int = (v: unknown, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number(v) || 0)));
const SCOPES = new Set(['lobby', 'island', 'arena']);

/* ---------- paid renames: 0.1 SOL to Gali's revenue wallet, checked on chain ---------- */
const REVENUE_WALLET = 'HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw';
const NAME_FEE = 100_000_000; // lamports
async function solRpc(method: string, params: unknown[]) {
  const url = Deno.env.get('SOLANA_RPC');
  if (!url) throw new Error('SOLANA_RPC is not set');
  // a busy RPC answers 429 with a non-JSON body: back off (0.5, 1, 2 s) and try again instead of failing on the parse
  for (let i = 0; ; i++) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (r.status === 429 && i < 3) { await r.body?.cancel(); await new Promise((res) => setTimeout(res, 500 * 2 ** i)); continue; }
    const j = await r.json().catch(() => null);
    if (!j) throw new Error(`RPC ${method} failed (HTTP ${r.status})`);
    if (j.error) throw new Error(j.error.message);
    return j.result;
  }
}
type ParsedIx = { program?: string; parsed?: { type?: string; info?: { source?: string; destination?: string; lamports?: number } } };
/** Lamports `wallet` sent to the revenue wallet in transaction `sig` (confirmed, no error, under an hour old), or an error. */
async function namePayment(sig: string, wallet: string): Promise<number | string> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(sig)) return 'That payment does not look right.';
  let tx: { blockTime?: number; meta?: { err?: unknown }; transaction?: { message?: { instructions?: ParsedIx[] } } } | null = null;
  for (let i = 0; i < 4 && !tx; i++) {
    tx = await solRpc('getTransaction', [sig, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]);
    if (!tx) await new Promise((r) => setTimeout(r, 1500));
  }
  if (!tx) return 'The payment is not on chain yet. Wait a moment and try again.';
  if (tx.meta?.err) return 'That payment failed on chain.';
  if (!tx.blockTime || Date.now() / 1000 - tx.blockTime > 3600) return 'That payment is too old. Pay again to rename.';
  let paid = 0;
  const card = cardWallet()?.pub;
  for (const ix of tx.transaction?.message?.instructions ?? []) {
    const info = ix.parsed?.info;
    // a Mining Card purchase also pays Gali a 1% fee: that payment is for the card, never a rename
    if (card && ix.program === 'system' && ix.parsed?.type === 'transfer' && info?.destination === card) return 'That payment was for a Mining Card.';
    if (ix.program === 'system' && ix.parsed?.type === 'transfer' && info?.source === wallet && info?.destination === REVENUE_WALLET) paid += Number(info.lamports) || 0;
  }
  return paid >= NAME_FEE ? paid : 'That payment is not 0.1 SOL from your wallet to Gali.';
}
/* ---------- NUGS packs for SKR or ORE (supabase/sql/nugs-shop.sql) ---------- */
/** Keep in step with app/src/game/nugsShop.ts PACKS. */
const NUGS_PACKS: Record<number, { nugs: number; usd: number }> = { 1: { nugs: 5500, usd: 25 }, 2: { nugs: 15000, usd: 50 }, 3: { nugs: 50000, usd: 100 } };
const PAY_MINT: Record<string, { mint: string; places: number }> = {
  SKR: { mint: 'SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3', places: 2 },
  ORE: { mint: 'oreoU2P8bN6jkk3jbaiVxYnG1dCXcYxwhwyK9jSybcp', places: 5 },
};
const QUOTE_MS = 10 * 60_000;

/* ---------- Mining Cards bought with SOL (sql/mining-card-sales.sql) ---------- */
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const CARD_VALUES = new Set([10, 25, 50, 75, 100, 250, 500, 1000]);
/** The card wallet: holds the SOL of every card not yet redeemed, and pays it to whoever redeems the code. */
function cardWallet(): { seed: Uint8Array; pub: string } | null {
  const seed = seedOf(Deno.env.get('CARD_KEY'));
  return seed ? { seed, pub: b58enc(ed25519.getPublicKey(seed)) } : null;
}
/** Lamports `wallet` sent with top-level System transfers to each of `to` in confirmed transaction `sig`. */
async function solPayment(sig: string, wallet: string, to: string[]): Promise<{ got: Record<string, number>; at: number } | string> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(sig)) return 'That payment does not look right.';
  let tx: { blockTime?: number; meta?: { err?: unknown }; transaction?: { message?: { instructions?: ParsedIx[] } } } | null = null;
  for (let i = 0; i < 5 && !tx; i++) {
    tx = await solRpc('getTransaction', [sig, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]);
    if (!tx) await new Promise((r) => setTimeout(r, 1500));
  }
  if (!tx) return 'The payment is not on chain yet. Wait a moment and try again.';
  if (tx.meta?.err) return 'That payment failed on chain.';
  const got: Record<string, number> = Object.fromEntries(to.map((w) => [w, 0]));
  for (const ix of tx.transaction?.message?.instructions ?? []) {
    const info = ix.parsed?.info;
    if (ix.program === 'system' && ix.parsed?.type === 'transfer' && info?.source === wallet && info?.destination && info.destination in got) got[info.destination] += Number(info.lamports) || 0;
  }
  return { got, at: Number(tx.blockTime ?? 0) * 1000 };
}
const newCardCode = () => {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint8Array(12));
  const c = Array.from(r, (b) => A[b % A.length]).join('');
  return `GALI-${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
};
type CardRow = { code: string; sol_lamports: number; payout_sig: string | null; payout_tx: string | null; payout_last_valid: number | null; payout_ok: boolean };
/**
 * Pay a redeemed card's SOL from the card wallet to `me`, once. The signed transfer is written on the card before it
 * is sent, and only resent with the same bytes; a new one is signed only after the old one expired without landing.
 * Returns the payout signature once it landed, else null (the app keeps waiting and asks again).
 */
async function payCard(me: string, code: string): Promise<string | null> {
  const card = cardWallet();
  if (!card) return null;
  for (let step = 0; step < 3; step++) {
    const { data: c } = await db.from('mining_cards').select('code, sol_lamports, payout_sig, payout_tx, payout_last_valid, payout_ok').eq('code', code).eq('redeemed_by', me).eq('status', 'redeemed').maybeSingle<CardRow>();
    if (!c) return null;
    if (c.payout_ok) return c.payout_sig;
    if (c.payout_sig) {
      const st = (await solRpc('getSignatureStatuses', [[c.payout_sig], { searchTransactionHistory: true }]))?.value?.[0];
      if (st && !st.err && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) {
        await db.from('mining_cards').update({ payout_ok: true }).eq('code', code).eq('payout_sig', c.payout_sig);
        return c.payout_sig;
      }
      const height = Number(await solRpc('getBlockHeight', [{ commitment: 'confirmed' }]));
      if (!st && c.payout_last_valid && height <= c.payout_last_valid) {
        await solRpc('sendTransaction', [c.payout_tx, { encoding: 'base64', skipPreflight: true, maxRetries: 2 }]).catch(() => null);
        return null;
      }
      if (st?.err) console.error('card payout failed on chain', code); // signed anew below
      else if (st) return null; // seen but not confirmed yet
    }
    // first payout, or the last one expired without landing: sign a new one and claim it before sending
    const bh = await solRpc('getLatestBlockhash', [{ commitment: 'confirmed' }]);
    const msg = transferMessage(b58dec(card.pub), b58dec(me), BigInt(c.sol_lamports), b58dec(bh.value.blockhash));
    const { tx, sig } = signedTransfer(msg, (m) => ed25519.sign(m, card.seed));
    const { data: claimed } = await db.rpc('mining_card_payout_claim', { p_code: code, p_wallet: me, p_old: c.payout_sig, p_sig: sig, p_tx: tx, p_last_valid: bh.value.lastValidBlockHeight });
    if (!claimed) continue; // someone else claimed it: read again
    await solRpc('sendTransaction', [tx, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 }]).catch((e) => console.error('card payout send', scrub(e)));
    return null;
  }
  return null;
}
/** The token's USD price from Jupiter, or null when it can't be read. */
async function usdPrice(mint: string): Promise<number | null> {
  try {
    const r = await fetch(`https://lite-api.jup.ag/price/v3?ids=${mint}`, { signal: AbortSignal.timeout(5000) });
    const p = Number((await r.json())?.[mint]?.usdPrice);
    return p > 0 && Number.isFinite(p) ? p : null;
  } catch {
    return null;
  }
}
type TokBal = { owner?: string; mint?: string; uiTokenAmount?: { amount?: string; decimals?: number } };
/** How much of `mint` the revenue wallet gained in transaction `sig`, signed by `wallet` (null: not found / failed / not theirs). */
async function tokenPayment(sig: string, wallet: string, mint: string): Promise<{ got: number; at: number } | string> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(sig)) return 'That payment does not look right.';
  let tx: { blockTime?: number; meta?: { err?: unknown; preTokenBalances?: TokBal[]; postTokenBalances?: TokBal[] }; transaction?: { message?: { accountKeys?: { pubkey: string; signer: boolean }[] } } } | null = null;
  for (let i = 0; i < 5 && !tx; i++) {
    tx = await solRpc('getTransaction', [sig, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]);
    if (!tx) await new Promise((r) => setTimeout(r, 1500));
  }
  if (!tx) return 'The payment is not on chain yet. Wait a moment and try again.';
  if (tx.meta?.err) return 'That payment failed on chain.';
  if (!(tx.transaction?.message?.accountKeys ?? []).some((k) => k.signer && k.pubkey === wallet)) return 'That payment is not from your wallet.';
  const sum = (list?: TokBal[]) => (list ?? []).filter((b) => b.owner === REVENUE_WALLET && b.mint === mint).reduce((a, b) => a + Number(b.uiTokenAmount?.amount ?? 0) / 10 ** Number(b.uiTokenAmount?.decimals ?? 0), 0);
  return { got: sum(tx.meta?.postTokenBalances) - sum(tx.meta?.preTokenBalances), at: Number(tx.blockTime ?? 0) * 1000 };
}

const MODES = new Set(['lms', 'koth', 'boss', 'waves']);
const TICKET_MS = 60 * 60_000;
/** The text a ticket signs; the app checks the same text (app/src/game/ticket.ts). */
export const ticketText = (wallet: string, id: string, exp: number) => `gali-ticket|${wallet}|${id}|${exp}`;
/** The text a skill pass signs; the app checks the same text (app/src/game/ticket.ts). */
export const skillPassText = (wallet: string, owned: string[], exp: number) => `gali-skills|${wallet}|${owned.join(',')}|${exp}`;

function ticketKey(): Uint8Array | null {
  const hex = Deno.env.get('TICKET_KEY') ?? '';
  return /^[0-9a-f]{64}$/i.test(hex) ? Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16))) : null;
}
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

/**
 * Gali Fightclub: once every wallet in a match has reported, and all name the same order, the ratings move.
 * Elo between every pair (the better finisher wins the pair), K = 32 shared across the pairs; a pair that already
 * played 5 rated matches today does not count. Reports that disagree settle the match with no change.
 */
async function settleFight(mid: string, players: string[]) {
  const { data: reps } = await db.from('fc_reports').select('wallet, ord').eq('mid', mid);
  if (!reps || reps.length < players.length) return;
  // claim it, so two last reports arriving together settle it once
  const { data: claimed } = await db.from('fc_matches').update({ settled: true }).eq('mid', mid).eq('settled', false).select('mid');
  if (!claimed?.length) return;
  const first = (reps[0].ord as string[]).join();
  if (!reps.every((r) => (r.ord as string[]).join() === first)) return;
  const ord = reps[0].ord as string[];
  const { data: rows } = await db.from('fc_ratings').select('wallet, rating, games, wins').in('wallet', ord);
  const cur = new Map((rows ?? []).map((r) => [r.wallet as string, r]));
  const R = (w: string) => Number(cur.get(w)?.rating ?? 1000);
  const delta = new Map(ord.map((w) => [w, 0]));
  const K = 32 / (ord.length - 1);
  for (let i = 0; i < ord.length; i++) {
    for (let j = i + 1; j < ord.length; j++) {
      const { data: n } = await db.rpc('fc_pair_count', { p_a: ord[i], p_b: ord[j] });
      if (Number(n ?? 0) >= 5) continue;
      const e = 1 / (1 + 10 ** ((R(ord[j]) - R(ord[i])) / 400));
      delta.set(ord[i], delta.get(ord[i])! + K * (1 - e));
      delta.set(ord[j], delta.get(ord[j])! - K * (1 - e));
    }
  }
  const now = new Date().toISOString();
  const ratings = ord.map((w, k) => {
    const c = cur.get(w);
    return { wallet: w, rating: Math.max(100, Math.round(R(w) + delta.get(w)!)), games: Number(c?.games ?? 0) + 1, wins: Number(c?.wins ?? 0) + (k === 0 ? 1 : 0), at: now };
  });
  const up = await db.from('fc_ratings').upsert(ratings, { onConflict: 'wallet' });
  if (up.error) throw up.error;
  const res = await db.from('fc_results').insert(ratings.map((r, k) => ({ mid, wallet: r.wallet, place: k + 1, delta: r.rating - R(r.wallet), rating: r.rating })));
  if (res.error) throw res.error;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  try {
    if (Number(req.headers.get('content-length') ?? 0) > 2000) return reply(413, { error: 'too big' });
    const q = await req.json();
    const me = await readPass(q?.pass);
    if (!me) return reply(401, { error: 'Sign in again' });
    const a = String(q.a ?? '');

    if (a === 'seen') {
      const { error } = await db.rpc('gali_checkin', { p_wallet: me, p_name: cleanName(q.name), p_country: req.headers.get('cf-ipcountry') }) // country code only, for admin > Players by country;
      if (error) return fail(error);
      await setBase(me).catch((e) => console.error('base', scrub(e)));
      return reply(200, { ok: true });
    }
    if (a === 'rename') {
      const name = cleanName(q.name);
      if (name.length < 2) return reply(400, { error: 'Use 2 to 14 letters, numbers, spaces, dots, dashes or underscores.' });
      const sig = q.sig ? String(q.sig) : null;
      let lamports = 0;
      if (sig) {
        const p = await namePayment(sig, me);
        if (typeof p === 'string') return reply(400, { error: p });
        lamports = p;
        // one payment buys one thing: refuse a signature already used for an AI pass, a card or by another wallet
        const { data: mine, error: ce } = await db.rpc('claim_payment_sig', { p_sig: sig, p_product: 'rename', p_wallet: me });
        if (ce) return fail(ce);
        if (mine !== true) return reply(400, { error: 'That payment was already used.' });
      }
      const { data, error } = await db.rpc('gali_rename', { p_wallet: me, p_name: name, p_sig: sig, p_lamports: lamports });
      if (error) return fail(error);
      if (data === 'pay') {
        const { data: m } = await db.from('gali_miners').select('name_changed_at').eq('wallet', me).maybeSingle();
        const next = m?.name_changed_at ? new Date(new Date(m.name_changed_at).getTime() + 30 * 86_400_000).toISOString() : null;
        return reply(402, { pay: true, lamports: NAME_FEE, to: REVENUE_WALLET, next });
      }
      if (data === 'used') return reply(400, { error: 'That payment was already used for a rename.' });
      if (data !== 'ok' && data !== 'same') return reply(400, { error: 'Could not change the name.' });
      return reply(200, { ok: true, name });
    }
    if (a === 'skills') {
      const [n, owned, row] = await Promise.all([
        db.rpc('gali_nugs', { p_wallet: me }),
        db.from('gali_skills').select('skill').eq('wallet', me),
        db.from('gali_miners').select('xp, nugs_bonus, first_seen').eq('wallet', me).maybeSingle(),
      ]);
      if (n.error || owned.error) return fail(n.error ?? owned.error);
      // testers from before NUGS came in (2026-11-18): the NUGS their XP gave them, for a one-time thank-you
      const m = row.data as { xp: number; nugs_bonus: number; first_seen: string } | null;
      const tester = m && Date.parse(m.first_seen) < Date.parse('2026-11-18T17:53:04Z') ? Math.floor(Number(m.xp) / 10) + Number(m.nugs_bonus ?? 0) : null;
      const list = (owned.data ?? []).map((r: { skill: string }) => r.skill).sort();
      // a pass: the skills this wallet owns, signed with the ticket key, so other fighters can check a loadout
      const key = ticketKey();
      const exp = Date.now() + 2 * 3600_000;
      const pass = key ? { exp, sig: b64(ed25519.sign(new TextEncoder().encode(skillPassText(me, list, exp)), key)) } : null;
      return reply(200, { ok: true, nugs: Number(n.data ?? 0), tester, owned: list, pass });
    }
    // invite friends (supabase/sql/referrals.sql): my code, my friends, and whether I can still enter someone's code
    if (a === 'refs') {
      const [list, mine, mined] = await Promise.all([
        db.rpc('gali_ref_stats', { p_wallet: me }),
        db.from('gali_referrals').select('referrer').eq('invitee', me).maybeSingle(),
        db.from('gali_rounds').select('round_id').eq('wallet', me).limit(1),
      ]);
      if (list.error) return fail(list.error);
      const friends = ((list.data ?? []) as { invitee: string; name: string | null; activated_at: string | null; earned_pts: number }[])
        .map((f) => ({ name: f.name || `${f.invitee.slice(0, 4)}…`, mining: Boolean(f.activated_at), pts: Number(f.earned_pts) }));
      let invitedBy: string | null = null;
      if (mine.data?.referrer) {
        const { data: r } = await db.from('gali_miners').select('name').eq('wallet', mine.data.referrer).maybeSingle();
        invitedBy = r?.name || `${String(mine.data.referrer).slice(0, 4)}…`;
      }
      return reply(200, { ok: true, code: me.slice(0, 8), friends, invitedBy, canEnter: !mine.data && !(mined.data ?? []).length });
    }
    if (a === 'reflink') {
      const code = String(q.code ?? '').trim();
      const { data, error } = await db.rpc('gali_ref_link', { p_invitee: me, p_code: code });
      if (error) return fail(error);
      const msg: Record<string, string> = {
        self: "That's your own code. Send it to a friend instead.",
        already: 'You are already linked to a friend.',
        old: 'Invite codes are for new miners who have not mined a round yet.',
        unknown: 'No Gali miner has that code. Check it and try again.',
      };
      if (data !== 'ok') return reply(400, { error: msg[String(data)] ?? 'Could not use that code.', reason: data });
      return reply(200, { ok: true });
    }
    if (a === 'nugsquote') {
      const pack = NUGS_PACKS[Number(q.pack)];
      const tok = PAY_MINT[String(q.token ?? '')];
      if (!pack || !tok) return reply(400, { error: 'Pick a pack and SKR or ORE.' });
      const price = await usdPrice(tok.mint);
      if (!price) return reply(503, { error: 'Could not read the price right now. Try again in a minute.' });
      const f = 10 ** tok.places;
      const amount = Math.ceil((pack.usd / price) * f) / f;
      const expires = new Date(Date.now() + QUOTE_MS).toISOString();
      const { data, error } = await db.from('gali_nugs_orders').insert({ wallet: me, pack: Number(q.pack), nugs: pack.nugs, usd: pack.usd, token: String(q.token), amount, price_usd: price, expires_at: expires }).select('id').single();
      if (error) return fail(error);
      return reply(200, { ok: true, id: data.id, token: String(q.token), amount, to: REVENUE_WALLET, nugs: pack.nugs, usd: pack.usd, expires });
    }
    if (a === 'nugsbuy') {
      const id = String(q.id ?? '');
      const sig = String(q.sig ?? '');
      if (!/^[0-9a-f-]{36}$/.test(id)) return reply(400, { error: 'No such order.' });
      const { data: o, error } = await db.from('gali_nugs_orders').select('*').eq('id', id).eq('wallet', me).maybeSingle();
      if (error) return fail(error);
      if (!o) return reply(404, { error: 'No such order.' });
      if (o.status === 'paid') {
        if (o.sig !== sig) return reply(400, { error: 'This order is already paid.' });
        const { data: n } = await db.rpc('gali_nugs', { p_wallet: me });
        return reply(200, { ok: true, nugs: Number(n ?? 0), added: Number(o.nugs) });
      }
      const pay = await tokenPayment(sig, me, PAY_MINT[o.token].mint);
      if (typeof pay === 'string') return reply(400, { error: pay });
      // paid inside the quote's 10 minutes (a little grace for a slow confirm), and at least the quoted amount
      if (pay.at && (pay.at < Date.parse(o.created_at) - 60_000 || pay.at > Date.parse(o.expires_at) + 5 * 60_000)) return reply(400, { error: 'That payment is outside this order\'s time. Message the team on the docs board with the transaction.' });
      if (pay.got + 1e-9 < Number(o.amount)) return reply(400, { error: `That payment is less than ${o.amount} ${o.token} to Gali.` });
      const { data: n, error: e2 } = await db.rpc('gali_nugs_credit', { p_order: id, p_wallet: me, p_sig: sig });
      if (e2) return reply(400, { error: e2.code === '23505' ? 'That payment was already used for another order.' : 'Could not add the NUGS. Try again.' });
      if (n === null) return reply(400, { error: 'This order is already paid.' });
      return reply(200, { ok: true, nugs: Number(n), added: Number(o.nugs) });
    }
    if (a === 'cardquote') {
      const value = Number(q.value);
      const card = cardWallet();
      if (!card) return reply(503, { error: 'Mining Cards are not on sale right now.' });
      if (!CARD_VALUES.has(value)) return reply(400, { error: 'Pick a card.' });
      const price = await usdPrice(SOL_MINT);
      if (!price) return reply(503, { error: 'Could not read the SOL price right now. Try again in a minute.' });
      const { sol, pay, fee } = cardPrice(value, price);
      const expires = new Date(Date.now() + QUOTE_MS).toISOString();
      const { data, error } = await db.from('mining_card_orders').insert({ wallet: me, value, sol_lamports: String(sol), pay_lamports: String(pay), fee_lamports: String(fee), price_usd: price, expires_at: expires }).select('id').single();
      if (error) return fail(error);
      return reply(200, { ok: true, id: data.id, value, sol_lamports: Number(sol), pay_lamports: Number(pay), fee_lamports: Number(fee), to: card.pub, feeTo: REVENUE_WALLET, expires });
    }
    if (a === 'cardbuy') {
      const id = String(q.id ?? '');
      const sig = String(q.sig ?? '');
      const card = cardWallet();
      if (!card) return reply(503, { error: 'Mining Cards are not on sale right now.' });
      if (!/^[0-9a-f-]{36}$/.test(id)) return reply(400, { error: 'No such order.' });
      const { data: o, error } = await db.from('mining_card_orders').select('*').eq('id', id).eq('wallet', me).maybeSingle();
      if (error) return fail(error);
      if (!o) return reply(404, { error: 'No such order.' });
      if (o.status === 'paid') {
        if (o.sig !== sig) return reply(400, { error: 'This order is already paid.' });
        return reply(200, { ok: true, code: o.code, value: o.value, sol_lamports: Number(o.sol_lamports) });
      }
      const pay = await solPayment(sig, me, [card.pub, REVENUE_WALLET]);
      if (typeof pay === 'string') return reply(400, { error: pay });
      if (pay.at && (pay.at < Date.parse(o.created_at) - 60_000 || pay.at > Date.parse(o.expires_at) + 5 * 60_000)) return reply(400, { error: "That payment is outside this order's time. Message the team with the transaction." });
      if (pay.got[card.pub] < Number(o.pay_lamports) || pay.got[REVENUE_WALLET] < Number(o.fee_lamports)) return reply(400, { error: 'That payment is less than this card costs.' });
      // one payment buys one thing: refuse a signature already used for a rename, an AI pass or by another wallet
      const { data: mine, error: ce } = await db.rpc('claim_payment_sig', { p_sig: sig, p_product: 'card', p_wallet: me });
      if (ce) return fail(ce);
      if (mine !== true) return reply(400, { error: 'That payment was already used.' });
      for (let k = 0; k < 3; k++) {
        const { data: code, error: e2 } = await db.rpc('mining_card_issue', { p_order: id, p_wallet: me, p_sig: sig, p_code: newCardCode() });
        if (e2?.code === '23505' && /paid_sig/.test(String(e2.message))) return reply(400, { error: 'That payment was already used for another card.' });
        if (e2?.code === '23505') continue; // code clash: draw another
        if (e2) return fail(e2);
        if (code === 'other-sig') return reply(400, { error: 'This order is already paid.' });
        if (code === 'unknown') return reply(404, { error: 'No such order.' });
        return reply(200, { ok: true, code, value: o.value, sol_lamports: Number(o.sol_lamports) });
      }
      return reply(500, { error: 'Could not issue the card. Try again.' });
    }
    // Christmas 2026 gifts in the town (sql: migrations/20261206050000_gift_smashes.sql): the server counts the
    // candies and checks each gift's 1 hour comeback and the 5 a day; 10 unlock the Santa Hat claim (nft xmas26)
    if (a === 'candies') {
      const { data, error } = await db.rpc('gift_candies', { p_wallet: me, p_event: 'xmas26' });
      if (error) return fail(error);
      return reply(200, { ok: true, ...(data as Record<string, unknown>) });
    }
    if (a === 'gift') {
      const gift = String(q.gift ?? '');
      if (!/^[a-z0-9]{1,12}$/.test(gift)) return reply(400, { error: 'No such gift.' });
      const { data, error } = await db.rpc('gift_smash', { p_wallet: me, p_event: 'xmas26', p_gift: gift });
      if (error) return fail(error);
      return reply(200, data);
    }
    if (a === 'rewards') {
      const { data, error } = await db.rpc('gali_rewards_state', { p_wallet: me });
      return error ? fail(error) : reply(200, { ok: true, ...data });
    }
    if (a === 'reward') {
      const kind = q.kind === 'day' || q.kind === 'week' || q.kind === 'month' ? q.kind : null;
      if (!kind) return reply(400, { error: 'No such reward.' });
      const { data, error } = await db.rpc('gali_reward_claim', { p_wallet: me, p_kind: kind });
      if (error) return fail(error);
      const r = (data as { r: string; added?: number; step?: number }).r;
      if (r === 'claimed') return reply(400, { error: 'Already claimed. Come back after 00:00 UTC.' });
      if (r === 'locked') return reply(400, { error: 'Not unlocked yet. Claim more daily rewards first.' });
      if (r !== 'ok') return reply(400, { error: 'Check in to Gali first.' });
      const { data: st } = await db.rpc('gali_rewards_state', { p_wallet: me });
      return reply(200, { ok: true, added: (data as { added: number }).added, ...st });
    }
    if (a === 'buyskill') {
      const skill = String(q.skill ?? '');
      if (!/^[a-z]{3,12}$/.test(skill)) return reply(400, { error: 'No such skill.' });
      const { data, error } = await db.rpc('gali_buy_skill', { p_wallet: me, p_skill: skill });
      if (error) return fail(error);
      if (data === 'short') return reply(400, { error: 'Not enough NUGS yet. Play rounds and fights to earn more.' });
      if (data === 'unknown') return reply(400, { error: 'That skill is not for sale.' });
      const { data: n } = await db.rpc('gali_nugs', { p_wallet: me });
      return reply(200, { ok: true, skill, nugs: Number(n ?? 0), owned: data === 'owned' });
    }
    // Gali Tester Cup (sql/tester-cup.sql): my entry and current match, sign up with an X handle, or drop out
    if (a === 'cup') {
      const { data, error } = await db.rpc('cup_me', { p_wallet: me });
      if (error) return fail(error);
      return reply(200, { ok: true, cup: data });
    }
    if (a === 'cupjoin' || a === 'cupleave') {
      const { data: ev } = await db.from('cup_events').select('id').order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (!ev) return reply(400, { error: 'There is no cup right now.' });
      const { data: r, error } = a === 'cupjoin'
        ? await db.rpc('cup_join', { p_event: ev.id, p_wallet: me, p_x: String(q.x ?? '') })
        : await db.rpc('cup_leave', { p_event: ev.id, p_wallet: me });
      if (error) return fail(error);
      if (r === 'bad') return reply(400, { error: 'Type your X handle: letters, numbers and _ only, up to 15.' });
      if (r === 'taken') return reply(400, { error: 'Someone else signed up with that X handle.' });
      if (r === 'closed') return reply(400, { error: 'Sign-ups are closed.' });
      const { data } = await db.rpc('cup_me', { p_wallet: me });
      return reply(200, { ok: true, cup: data });
    }
    // "Skip expensive rounds" for autopilot (sql/skip-expensive.sql); the autopilot function reads it each run
    if (a === 'prefs') {
      const { data, error } = await db.from('gali_autopilot_prefs').select('skip_expensive').eq('wallet', me).maybeSingle();
      if (error) return fail(error);
      return reply(200, { ok: true, skipExpensive: Boolean(data?.skip_expensive) });
    }
    if (a === 'setprefs') {
      const skip = q.skipExpensive === true;
      const { error } = await db.from('gali_autopilot_prefs').upsert({ wallet: me, skip_expensive: skip, updated_at: new Date().toISOString() });
      if (error) return fail(error);
      return reply(200, { ok: true, skipExpensive: skip });
    }
    if (a === 'cards') {
      const [mine, used] = await Promise.all([
        db.from('mining_cards').select('code, value, sol_lamports, bought_at').eq('owner', me).eq('status', 'unused').order('bought_at', { ascending: false }).limit(50),
        db.from('mining_cards').select('code, value, sol_lamports, redeemed_at, payout_sig, payout_ok').eq('redeemed_by', me).order('redeemed_at', { ascending: false }).limit(20),
      ]);
      if (mine.error || used.error) return fail(mine.error ?? used.error);
      // a redeemed card still waiting for its SOL: try the payout again (it never pays twice)
      const redeemed = await Promise.all((used.data ?? []).map(async (c) => {
        const sig = c.payout_ok ? c.payout_sig : await payCard(me, c.code).catch(() => null);
        return { code: c.code, value: c.value, sol_lamports: c.sol_lamports, redeemed_at: c.redeemed_at, payout_sig: sig };
      }));
      return reply(200, { ok: true, unused: mine.data, redeemed });
    }
    if (a === 'redeem') {
      const code = String(q.code ?? '').toUpperCase();
      if (!/^GALI-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) return reply(400, { error: 'That code does not look right. It reads GALI-XXXX-XXXX-XXXX.' });
      const { data, error } = await db.rpc('mining_card_redeem', { p_wallet: me, p_code: code });
      if (error) return fail(error);
      if (data?.error === 'used') return reply(400, { error: 'This card was already used.' });
      if (data?.error) return reply(400, { error: 'No card has that code.' });
      const payout = await payCard(me, code).catch((e) => { console.error('card payout', scrub(e)); return null; });
      return reply(200, { ok: true, code, value: data.value, sol_lamports: data.sol_lamports, rewards: data.rewards, payout });
    }
    if (a === 'round') {
      const round = BigInt(int(q.round, 0, Number.MAX_SAFE_INTEGER));
      const { current, miner, round: r } = await readMinerRound(me);
      // ORE's miner only holds its last round: a round already replaced by a newer deploy can't be checked any more
      if (!miner || miner.roundId !== round || round >= current || !r || r.id !== round) return reply(200, { ok: false, reason: 'not checkable' });
      const s = scoreRound(miner.deployed, r.entropy, r.motherlode);
      if (!s) return reply(200, { ok: false, reason: 'nothing to score' });
      const { data, error } = await db.rpc('gali_score_round', { p_wallet: me, p_round: Number(round), p_covered: s.covered, p_won: s.won, p_motherlode: s.motherlode, p_points: s.points, p_xp: s.xp });
      return error ? fail(error) : reply(200, { ok: true, scored: data === true, ...s });
    }
    if (a === 'bonus') {
      const { data, error } = await db.rpc('gali_bonus_xp', { p_wallet: me, p_n: int(q.n, 0, 100) });
      return error ? fail(error) : reply(200, { ok: true, added: data ?? 0 });
    }
    if (a === 'cave') {
      const { data, error } = await db.rpc('gali_cave_xp', { p_wallet: me, p_n: int(q.n, 0, 100) });
      return error ? fail(error) : reply(200, { ok: true, added: data ?? 0 });
    }
    if (a === 'ore') {
      const { miner } = await readMinerRound(me);
      if (!miner) return reply(200, { ok: false });
      const ore = Number(miner.lifetimeRewardsOre) / 1e11;
      const { error } = await db.rpc('gali_ore_seen', { p_wallet: me, p_ore: Math.round(ore * 1e6) / 1e6 });
      return error ? fail(error) : reply(200, { ok: true });
    }
    if (a === 'ticket') {
      const key = ticketKey();
      if (!key) return reply(503, { error: 'Arena tickets are off' });
      const id = String(q.id ?? '');
      if (!/^[1-9A-HJ-NP-Za-km-z]{8}[a-z0-9]{4}$/.test(id) || !id.startsWith(me.slice(0, 8))) return reply(400, { error: 'bad id' });
      const { miner } = await readMinerRound(me);
      if (!miner) return reply(403, { error: 'Play one live round to host arena matches' });
      const exp = Date.now() + TICKET_MS;
      const sig = ed25519.sign(new TextEncoder().encode(ticketText(me, id, exp)), key);
      return reply(200, { ok: true, exp, sig: b64(sig) });
    }
    if (a === 'ko') {
      if (!isWallet(q.killer) || q.killer === me || !SCOPES.has(q.scope)) return reply(400, { error: 'bad report' });
      const { error } = await db.from('brawl_kos').insert({ killer: q.killer, victim: me, scope: q.scope });
      return error ? fail(error) : reply(200, { ok: true });
    }
    if (a === 'win') {
      const players = int(q.players, 1, 12);
      if (!MODES.has(q.mode) || (players < 2 && q.mode !== 'boss' && q.mode !== 'waves')) return reply(400, { error: 'bad report' });
      const { error } = await db.from('brawl_wins').insert({ winner: me, host: me, mode: q.mode, players });
      return error ? fail(error) : reply(200, { ok: true });
    }
    if (a === 'fight') {
      const mid = String(q.mid ?? '');
      const mode = q.mode === '1v1' || q.mode === 'ffa' ? q.mode : null;
      const ord: string[] = Array.isArray(q.ord) ? q.ord.map((w: unknown) => String(w)) : [];
      if (!/^[A-Za-z0-9-]{6,64}$/.test(mid) || !mode || ord.length < 2 || ord.length > 4 || !ord.every(isWallet) || new Set(ord).size !== ord.length || !ord.includes(me)) return reply(400, { error: 'bad report' });
      const { count } = await db.from('fc_reports').select('mid', { count: 'exact', head: true }).eq('wallet', me).gt('at', new Date(Date.now() - 86_400_000).toISOString());
      if ((count ?? 0) >= 120) return reply(200, { ok: false, reason: 'daily limit' });
      const players = [...ord].sort();
      // the first report fixes who was in the match; later ones must name the same wallets
      const ins = await db.from('fc_matches').upsert({ mid, mode, players }, { onConflict: 'mid', ignoreDuplicates: true });
      if (ins.error) return fail(ins.error);
      const { data: m, error } = await db.from('fc_matches').select('players, settled, at, mode').eq('mid', mid).single();
      if (error || !m) return fail(error);
      if ((m.players as string[]).join() !== players.join() || m.mode !== mode) return reply(200, { ok: false, reason: 'players differ' });
      if (Date.now() - Date.parse(m.at) > 15 * 60_000) return reply(200, { ok: false, reason: 'too late' });
      const rep = await db.from('fc_reports').upsert({ mid, wallet: me, ord }, { onConflict: 'mid,wallet', ignoreDuplicates: true });
      if (rep.error) return fail(rep.error);
      if (!m.settled) await settleFight(mid, players).catch((e) => console.error('settle', scrub(e)));
      const { data: mine } = await db.from('fc_results').select('delta, rating, place').eq('mid', mid).eq('wallet', me).maybeSingle();
      return reply(200, { ok: true, settled: Boolean(mine), ...(mine ?? {}) });
    }
    if (a === 'tip') {
      const body = String(q.body ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
      if (body.length < 8 || body.length > 200) return reply(400, { error: 'Tips are 8 to 200 characters.' });
      if (/https?:|www\.|\.(com|io|xyz|gg|lol|app|net|org)\b|t\.me\//i.test(body)) return reply(400, { error: 'No links in tips.' });
      const { data: miner } = await db.from('gali_miners').select('name').eq('wallet', me).maybeSingle();
      const name = cleanName(miner?.name);
      if (!name) return reply(403, { error: 'Pick a Gali name first.' });
      const { count } = await db.from('gali_uni_tips').select('id', { count: 'exact', head: true }).eq('wallet', me).gt('at', new Date(Date.now() - 86_400_000).toISOString());
      if ((count ?? 0) >= 3) return reply(429, { error: 'That is 3 tips today. Share more tomorrow.' });
      const { data, error } = await db.from('gali_uni_tips').insert({ wallet: me, name, body }).select('id').single();
      return error ? fail(error) : reply(200, { ok: true, id: data.id });
    }
    if (a === 'tipvote') {
      const id = int(q.id, 1, Number.MAX_SAFE_INTEGER);
      const kind = q.kind === 'up' || q.kind === 'report' ? q.kind : null;
      if (!kind) return reply(400, { error: 'bad vote' });
      const { data: tip } = await db.from('gali_uni_tips').select('wallet').eq('id', id).maybeSingle();
      if (!tip) return reply(404, { error: 'That tip is gone.' });
      if (tip.wallet === me) return reply(400, { error: 'That one is yours.' });
      const { data, error } = await db.rpc('gali_tip_vote', { p_tip: id, p_wallet: me, p_kind: kind });
      return error ? fail(error) : reply(200, { ok: true, counted: data === true });
    }
    if (a === 'chat') {
      const mid = String(q.mid ?? '');
      const sender = String(q.sender ?? '');
      const name = cleanName(q.name);
      const body = cleanBody(q.body);
      if (!/^[a-z0-9-]{4,40}$/.test(mid) || sender.length < 1 || sender.length > 16 || name.length < 2 || !body) return reply(400, { error: 'bad line' });
      const { error } = await db.from('lobby_chat').insert({ mid, sender, name, body, wallet: me });
      return error ? fail(error) : reply(200, { ok: true });
    }
    return reply(400, { error: 'unknown action' });
  } catch (e) {
    return fail(e);
  }
});
