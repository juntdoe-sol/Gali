/**
 * The Clan Pool (docs/CLANS.md): members pool SOL, the server mines ORE's 10 solo spots with it, the ORE stays unclaimed
 * and earns refined ORE, and each member claims their own share any time.
 */
import { txCard } from './txNotice';
import { loadChain } from '../chain/lazy';
import { clanAsk } from './clans';
import { needPass, onPlayPass, playWallet } from './play';
import { loadJson, saveJson } from './storage';
import { poolAddressOk } from './ticket';

/** On only in builds that say so: the pool stays hidden until it is tested and reviewed. */
export const CLAN_POOL_ON = process.env.EXPO_PUBLIC_CLAN_POOL === '1' || testLink();
/** The team's test before launch: opening the web game with #pooltest shows the pool in that browser only (#pooltest-off hides it). */
function testLink(): boolean {
  try {
    if (location.hash === '#pooltest') localStorage.setItem('gali-pooltest', '1');
    if (location.hash === '#pooltest-off') localStorage.removeItem('gali-pooltest');
    return localStorage.getItem('gali-pooltest') === '1';
  } catch {
    return false; // Android, or storage blocked
  }
}
export const LAMPORTS = 1e9;
export const ROUND_CHOICES = [100, 200, 500, 1000, 2500] as const;

export interface PoolRound { round: number; stake: number; fee: number; net: number; ore: string; solo: boolean; at: string }
export interface PoolView {
  clan: number; name: string; tag: string; logo: string | null; mine: boolean; owner: boolean; address: string; sig: string; active: boolean;
  /** lamports that open the pool, and what its owner can't take out (the server decides) */
  min: number; lock: number;
  lamports: number; bps: number; skip: boolean; ore: string | number; stake: number; units: string; allUnits: string; waiting: number; claiming: boolean;
  payouts: { kind: 'sol' | 'ore'; amount: string; status: string; sig: string | null }[];
  stakes: { wallet: string; lamports: number }[] | null;
  rounds: PoolRound[] | null;
}
export async function poolViews(): Promise<PoolView[] | string> {
  const r = await clanAsk<{ pools: PoolView[] }>('pool');
  return r.ok ? r.pools : r.error;
}

/** This wallet's ORE in the pool now: the whole, what a full claim pays after ORE's 10% on the unrefined part and the owner's 1%. */
export async function poolOre(p: PoolView): Promise<{ total: number; net: number } | null> {
  const share = Number(p.allUnits) > 0 ? Number(p.units) / Number(p.allUnits) : 0;
  if (!share) return { total: 0, net: 0 };
  try {
    const board = await import('../chain/board');
    const { PublicKey } = await loadChain();
    const s = await board.fetchOreStats(new PublicKey(p.address));
    return { total: (s.unrefined + s.refined) * share, net: (s.unrefined * 0.9 + s.refined) * share * (p.owner ? 1 : 0.99) };
  } catch {
    return null;
  }
}

interface Pending { wallet: string; clan: number; sig: string }
const KEY = 'gali-clan-deposits-v1';
const load = () => loadJson<{ list: Pending[] }>(KEY, { list: [] }).then((x) => x.list);
/** Tell the server about a payment until it counts it. Kept on this device, so closing the app never loses a deposit. */
async function report(p: Pending, tries: number): Promise<string | null> {
  let last = '';
  for (let i = 0; i < tries; i++) {
    const r = await clanAsk('deposit', { clan: p.clan, sig: p.sig });
    if (r.ok) {
      saveJson(KEY, { list: (await load()).filter((x) => x.sig !== p.sig) }, 0);
      return null;
    }
    last = r.error;
    if (!/not final yet|No connection|Something went wrong/.test(last)) break;
    await new Promise((ok) => setTimeout(ok, 4000));
  }
  return last;
}
/** Put SOL in the pool. Null when it counts, else the message to show. */
export async function depositSol(p: PoolView, lamports: number): Promise<string | null> {
  const no = await needPass();
  if (no) return no;
  const wallet = playWallet();
  if (!wallet) return 'Sign in first.';
  if (!poolAddressOk(p.clan, p.address, p.sig)) return 'This pool address could not be checked. Nothing was sent.';
  let sig: string;
  try {
    sig = await (await loadChain()).payClanPool(p.address, lamports, wallet);
  } catch (e) {
    // sent, but not confirmed in time: keep the signature, so it still counts
    const s = (e as { signature?: unknown })?.signature;
    if (typeof s !== 'string') return txCard('Deposit', e) ?? (e instanceof Error ? e.message : 'The payment did not go through.');
    sig = s;
  }
  const one: Pending = { wallet, clan: p.clan, sig };
  saveJson(KEY, { list: [...(await load()), one] }, 0);
  const err = await report(one, 12);
  return err ? `${err} If your wallet shows the SOL as sent, it is added by itself within a few minutes.` : null;
}
onPlayPass((w) => {
  if (w && CLAN_POOL_ON) void load().then(async (l) => { for (const p of l) if (p.wallet === w) await report(p, 2); });
});

/** Pick a picture and make it the clan's logo. Null when done or cancelled, else the message. */
export async function pickLogo(): Promise<string | null> {
  const image = await (await import('./pickImage')).pickImage();
  if (image === null) return null;
  if (image.length > 400_000) return 'Use a picture under 300 KB.';
  const r = await clanAsk('logo', { image });
  return r.ok ? null : r.error;
}
