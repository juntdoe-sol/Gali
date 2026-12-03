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
