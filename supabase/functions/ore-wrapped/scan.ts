// ORE Wrapped 2026: one wallet's year on ORE, read from its ORE miner account history.
// Pure logic + an injected RPC caller, so the same file runs in the edge function (Deno) and locally (Node 22+ strips types).
//
// Where each number comes from (all checked on a real transaction, 17 Dec 2026):
//  - Deploys: ORE's DeployEvent, a self-CPI "Log" instruction inside each deploy (inner instruction data = 0x08 + event).
//    Program logs are NOT used for deploys: an executor packs many miners into one transaction and the 10 KB log
//    limit cuts the logs ("Log truncated"), while inner instructions are always complete.
//    DeployEvent: disc u64 (=2), authority [32], amount u64 (lamports per square), mask u64, round_id u64,
//    signer [32], strategy u64 (u64::MAX = manual), total_squares u64, ts i64.
//  - ORE per round: the checkpoint's own log line ("... rewards: X ORE"), as gali-ore reads it. A truncated log hides
//    some of them; when every deploy the wallet ever made is in 2026, the miner account's lifetime_rewards_ore is the
//    exact 2026 total instead, and the log total only picks the biggest round.
//  - Lifetime: the Miner account (lifetime_rewards_ore @ 8+720, lifetime_deployed @ 8+728, lifetime_rewards_sol @ 8+736).

export const ORE_PROGRAM = 'oreV3EG1i9BEgiAJ8b177Z2S2rMarzak4NMv1kULvWv';
export const YEAR_START = Date.UTC(2026, 0, 1) / 1000;
export const YEAR_END = Date.UTC(2027, 0, 1) / 1000;
const MINER_SIZE = 8 + 744;

export type Rpc = (method: string, params: unknown[]) => Promise<any>;

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58decode(s: string): Uint8Array {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error('bad base58'); n = n * 58n + BigInt(i); }
  const out: number[] = [];
  while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return Uint8Array.from(out);
}
export function b58encode(b: Uint8Array): string {
  let n = 0n;
  for (const x of b) n = (n << 8n) + BigInt(x);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const x of b) { if (x !== 0) break; s = '1' + s; }
  return s;
}
const u64 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.length).getBigUint64(o, true);
const i64 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.length).getBigInt64(o, true);

/** "0.00192731011" ORE → grams (1e-11), exact */
const grams = (s: string) => { const [a, b = ''] = s.split('.'); return BigInt(a || '0') * 100_000_000_000n + BigInt((b + '00000000000').slice(0, 11)); };

export type Deploy = { round: number; lamports: number; mask: number; squares: number; ts: number; manual: boolean };
export type Checkpoint = { round: number; grams: bigint; ts: number };
export type TxRead = { deploys: Deploy[]; checkpoints: Checkpoint[]; truncatedCheckpoints: number };

