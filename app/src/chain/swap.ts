/**
 * Swaps between SOL, ORE and SKR through Jupiter (the email wallet, ui/MyWallet.tsx). Gali takes no fee. Jupiter's API
 * only suggests: what it hands back is checked here (checkSwap) before anything is signed, and the chain itself refuses
 * a swap that would pay less than the minimum the player was shown.
 */
import { Buffer } from 'buffer';

export type SwapToken = 'SOL' | 'ORE' | 'SKR';
export const SWAP_TOKENS: Record<SwapToken, { mint: string; dec: number }> = {
  SOL: { mint: 'So11111111111111111111111111111111111111112', dec: 9 },
  ORE: { mint: 'oreoU2P8bN6jkk3jbaiVxYnG1dCXcYxwhwyK9jSybcp', dec: 11 },
  SKR: { mint: 'SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3', dec: 6 },
};
const API = 'https://api.jup.ag/swap/v1';
const SLIPPAGE_BPS = 100;
/** the most a swap may add for speed */
export const SWAP_MAX_PRIORITY = 300_000;
const SYSTEM = '11111111111111111111111111111111';
const BUDGET = 'ComputeBudget111111111111111111111111111111';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const JUP = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';

export interface SwapIx { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string }
export interface SwapQuote { from: SwapToken; to: SwapToken; inRaw: string; outRaw: string; minRaw: string; out: number; min: number; /** how far the swap itself moves the price, percent */ impact: number; raw: unknown }
export interface SwapPlan { ixs: SwapIx[]; tables: string[] }

/** "1.25" in a token's smallest unit, without going through a float. */
export function toRaw(amount: string, dec: number): bigint {
  const m = /^(\d*)\.?(\d*)$/.exec(amount.trim());
  if (!m || (!m[1] && !m[2])) return 0n;
  return BigInt((m[1] || '0') + m[2].slice(0, dec).padEnd(dec, '0'));
}

async function call(path: string, init?: RequestInit) {
  const stop = new AbortController();
  const t = setTimeout(() => stop.abort(), 12_000);
  try {
    const r = await fetch(`${API}${path}`, { ...init, signal: stop.signal });
    if (r.status === 429) throw new Error('Too many price checks. Wait a few seconds.');
    const j = (await r.json().catch(() => null)) as Record<string, unknown> | null;
    if (!r.ok || !j) throw new Error(j?.errorCode === 'NO_ROUTES_FOUND' || j?.errorCode === 'COULD_NOT_FIND_ANY_ROUTE' ? 'No swap found for that amount.' : 'The swap service did not answer. Try again.');
    return j;
  } catch (e) {
    if (e instanceof Error && /^(Too many|No swap|The swap)/.test(e.message)) throw e;
    throw new Error('The swap service did not answer. Try again.');
  } finally {
    clearTimeout(t);
  }
}

export async function swapQuote(from: SwapToken, to: SwapToken, amount: string): Promise<SwapQuote> {
  const a = SWAP_TOKENS[from], b = SWAP_TOKENS[to];
  const inRaw = toRaw(amount, a.dec);
  if (from === to || inRaw <= 0n) throw new Error('Enter an amount.');
  const q = await call(`/quote?inputMint=${a.mint}&outputMint=${b.mint}&amount=${inRaw}&slippageBps=${SLIPPAGE_BPS}&maxAccounts=40`);
  if (q.inputMint !== a.mint || q.outputMint !== b.mint || q.inAmount !== String(inRaw) || q.swapMode !== 'ExactIn' || q.platformFee) throw new Error('The swap service did not answer. Try again.');
  const outRaw = String(q.outAmount), minRaw = String(q.otherAmountThreshold);
  if (!/^\d+$/.test(outRaw) || !/^\d+$/.test(minRaw) || BigInt(minRaw) <= 0n || BigInt(minRaw) * 1000n < BigInt(outRaw) * 985n) throw new Error('The swap service did not answer. Try again.');
  return { from, to, inRaw: String(inRaw), outRaw, minRaw, out: Number(outRaw) / 10 ** b.dec, min: Number(minRaw) / 10 ** b.dec, impact: Math.abs(Number(q.priceImpactPct) || 0) * 100, raw: q };
}

export async function swapPlan(q: SwapQuote, owner: string): Promise<SwapPlan> {
  const j = await call('/swap-instructions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ quoteResponse: q.raw, userPublicKey: owner, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 200_000, priorityLevel: 'high' } } }),
  });
  const list = (v: unknown) => (Array.isArray(v) ? (v as SwapIx[]) : []);
  const one = (v: unknown) => (v ? [v as SwapIx] : []);
  return {
    ixs: [...list(j.computeBudgetInstructions), ...list(j.setupInstructions), ...one(j.swapInstruction), ...one(j.cleanupInstruction)],
    tables: (Array.isArray(j.addressLookupTableAddresses) ? j.addressLookupTableAddresses : []) as string[],
  };
}

const u64 = (b: Uint8Array, at: number) => {
  let n = 0n;
  for (let i = 7; i >= 0; i--) n = (n << 8n) | BigInt(b[at + i]);
  return n;
};

