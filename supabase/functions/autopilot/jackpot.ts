// Gali's SKR and ORE jackpot, paid only to players who mined that round through Gali.
//
// 1. capture (autopilot, every pass, before it deploys): when a round paid ORE's motherlode, read the ORE miner of every
//    Gali wallet and save each one's SOL on the winning square. ORE wipes that number on the wallet's next deploy, and
//    for autopilot players ORE picks the squares itself, so this read is the only exact record.
// 2. decide (gali-jackpot function): a captured wallet counts only if its deploy that round went through Gali, by the
//    same rule as "ORE mined in Gali" (_shared/galiMined.ts: Gali's 1% fee in that transaction, or an automation set
//    up in Gali). The jackpot is split among those wallets by their stake.
// 3. claim (gali-jackpot function): the server key, the program's attester, sends one claim per wallet. The program
//    checks every number against ORE's round on chain and pays each wallet once.
import { Buffer, ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from './deps.ts';
import { MINER_SIZE, minerFields, roundFields, winningSquare } from '../_shared/score.ts';

export const ORE_PROGRAM = new PublicKey('oreV3EG1i9BEgiAJ8b177Z2S2rMarzak4NMv1kULvWv');
const ORE_BOARD = new PublicKey('BrcSxdp1nXFzou1YyDnQJcPNBNHgoypZmTsyKBSLLXzi');
const TOKEN_PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const DISC = 8;
/** The program's claim window (lib.rs RELEASE_AFTER_ROUNDS), with a margin so a claim is never sent too late. */
export const CLAIM_WINDOW_ROUNDS = 9_900n;
/** Below this the server key may not cover a first-time winner's accounts. */
export const MIN_SERVER_SOL = 20_000_000; // 0.02 SOL
const CLAIM_DISC = Buffer.from([28, 214, 134, 248, 249, 81, 206, 198]); // sha256("global:claim_jackpot")[..8]

const orePda = (seed: string, k: Buffer) => PublicKey.findProgramAddressSync([Buffer.from(seed), k], ORE_PROGRAM)[0];
const le64 = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};
export const minerPda = (a: PublicKey) => orePda('miner', a.toBuffer());
export const automationPda = (a: PublicKey) => orePda('automation', a.toBuffer());
export const roundPda = (id: bigint) => orePda('round', le64(id));