/** Every DeployEvent and checkpoint reward for `wallet` in one transaction. */
export function readTx(tx: any, wallet: string): TxRead {
  const out: TxRead = { deploys: [], checkpoints: [], truncatedCheckpoints: 0 };
  if (!tx || tx.meta?.err) return out;
  const msg = tx.transaction.message;
  const keys: string[] = [...msg.accountKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])]
    .map((k: any) => (typeof k === 'string' ? k : k.pubkey));
  // deploy events: inner self-CPI of the ORE program
  for (const group of tx.meta.innerInstructions ?? []) {
    for (const ix of group.instructions) {
      if (keys[ix.programIdIndex] !== ORE_PROGRAM) continue;
      const d = b58decode(ix.data);
      if (d.length !== 121 || d[0] !== 8 || u64(d, 1) !== 2n) continue;
      const e = d.subarray(1);
      if (b58encode(e.subarray(8, 40)) !== wallet) continue;
      out.deploys.push({
        round: Number(u64(e, 56)), lamports: Number(u64(e, 40)), mask: Number(u64(e, 48) & 0x1ffffffn),
        squares: Number(u64(e, 104)), ts: Number(i64(e, 112)), manual: u64(e, 96) === 0xffffffffffffffffn,
      });
    }
  }
  // checkpoint rewards: from each top-level ORE checkpoint's own logs (op 2, authority = 2nd account)
  const logs: string[][] = [];
  let k = -1;
  for (const x of (tx.meta.logMessages ?? []) as string[]) {
    if (/^Program \w+ invoke \[1\]$/.test(x)) logs[++k] = [];
    else if (k >= 0 && x.startsWith('Program log: ')) logs[k].push(x.slice(13));
  }
  msg.instructions.forEach((ix: any, i: number) => {
    if (keys[ix.programIdIndex] !== ORE_PROGRAM) return;
    const d = b58decode(ix.data);
    if (d[0] !== 2 || keys[ix.accounts[1]] !== wallet) return;
    const l = logs[i];
    const r = l?.map((s) => s.match(/^Round ID: (\d+)/)).find(Boolean);
    if (!r) { out.truncatedCheckpoints++; return; }
    let g = 0n;
    for (const s of l) { const m = s.match(/rewards: ([\d.]+) ORE/i); if (m) g += grams(m[1]); }
    out.checkpoints.push({ round: Number(r[1]), grams: g, ts: tx.blockTime ?? 0 });
  });
  return out;
}

/** The miner PDA (seed "miner" + wallet). Needs an ed25519 on-curve check, injected. */
export async function minerPda(wallet: string, onCurve: (b: Uint8Array) => boolean) {
  const prog = b58decode(ORE_PROGRAM), tail = new TextEncoder().encode('ProgramDerivedAddress');
  const seeds = [...new TextEncoder().encode('miner'), ...b58decode(wallet)];
  for (let bump = 255; bump >= 0; bump--) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([...seeds, bump, ...prog, ...tail])));
    if (!onCurve(h)) return b58encode(h);
  }
  throw new Error('no PDA');
}

export async function readLifetime(rpc: Rpc, miner: string) {
  const r = await rpc('getAccountInfo', [miner, { encoding: 'base64', commitment: 'confirmed' }]);
  if (!r?.value) return null;
  const d = Uint8Array.from(atob(r.value.data[0]), (c) => c.charCodeAt(0));
  if (d.length !== MINER_SIZE) throw new Error(`miner size ${d.length}`);
  return { oreGrams: u64(d, 8 + 720), deployedLamports: u64(d, 8 + 728), solLamports: u64(d, 8 + 736) };
}

type Sig = { signature: string; slot: number; err: unknown; blockTime: number | null };

/** Every signature of the miner account, newest first, down to the very first (cheap: 1000 per call). */
export async function allSignatures(rpc: Rpc, miner: string, pause = 0) {
  const out: Sig[] = [];
  for (let before: string | undefined; ;) {
    const p = (await rpc('getSignaturesForAddress', [miner, { limit: 1000, ...(before ? { before } : {}), commitment: 'finalized' }])) as Sig[];
    out.push(...p);
    if (p.length < 1000) break;
    before = p[p.length - 1].signature;
    if (pause) await new Promise((ok) => setTimeout(ok, pause));
  }
  return out;
}

export type YearStats = ReturnType<typeof summarize>;