/**
 * Throws unless the swap is exactly: the speed fee (capped), the player's own token accounts, SOL wrapped into the
 * player's own account (never more than the amount), one Jupiter swap that takes `in` and pays at least `min` into the player's
 * own account, and the wrapped SOL closed back to the player. `mine` gives the player's own account for a mint.
 */
export function checkSwap(plan: SwapPlan, q: SwapQuote, owner: string, mine: (mint: string) => string) {
  const no = () => new Error('This swap does something unexpected. Not signed.');
  const wsol = mine(SWAP_TOKENS.SOL.mint);
  const src = mine(SWAP_TOKENS[q.from].mint), dst = mine(SWAP_TOKENS[q.to].mint);
  let swaps = 0, wraps = 0, units = 1_400_000n, price = 0n;
  for (const ix of plan.ixs) {
    const k = ix.accounts, d = Uint8Array.from(Buffer.from(ix.data, 'base64'));
    if (k.some((a) => a.isSigner && a.pubkey !== owner)) throw no();
    if (ix.programId === BUDGET) {
      if (d[0] === 2 && d.length === 5) units = BigInt(d[1] + d[2] * 256 + d[3] * 65536 + d[4] * 16777216);
      else if (d[0] === 3 && d.length === 9) price = u64(d, 1);
      else if (d[0] !== 4 || d.length !== 5) throw no();
    } else if (ix.programId === ATA) {
      // make an account that is the player's own
      if (d.length > 1 || (d.length === 1 && d[0] !== 1) || k[2]?.pubkey !== owner || k[1]?.pubkey !== mine(k[3]?.pubkey ?? '')) throw no();
    } else if (ix.programId === SYSTEM) {
      if (d.length !== 12 || d[0] !== 2 || d[1] || d[2] || d[3] || q.from !== 'SOL' || k[0]?.pubkey !== owner || k[1]?.pubkey !== wsol || u64(d, 4) > BigInt(q.inRaw) || ++wraps > 1) throw no();
    } else if (ix.programId === TOKEN) {
      const sync = d.length === 1 && d[0] === 17 && k[0]?.pubkey === wsol;
      const close = d.length === 1 && d[0] === 9 && k[0]?.pubkey === wsol && k[1]?.pubkey === owner && k[2]?.pubkey === owner;
      if (!sync && !close) throw no();
    } else if (ix.programId === JUP) {
      // Only route layouts we know, with the player's own accounts pinned in their exact slots (so the output cannot be
      // sent to any other account), and the signed amounts at the end of the data.
      const at = JUP_ROUTES[Buffer.from(d.subarray(0, 8)).toString('hex')];
      const slot = (i: number) => k[i]?.pubkey;
      if (++swaps > 1 || !at || slot(at.authority) !== owner) throw no();
      if (slot(at.source) !== src || !k[at.source].isWritable || slot(at.dest) !== dst || !k[at.dest].isWritable) throw no();
      if (slot(at.destMint) !== SWAP_TOKENS[q.to].mint) throw no();
      if (at.sourceMint !== undefined && slot(at.sourceMint) !== SWAP_TOKENS[q.from].mint) throw no();
      // route's optional second destination: must be unset (Jupiter's own id) or the player's own account
      if (at.altDest !== undefined && slot(at.altDest) !== JUP && slot(at.altDest) !== dst) throw no();
      if (!routeOk(d, q)) throw no();
    } else throw no();
  }
  if (swaps !== 1 || (units * price) / 1_000_000n > BigInt(SWAP_MAX_PRIORITY)) throw no();
}

/**
 * Jupiter v6 exact-in route instructions we accept, by Anchor discriminator, with the account slot of each part we pin
 * (from Jupiter's v6 IDL, checked against the recorded real answers in tests/swap-fixtures.json). Any other Jupiter
 * instruction (newer v2 routes, token-ledger or exact-out routes) is refused until its layout is added here.
 */
type JupRoute = { authority: number; source: number; dest: number; destMint: number; sourceMint?: number; altDest?: number };
const JUP_ROUTES: Record<string, JupRoute> = {
  // route: tokenProgram, userTransferAuthority, userSourceTokenAccount, userDestinationTokenAccount,
  // destinationTokenAccount (optional), destinationMint, platformFeeAccount (optional), eventAuthority, program
  e517cb977ae3ad2a: { authority: 1, source: 2, dest: 3, altDest: 4, destMint: 5 },
  // sharedAccountsRoute: tokenProgram, programAuthority, userTransferAuthority, sourceTokenAccount,
  // programSourceTokenAccount, programDestinationTokenAccount, destinationTokenAccount, sourceMint, destinationMint, ...
  c1209b3341d69c81: { authority: 2, source: 3, dest: 6, sourceMint: 7, destMint: 8 },
};

/** The signed amounts must be the ones shown: that much in, that quote out, at most 1% slippage, no platform fee. */
function routeOk(d: Uint8Array, q: SwapQuote) {
  const inn = BigInt(q.inRaw), out = BigInt(q.outRaw);
  // both accepted routes end with: in (u64), quoted out (u64), slippage bps (u16), platform fee bps (u8)
  const o = d.length - 19;
  if (o < 8 || u64(d, o) !== inn || u64(d, o + 8) !== out || d[o + 18]) return false;
  return d[o + 16] + d[o + 17] * 256 <= SLIPPAGE_BPS;
}