/** Supabase REST with the service key. */
export interface Db {
  get<T>(path: string): Promise<T>;
  upsert(table: string, rows: unknown[], onConflict: string, ignoreDuplicates?: boolean): Promise<void>;
  patch(path: string, body: unknown): Promise<void>;
  del(path: string): Promise<void>;
}
export function restDb(base: string, key: string): Db {
  const h = { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' };
  return {
    async get<T>(path: string): Promise<T> {
      const r = await fetch(`${base}/rest/v1/${path}`, { headers: h });
      if (!r.ok) throw new Error(`${path.split('?')[0]} ${r.status}`);
      return (await r.json()) as T;
    },
    async upsert(table, rows, onConflict, ignoreDuplicates = false) {
      if (!rows.length) return;
      const r = await fetch(`${base}/rest/v1/${table}?on_conflict=${onConflict}`, {
        method: 'POST',
        headers: { ...h, prefer: `resolution=${ignoreDuplicates ? 'ignore' : 'merge'}-duplicates,return=minimal` },
        body: JSON.stringify(rows),
      });
      if (!r.ok) throw new Error(`${table} ${r.status} ${(await r.text()).slice(0, 120)}`);
    },
    async patch(path, body) {
      const r = await fetch(`${base}/rest/v1/${path}`, { method: 'PATCH', headers: { ...h, prefer: 'return=minimal' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`${path.split('?')[0]} ${r.status}`);
    },
    async del(path) {
      const r = await fetch(`${base}/rest/v1/${path}`, { method: 'DELETE', headers: { ...h, prefer: 'return=minimal' } });
      if (!r.ok) throw new Error(`${path.split('?')[0]} ${r.status}`);
    },
  };
}

/* ---------- 1. capture ---------- */

/** Rounds this instance has already settled: no motherlode, refunded, or captured. */
const settled = new Set<bigint>();
/** Rounds whose closing snapshot this instance already saved, by phase. */
const snapped = new Set<string>();
/** A motherlode round this recent holds autopilot's deploys until it is captured; older ones are caught up best-effort. */
const HOLD_ROUNDS = 3n;
/** How far back a motherlode round with no capture is still looked for (ORE keeps a round about a day). */
const CATCH_UP_ROUNDS = 60n;
/** About one ORE round: 200 slots of mining and 40 of intermission at ~0.4 s. */
const ROUND_SECS = 96;

/** Every wallet that may have mined through Gali: Gali's miners and the wallets seen paying Gali's fee. Clan pools are not players. */
async function galiWallets(db: Db): Promise<string[]> {
  const page = async (table: string) => {
    const out: string[] = [];
    for (let off = 0; ; off += 1000) {
      const rows = await db.get<{ wallet: string }[]>(`${table}?select=wallet&order=wallet&limit=1000&offset=${off}`);
      out.push(...rows.map((r) => r.wallet));
      if (rows.length < 1000) return out;
    }
  };
  const [miners, paying, pools] = await Promise.all([page('gali_miners'), page('gali_ore_wallets'), db.get<{ address: string }[]>('gali_clan_pools?select=address&limit=10000')]);
  const skip = new Set(pools.map((p) => p.address));
  return [...new Set([...miners, ...paying])].filter((w) => !skip.has(w) && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(w));
}

async function seenOf(db: Db, r: bigint) {
  const out: { wallet: string; deployed: string[] }[] = [];
  for (let off = 0; ; off += 1000) {
    const rows = await db.get<{ wallet: string; deployed: string[] }[]>(`gali_jackpot_seen?select=wallet,deployed&round_id=eq.${r}&order=wallet&limit=1000&offset=${off}`);
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

async function readMiners(conn: Connection, wallets: string[]) {
  const out = new Map<string, ReturnType<typeof minerFields>>();
  for (let i = 0; i < wallets.length; i += 100) {
    const chunk = wallets.slice(i, i + 100);
    const infos = await conn.getMultipleAccountsInfo(chunk.map((w) => minerPda(new PublicKey(w))), 'confirmed');
    infos.forEach((m, j) => {
      if (m && m.owner.equals(ORE_PROGRAM) && m.data.length === MINER_SIZE) out.set(chunk[j], minerFields(new Uint8Array(m.data)));
    });
  }
  return out;
}

/**
 * While the round is closing (deploys over, the next round not open), save every Gali wallet's SOL per square for it.
 * Nobody can deploy into the next round yet, so nothing has wiped it. Best effort: the capture after the reset reads
 * the miners again, and uses this only for wallets that deployed again before it could.
 */
export async function snapshotClosing(conn: Connection, db: Db, roundId: bigint, phase: string): Promise<void> {
  // only once deploys are over: a snapshot taken while the round can still change could understate a stake
  if (phase !== 'intermission') return;
  const tag = `${roundId}:${phase}`;
  if (snapped.has(tag)) return;
  const wallets = await galiWallets(db);
  const miners = await readMiners(conn, wallets);
  const rows = [...miners].filter(([, m]) => m.roundId === roundId && m.deployed.some((v) => v > 0n))
    .map(([wallet, m]) => ({ round_id: Number(roundId), wallet, deployed: m.deployed.map(String), seen_at: new Date().toISOString() }));
  await db.upsert('gali_jackpot_seen', rows, 'round_id,wallet');
  snapped.add(tag);
  if (snapped.size > 200) snapped.clear();
  // keep about a day
  if (roundId % 100n === 0n) await db.del(`gali_jackpot_seen?round_id=lt.${roundId - 1500n}`).catch(() => undefined);
}

/**
 * Save every Gali wallet's stake on the winning square of each finished motherlode round. Throws when one of the
 * last HOLD_ROUNDS rounds hit the motherlode and could not be captured: the caller then holds its deploys, which
 * would wipe the stakes, and tries again a few seconds later. Older uncaptured rounds are caught up without holding.
 */
export async function captureJackpot(conn: Connection, db: Db, current: bigint): Promise<string | null> {
  const notes: string[] = [];
  const ids: bigint[] = [];
  for (let r = current - 1n; r >= current - CATCH_UP_ROUNDS && r > 0n; r--) if (!settled.has(r)) ids.push(r);
  if (!ids.length) return null;
  const infos = await conn.getMultipleAccountsInfo(ids.map(roundPda), 'confirmed');
  let wallets: string[] | null = null;
  for (let i = 0; i < ids.length; i++) {
    const r = ids[i];
    const recent = r >= current - HOLD_ROUNDS;
    try {
      const info = infos[i];
      if (!info || !info.owner.equals(ORE_PROGRAM)) {
        if (!recent) settled.add(r); // closed or never opened; a recent one may just not be readable yet
        continue;
      }
      const f = roundFields(new Uint8Array(info.data));
      if (f.id !== r) throw new Error(`round ${r} reads as ${f.id}`);
      if (f.entropy.every((b) => b === 0)) continue; // not drawn yet: look again next pass
      const square = winningSquare(f.entropy);
      if (square === null || f.motherlode === 0n) {
        settled.add(r);
        continue;
      }
      const done = await db.get<unknown[]>(`gali_jackpot_rounds?select=round_id&round_id=eq.${r}`);
      if (done.length) {
        settled.add(r);
        continue;
      }
      wallets ??= await galiWallets(db);
      const [miners, seen] = await Promise.all([
        readMiners(conn, wallets),
        seenOf(db, r),
      ]);
      const closing = new Map(seen.map((x) => [x.wallet, BigInt(x.deployed[square] ?? '0')]));
      const stakes: { round_id: number; wallet: string; stake: string; source: string }[] = [];
      let movedOn = 0;
      for (const w of wallets) {
        const m = miners.get(w);
        if (m && m.roundId === r) {
          if (m.deployed[square] > 0n) stakes.push({ round_id: Number(r), wallet: w, stake: m.deployed[square].toString(), source: 'miner' });
        } else if (closing.has(w)) {
          // deployed again before this read: the closing snapshot still has this round
          if (closing.get(w)! > 0n) stakes.push({ round_id: Number(r), wallet: w, stake: closing.get(w)!.toString(), source: 'closing' });
        } else if (m && m.roundId > r) movedOn++; // moved on and never snapshotted: its stake, if any, is unknown
      }
      const squareTotal = Buffer.from(info.data).readBigUInt64LE(DISC + 8 + square * 8);
      const endedAt = new Date(Date.now() - Number(current - 1n - r) * ROUND_SECS * 1000).toISOString();
      // stakes first, the round row last: the round row is the "capture complete" mark
      await db.upsert('gali_jackpot_stakes', stakes, 'round_id,wallet', true);
      await db.upsert('gali_jackpot_rounds', [{ round_id: Number(r), square, square_total: squareTotal.toString(), motherlode_grams: f.motherlode.toString(), wallets_read: wallets.length, moved_on: movedOn, ended_at: endedAt, late_rounds: Number(current - 1n - r), captured_at: new Date().toISOString() }], 'round_id', true);
      settled.add(r);
      notes.push(`round ${r}: ${stakes.length} Gali stakes on square ${square + 1}${movedOn ? `, ${movedOn} moved on unseen` : ''}`);
    } catch (e) {
      if (recent) throw e;
      notes.push(`round ${r}: ${String((e as Error)?.message ?? e).slice(0, 80)}`);
    }
  }
  if (settled.size > 5_000) settled.clear();
  return notes.length ? notes.join('; ') : null;
}

/* ---------- 2. decide ---------- */

export interface StakeRow { wallet: string; stake: string; gali: boolean | null }
/**
 * Who shares a round, given each captured wallet's Gali verdict (true, false, or null = not known yet).
 * Waits while any verdict is unknown, unless the round is older than `giveUpAfterMs` (then unknown means no). ORE
 * closes its round account about a day after the round, and the round's first claim needs it, so this stays well
 * under that; it gives gali-ore's history read (asked to hurry for these wallets) time to record the setups the check needs.
 */
export function decide(rows: StakeRow[], ageMs: number, giveUpAfterMs = 12 * 3600_000): { wait: true } | { wait: false; winners: { wallet: string; stake: bigint }[]; total: bigint } {
  if (rows.some((r) => r.gali === null) && ageMs < giveUpAfterMs) return { wait: true };
  const winners = rows.filter((r) => r.gali === true && BigInt(r.stake) > 0n).map((r) => ({ wallet: r.wallet, stake: BigInt(r.stake) }));
  return { wait: false, winners, total: winners.reduce((a, w) => a + w.stake, 0n) };
}

/* ---------- 3. claim ---------- */

export interface Program { id: PublicKey; skrMint: PublicKey; oreMint: PublicKey }
export type ProgramState = { ok: true; program: Program } | { ok: false; why: string };

const pda = (id: PublicKey, ...seeds: (string | Buffer)[]) =>
  PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === 'string' ? Buffer.from(s) : s)), id)[0];
const ata = (mint: PublicKey, owner: PublicKey) => PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()], ATA_PROGRAM)[0];
export const receiptPda = (id: PublicKey, roundId: bigint, owner: PublicKey) => pda(id, 'claim', le64(roundId), owner.toBuffer());

