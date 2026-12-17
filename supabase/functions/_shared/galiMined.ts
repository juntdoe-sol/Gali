// Was this round mined in Gali, or on ORE's own site by someone who also plays Gali? Read from the chain, so no app can
// claim it. Every deploy the Gali app makes pays Gali's 1% to the revenue wallet: in the deploy itself, or for autopilot
// in the transaction that starts (or tops up) the automation. Pure: the RPC call and the PDA function are passed in.
import { b58dec } from './cardPay.ts';

export const REVENUE_WALLET = 'HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw';
/** Gali's retired AI mining key: it only ever played automations made in Gali. */
const AI_EXECUTOR = '24k5E2QeRzEMcxMATQC9uS9tiV5sPxX19rD4eBQoHtmR';
const ORE_PROGRAM = 'oreV3EG1i9BEgiAJ8b177Z2S2rMarzak4NMv1kULvWv';
const PAGE = 1000;

export type Call = (method: string, params: unknown[]) => Promise<any>;
interface Keys { miner: string; automation: string; round: string }
interface Sig { signature: string; slot: number; err: unknown }
type Ix = { programId?: string; program?: string; accounts?: string[]; data?: string; parsed?: { type?: string; info?: { source?: string; destination?: string; lamports?: number } } };

const sigs = (call: Call, a: string, before?: string): Promise<Sig[]> =>
  call('getSignaturesForAddress', [a, { limit: PAGE, ...(before ? { before } : {}), commitment: 'finalized' }]);
const opOf = (ix: Ix) => { try { return ix.programId === ORE_PROGRAM && ix.data ? b58dec(ix.data)[0] : -1; } catch { return -1; } };
const paysGali = (ixs: Ix[], wallet: string) =>
  ixs.some((ix) => ix.program === 'system' && ix.parsed?.type === 'transfer' && ix.parsed.info?.source === wallet && ix.parsed.info.destination === REVENUE_WALLET && Number(ix.parsed.info.lamports) > 0);