/** Turns the year's deploys and checkpoints into the Wrapped numbers. */
export function summarize(input: {
  wallet: string; firstDeployTs: number | null; deploys: Deploy[]; checkpoints: Checkpoint[]; truncatedCheckpoints: number;
  lifetime: { oreGrams: bigint; deployedLamports: bigint; solLamports: bigint } | null; allIn2026: boolean;
}) {
  const yr = input.deploys.filter((d) => d.ts >= YEAR_START && d.ts < YEAR_END);
  // one row per round (a second deploy in the same round adds squares)
  const rounds = new Map<number, { lamports: number; mask: number; ts: number }>();
  for (const d of yr) {
    const r = rounds.get(d.round) ?? { lamports: 0, mask: 0, ts: d.ts };
    r.lamports += d.lamports * d.squares; r.mask |= d.mask; r.ts = Math.min(r.ts, d.ts);
    rounds.set(d.round, r);
  }
  const perSquare = Array.from({ length: 25 }, () => ({ rounds: 0, lamports: 0 }));
  for (const d of yr) for (let s = 0; s < 25; s++) if (d.mask & (1 << s)) perSquare[s].lamports += d.lamports;
  for (const r of rounds.values()) for (let s = 0; s < 25; s++) if (r.mask & (1 << s)) perSquare[s].rounds++;
  const fav = perSquare.map((v, i) => ({ ...v, i })).sort((a, b) => b.lamports - a.lamports || b.rounds - a.rounds)[0];
  const allSquares = perSquare.every((v) => v.rounds === rounds.size);
  const fullBoardRounds = [...rounds.values()].filter((r) => r.mask === 0x1ffffff).length;

  const months = new Array(12).fill(0), hours = new Array(24).fill(0);
  const days = new Set<number>();
  for (const r of rounds.values()) {
    const t = new Date(r.ts * 1000);
    months[t.getUTCMonth()]++; hours[t.getUTCHours()]++; days.add(Math.floor(r.ts / 86400));
  }
  const sortedDays = [...days].sort((a, b) => a - b);
  let streak = 0, run = 0, streakEnd = 0;
  sortedDays.forEach((d, i) => { run = i && d === sortedDays[i - 1] + 1 ? run + 1 : 1; if (run > streak) { streak = run; streakEnd = d; } });

  const cps = input.checkpoints.filter((c) => c.ts >= YEAR_START && c.ts < YEAR_END);
  const byRound = new Map<number, bigint>();
  for (const c of cps) byRound.set(c.round, (byRound.get(c.round) ?? 0n) + c.grams);
  let best: [number, bigint] | null = null;
  for (const e of byRound) if (!best || e[1] > best[1]) best = e;
  const logGrams = [...byRound.values()].reduce((a, b) => a + b, 0n);
  const exact = input.allIn2026 && input.lifetime;
  const oreGrams = exact ? input.lifetime!.oreGrams : logGrams;

  const solTotal = [...rounds.values()].reduce((a, r) => a + r.lamports, 0);
  const max = (a: number[]) => a.indexOf(Math.max(...a));
  return {
    wallet: input.wallet,
    firstDeploy: input.firstDeployTs ? new Date(input.firstDeployTs * 1000).toISOString() : null,
    rounds: rounds.size,
    solDeployed: solTotal / 1e9,
    manualShare: yr.length ? yr.filter((d) => d.manual).length / yr.length : 0,
    favSquare: fav && rounds.size ? { square: fav.i + 1, row: Math.floor(fav.i / 5) + 1, col: (fav.i % 5) + 1, rounds: fav.rounds, sol: fav.lamports / 1e9 } : null,
    squareHeat: perSquare.map((v) => v.lamports / 1e9),
    allSquares, fullBoardRounds,
    ore: Number(oreGrams) / 1e11,
    oreSource: exact ? 'lifetime' : 'checkpoint-logs',
    oreRoundsCounted: byRound.size,
    truncatedCheckpoints: input.truncatedCheckpoints,
    biggestRound: best ? { round: best[0], ore: Number(best[1]) / 1e11 } : null,
    busiestMonth: rounds.size ? { month: max(months), rounds: Math.max(...months) } : null,
    busiestHourUtc: rounds.size ? { hour: max(hours), rounds: Math.max(...hours) } : null,
    months, hours,
    activeDays: days.size,
    longestStreakDays: streak,
    streakEnd: streak ? new Date(streakEnd * 86400 * 1000).toISOString().slice(0, 10) : null,
    lifetime: input.lifetime ? {
      ore: Number(input.lifetime.oreGrams) / 1e11, sol: Number(input.lifetime.deployedLamports) / 1e9, solWon: Number(input.lifetime.solLamports) / 1e9,
    } : null,
  };
}