/** Is the program set up, unpaused, and is `signer` its attester? */
export async function programState(conn: Connection, id: PublicKey, signer: PublicKey): Promise<ProgramState> {
  const [config, attester] = await conn.getMultipleAccountsInfo([pda(id, 'config'), pda(id, 'attester')], 'confirmed');
  if (!config || !config.owner.equals(id)) return { ok: false, why: 'program not set up' };
  const d = Buffer.from(config.data);
  if (d[DISC + 129] !== 0) return { ok: false, why: 'program paused' };
  if (!attester || !attester.owner.equals(id) || !new PublicKey(Buffer.from(attester.data).subarray(DISC, DISC + 32)).equals(signer)) return { ok: false, why: 'server key is not the attester' };
  return { ok: true, program: { id, skrMint: new PublicKey(d.subarray(DISC + 32, DISC + 64)), oreMint: new PublicKey(d.subarray(DISC + 64, DISC + 96)) } };
}

/** The claim instruction, accounts in lib.rs `ClaimJackpot` order. */
export function claimIx(p: Program, cranker: PublicKey, owner: PublicKey, roundId: bigint, stake: bigint, total: bigint): TransactionInstruction {
  const m = (pubkey: PublicKey, isWritable: boolean, isSigner = false) => ({ pubkey, isSigner, isWritable });
  return new TransactionInstruction({
    programId: p.id,
    data: Buffer.concat([CLAIM_DISC, le64(roundId), le64(stake), le64(total)]),
    keys: [
      m(cranker, true, true),
      m(pda(p.id, 'attester'), false),
      m(owner, false),
      m(pda(p.id, 'config'), true),
      m(receiptPda(p.id, roundId, owner), true),
      m(pda(p.id, 'jackpot', le64(roundId)), true),
      m(p.skrMint, false),
      m(p.oreMint, false),
      m(pda(p.id, 'motherlode'), true),
      m(pda(p.id, 'ore_motherlode'), true),
      m(ata(p.skrMint, owner), true),
      m(ata(p.oreMint, owner), true),
      m(ORE_BOARD, false),
      m(roundPda(roundId), false),
      m(TOKEN_PROGRAM, false),
      m(ATA_PROGRAM, false),
      m(SystemProgram.programId, false),
    ],
  });
}