const read = async (call: Call, sig: string) => {
  const tx = await call('getTransaction', [sig, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
  return tx && !tx.meta?.err ? { ixs: (tx.transaction?.message?.instructions ?? []) as Ix[], signers: ((tx.transaction?.message?.accountKeys ?? []) as { pubkey: string; signer: boolean }[]).filter((k) => k.signer).map((k) => k.pubkey) } : null;
};

/** True or false once known; null when the chain's history could not answer (asked again later). */
export async function minedInGali(call: Call, wallet: string, k: Keys): Promise<boolean | null> {
  // the wallet's deploys in this round: transactions that touch both its miner account and the round account
  const round: Sig[] = [];
  for (let before: string | undefined, i = 0; i < 5; i++) {
    const p = await sigs(call, k.round, before);
    round.push(...p);
    if (p.length < PAGE) break;
    before = p[p.length - 1].signature;
  }
  if (!round.length) return null;
  const inRound = new Set(round.filter((s) => !s.err).map((s) => s.signature));
  const oldest = round[round.length - 1].slot;
  const mine: string[] = [];
  for (let before: string | undefined = round[0].signature, i = 0; i < 12; i++) {
    const p: Sig[] = await sigs(call, k.miner, before);
    const found = p.filter((s) => inRound.has(s.signature)).map((s) => s.signature);
    // the round's own history starts long before it is played, so stop a page after the wallet's part ends
    if (mine.length && !found.length) break;
    mine.push(...found);
    if (p.length < PAGE || p[p.length - 1].slot < oldest) break;
    before = p[p.length - 1].signature;
  }
  let deploy: string | null = null;
  for (const s of mine.slice(0, 12)) {
    const tx = await read(call, s);
    if (!tx || !tx.ixs.some((ix) => opOf(ix) === 6 && ix.accounts?.[1] === wallet && ix.accounts?.[6] === k.round)) continue;
    if (tx.signers.includes(AI_EXECUTOR) || paysGali(tx.ixs, wallet)) return true;
    // signed by the player with no fee to Gali: mined somewhere else
    if (!tx.signers.includes(wallet)) deploy = s;
    else return false;
  }
  if (!deploy) return null;
  // pressed by an executor: the player's automation decides. The newest one they set up before this deploy must have paid Gali
  for (let before: string = deploy, i = 0; i < 3; i++) {
    const [auto, own] = await Promise.all([sigs(call, k.automation, before), sigs(call, REVENUE_WALLET, before)]);
    const paid = new Set(own.map((s) => s.signature));
    for (const s of auto.filter((x) => !x.err && paid.has(x.signature))) {
      const tx = await read(call, s.signature);
      if (tx && tx.ixs.some((ix) => opOf(ix) === 0) && paysGali(tx.ixs, wallet)) return true;
    }
    if (auto.length < PAGE) return false;
    before = auto[auto.length - 1].signature;
  }
  return false;
}

/* ---------- the jackpot's stricter check, for one round ---------- */

const bitsOf = (m: bigint) => {
  let n = 0n;
  for (let i = 0n; i < 25n; i++) if (m & (1n << i)) n++;
  return n;
};
const u64le = (d: Uint8Array, o: number) => {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(d[o + i] ?? 0);
  return v;
};
/** Lamports this transaction sent from `wallet` to Gali's revenue wallet. */
const paidToGali = (ixs: Ix[], wallet: string) =>
  ixs.reduce((sum, ix) => sum + (ix.program === 'system' && ix.parsed?.type === 'transfer' && ix.parsed.info?.source === wallet && ix.parsed.info.destination === REVENUE_WALLET ? BigInt(ix.parsed.info.lamports ?? 0) : 0n), 0n);
/**
 * The least fee that counts as Gali's. Gali charges 1% now (app/src/chain/light.ts platformFee), 0.25% before
 * 25 Nov 2026, and older app builds still in players' hands send 0.25%: the floor is the lowest rate Gali has charged.
 */
const GALI_FEE_FLOOR_BPS = 25n;
const onePercent = (lamports: bigint) => (lamports * GALI_FEE_FLOOR_BPS) / 10_000n;

/**
 * Did this automation setup (or top-up) pay Gali's 1% on every round it funds? The app charges 1% of
 * amount x squares x rounds, where rounds = deposit / (amount x squares + executor fee) (app/src/chain/ore/tx.ts).
 * A Random automation's mask may be a count of squares or a bitmask: the smaller requirement of the two is used.
 */
export function setupPaid(ixData: string, ixs: Ix[], wallet: string): boolean {
  let d: Uint8Array;
  try { d = b58dec(ixData); } catch { return false; }
  const amount = u64le(d, 1), deposit = u64le(d, 9), fee = u64le(d, 17), mask = u64le(d, 25), strategy = d[33];
  const paid = paidToGali(ixs, wallet);
  if (paid <= 0n) return false;
  const counts = new Set([bitsOf(mask)]);
  if (strategy === 0 && mask >= 1n && mask <= 25n) counts.add(mask);
  let need: bigint | null = null;
  for (const n of counts) {
    const perRound = amount * n + fee;
    const rounds = perRound > 0n ? deposit / perRound : 0n;
    if (rounds < 1n) continue; // funds no whole round: nothing a fee could be 1% of
    const r = onePercent(amount * n * rounds);
    if (need === null || r < need) need = r;
  }
  return need !== null && paid >= need;
}

/** An automate instruction that closes the automation (the app's Stop): its executor is the default key. */
export const closesAutomation = (accounts: string[] | undefined) => accounts?.[2] === '11111111111111111111111111111111';

/**
 * Was every deploy `wallet` made in this round made through Gali? For the jackpot, which pays real tokens, so it is
 * stricter than minedInGali:
 * - the player's own deploy must pay Gali's 1% of what the transaction deployed (a 1-lamport tip does not count);
 * - a deploy pressed by an executor (Gali's server, the player's phone, anyone) counts only if the newest automation
 *   setup or top-up at or before it paid Gali's 1% on every round it funds (`setupBefore`, from gali-ore's in-order
 *   history: gali_auto_setups);
 * - one deploy made elsewhere in the same round makes the answer no.
 *
 * `from`..`to` (unix seconds) must cover the round. True or false once known; null when the chain or the setup record
 * could not answer yet (a transaction that could not be read, history too long to walk), and the caller asks again.
 */
export async function minedInGaliRound(
  call: Call, wallet: string, k: Keys, from: number, to: number,
  setupBefore: (slot: number) => Promise<boolean | null>,
): Promise<boolean | null> {
  const inWindow: (Sig & { blockTime?: number | null })[] = [];
  let reached = false;
  for (let before: string | undefined, i = 0; i < 10; i++) {
    const p = (await call('getSignaturesForAddress', [k.miner, { limit: PAGE, ...(before ? { before } : {}), commitment: 'finalized' }])) as (Sig & { blockTime?: number | null })[];
    for (const s of p) {
      const t = s.blockTime ?? null;
      if (t !== null && t < from) { reached = true; break; }
      if (!s.err && (t === null || t <= to)) inWindow.push(s);
    }
    if (reached || p.length < PAGE) { reached = true; break; }
    before = p[p.length - 1].signature;
  }
  if (!reached) return null;
  let deploys = 0;
  let unknown = false;
  for (const s of inWindow) {
    const tx = await read(call, s.signature);
    if (!tx) { unknown = true; continue; }
    const mine = tx.ixs.filter((x) => opOf(x) === 6 && x.accounts?.[1] === wallet && x.accounts?.[6] === k.round);
    if (!mine.length) continue;
    deploys++;
    let gali: boolean | null;
    if (tx.signers.includes(wallet)) {
      // the player's own deploy: Gali's fee in the same transaction, at least 1% of everything it deployed
      const deployed = mine.reduce((sum, ix) => {
        const d = b58dec(ix.data ?? '');
        return sum + u64le(d, 1) * bitsOf(u64le(d, 9) & 0x1ffffffn);
      }, 0n);
      const paid = paidToGali(tx.ixs, wallet);
      gali = deployed > 0n && paid > 0n && paid >= onePercent(deployed);
    } else if (tx.signers.includes(AI_EXECUTOR)) gali = true; // retired; it only ever played automations made in Gali
    else gali = await setupBefore(s.slot);
    if (gali === false) return false;
    if (gali === null) unknown = true;
  }
  if (unknown || !deploys) return null;
  return true;
}