/** The round's Gali total as the program fixed it at the first claim, or null when nobody has claimed yet. */
export async function fixedTotal(conn: Connection, id: PublicKey, roundId: bigint): Promise<bigint | null> {
  const info = await conn.getAccountInfo(pda(id, 'jackpot', le64(roundId)), 'confirmed');
  if (!info || !info.owner.equals(id)) return null;
  const d = Buffer.from(info.data);
  // round_id, 4 x u64, snapshotted, released, bump, then gali_total (lib.rs `Jackpot`)
  return d[DISC + 40] ? d.readBigUInt64LE(DISC + 43) : null;
}

export type ClaimResult = { result: 'claimed' | 'already' | 'failed'; note: string };

/** Send one claim and wait for it. 'already': the program has a receipt for this wallet and round. */
export async function sendClaim(conn: Connection, p: Program, signer: Keypair, owner: PublicKey, roundId: bigint, stake: bigint, total: bigint): Promise<ClaimResult> {
  if (await conn.getAccountInfo(receiptPda(p.id, roundId, owner), 'confirmed')) return { result: 'already', note: 'receipt exists' };
  const lamports = await conn.getBalance(signer.publicKey, 'confirmed');
  if (lamports < MIN_SERVER_SOL) return { result: 'failed', note: `server key low: ${lamports / 1e9} SOL` };
  const { blockhash } = await conn.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: signer.publicKey, recentBlockhash: blockhash }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 250_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000 }),
    claimIx(p, signer.publicKey, owner, roundId, stake, total),
  );
  tx.sign(signer);
  const sim = await conn.simulateTransaction(tx);
  if (sim.value.err) {
    const logs = (sim.value.logs ?? []).filter((l) => /Error|failed/.test(l)).slice(-2).join(' | ');
    return { result: 'failed', note: `${JSON.stringify(sim.value.err)} ${logs}`.slice(0, 300) };
  }
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 3 });
  // poll: the edge runtime may not keep a websocket open
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    if (st?.err) return { result: 'failed', note: `landed with error ${JSON.stringify(st.err)} ${sig}` };
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return { result: 'claimed', note: sig };
  }
  return { result: 'failed', note: `not confirmed in 20 s ${sig}` };
}
