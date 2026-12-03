/**
 * Clan Pool worker (docs/CLANS.md, supabase/sql/clan-pool.sql).
 *
 * One step at a time per clan. The database is written before anything is sent, and every transaction is kept with its
 * bytes: after a crash the next run looks the signature up, resends the same bytes while they can still land, and only
 * signs a new one once the old one is past its last block and is not on chain. So nothing is paid or deployed twice.
 *
 * The pool wallet signs, `payer` (the autopilot fee wallet) pays network fees and token account rent, so the pool
 * wallet moves only by deploys, Gali's 1%, returns, deposits and payouts.
 */
import { Buffer, ComputeBudgetProgram, Connection, keccak_256, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from './deps.ts';
import { decodeBoard, ORE_PROGRAM_ID, phaseOf } from '../autopilot/core.ts';
import { odds, sizeOf } from '../_shared/clanOdds.ts';

const pk = (s: string) => new PublicKey(s);
export const BOARD = pk('BrcSxdp1nXFzou1YyDnQJcPNBNHgoypZmTsyKBSLLXzi');
export const TREASURY = pk('45db2FSR4mcXdSVVZbKbwojU6uYDpMyhpEi7cC8nHaWG');
const CONFIG = pk('9c9X7aDRAF41faiDs94ELjT19UrGnn72wBW9hPsS4Awy');
const VAR = pk('BWCaDY96Xe4WkFq1M7UiCCRcChsJ3p51L5KrGzhxgm2E');
const ENTROPY = pk('3jSkUuYBoJzQPMEzTvkDFXCZUBksPamrVhrnHR9igu2X');
export const ORE_MINT = pk('oreoU2P8bN6jkk3jbaiVxYnG1dCXcYxwhwyK9jSybcp');
const TOKEN = pk('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ATOKEN = pk('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const REVENUE = pk('HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw');
/** Kept in the pool wallet: rent for the wallet and for ORE's miner account on the first deploy. */
export const SPARE = 10_000_000n;
/** Below this the fee wallet is left for the players' autopilots. */
export const PAYER_MIN = 30_000_000;
/** Finishing a round and sending SOL back goes on down to here. */
export const PAYER_FLOOR = 5_000_000;
/** Deploy with this many slots left: late enough to see the board, early enough to land. */
const ENTER_FROM = 90, ENTER_TO = 20;
/** Part of Gali's 1% that goes to the fee wallet, so it pays its own network fees. */
const REFILL = 25_000n;
/** A Solana wallet holds nothing or at least this. */
const RENT_MIN = 890_880n;

const find = (seeds: (Buffer | Uint8Array)[], program: PublicKey) => PublicKey.findProgramAddressSync(seeds, program)[0];
const u64b = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
export const minerPda = (a: PublicKey) => find([Buffer.from('miner'), a.toBuffer()], ORE_PROGRAM_ID);
const autoPda = (a: PublicKey) => find([Buffer.from('automation'), a.toBuffer()], ORE_PROGRAM_ID);
export const roundPda = (id: bigint) => find([Buffer.from('round'), u64b(id)], ORE_PROGRAM_ID);
export const ata = (o: PublicKey) => find([o.toBuffer(), TOKEN.toBuffer(), ORE_MINT.toBuffer()], ATOKEN);

const m = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });
const ore = (data: Buffer, keys: ReturnType<typeof m>[]) => new TransactionInstruction({ programId: ORE_PROGRAM_ID, data, keys });
export function deployIx(pool: PublicKey, round: bigint, per: bigint, mask: number) {
  const d = Buffer.alloc(13);
  d.writeUInt8(6, 0); d.writeBigUInt64LE(per, 1); d.writeUInt32LE(mask >>> 0, 9);
  return ore(d, [m(pool, true, true), m(pool, false, true), m(autoPda(pool), false, true), m(BOARD, false, true), m(CONFIG, false, true), m(minerPda(pool), false, true),
    m(roundPda(round), false, true), m(TREASURY, false, true), m(SystemProgram.programId, false, false), m(ORE_PROGRAM_ID, false, false), m(VAR, false, true), m(ENTROPY, false, false)]);
}
export const checkpointIx = (payer: PublicKey, pool: PublicKey, round: bigint) =>
  ore(Buffer.from([2]), [m(payer, true, true), m(pool, false, true), m(autoPda(pool), false, true), m(BOARD, false, true), m(minerPda(pool), false, true),
    m(roundPda(round), false, true), m(TREASURY, false, true), m(SystemProgram.programId, false, false)]);
export const claimSolIx = (pool: PublicKey) =>
  ore(Buffer.from([3]), [m(pool, true, true), m(BOARD, false, true), m(minerPda(pool), false, true), m(SystemProgram.programId, false, false), m(ORE_PROGRAM_ID, false, false)]);
export function claimOreIx(pool: PublicKey, bps: number) {
  if (!Number.isInteger(bps) || bps < 1 || bps > 10_000) throw new Error('bad bps');
  const d = Buffer.alloc(9);
  d.writeUInt8(4, 0); d.writeBigUInt64LE(BigInt(bps), 1);
  return ore(d, [m(pool, true, true), m(BOARD, false, true), m(minerPda(pool), false, true), m(ORE_MINT, false, true), m(ata(pool), false, true), m(TREASURY, false, true),
    m(ata(TREASURY), false, true), m(SystemProgram.programId, false, false), m(TOKEN, false, false), m(ATOKEN, false, false), m(ORE_PROGRAM_ID, false, false)]);
}
/** Create `owner`'s ORE account when it is missing (does nothing when it exists). */
export const makeAtaIx = (payer: PublicKey, owner: PublicKey) =>
  new TransactionInstruction({ programId: ATOKEN, data: Buffer.from([1]), keys: [m(payer, true, true), m(ata(owner), false, true), m(owner, false, false), m(ORE_MINT, false, false), m(SystemProgram.programId, false, false), m(TOKEN, false, false)] });
export function sendOreIx(pool: PublicKey, to: PublicKey, grams: bigint) {
  return new TransactionInstruction({ programId: TOKEN, data: Buffer.concat([Buffer.from([12]), u64b(grams), Buffer.from([11])]), keys: [m(ata(pool), false, true), m(ORE_MINT, false, false), m(ata(to), false, true), m(pool, true, false)] });
}

/** ORE's 10 solo spots for a round (app/src/chain/ore/accounts.ts distributionMask). */
export function soloMask(round: bigint): number {
  let r = keccak_256(u64b(round)), o = 0;
  const ix = Array.from({ length: 25 }, (_, i) => i);
  for (let i = 24; i >= 1; i--) {
    if (o + 2 > r.length) { r = keccak_256(r); o = 0; }
    const j = (r[o] | (r[o + 1] << 8)) % (i + 1);
    [ix[i], ix[j]] = [ix[j], ix[i]];
    o += 2;
  }
  return ix.slice(0, 10).reduce((a, i) => a | (1 << i), 0) >>> 0;
}

const u64 = (d: Uint8Array, o: number) => Buffer.from(d).readBigUInt64LE(8 + o);
export const minerOf = (d: Uint8Array) => {
  if (d.length !== 752) throw new Error(`miner is ${d.length} bytes`);
  return { checkpointId: u64(d, 40), roundId: u64(d, 656), factor: u64(d, 664) + (u64(d, 672) << 64n), rewardsSol: u64(d, 680), refinedOre: u64(d, 688), rewardsOre: u64(d, 696), lifetimeSol: u64(d, 736) };
};

export interface Pool { clan_id: number; address: string; lamports: number; round_bps: number; skip_expensive: boolean; active: boolean; open_round: number | null }
export interface Round { round_id: number; stake: number; gali_fee: number; deploy_sig: string; deploy_tx: string; deploy_last_valid: number; collect_sig: string | null; collect_tx: string | null; collect_last_valid: number | null; ore_before: number | string; sol_before: number | string }
export interface Payout { id: number; wallet: string; kind: 'sol' | 'ore'; amount: number | string; sig: string | null; tx: string | null; last_valid: number | null }
export interface Claim { id: number; wallet: string; part: number; sig: string | null; tx: string | null; last_valid: number | null }
export interface Db {
  claim(clan: number): Promise<Claim | null>;
  pools(): Promise<Pool[]>;
  round(clan: number): Promise<Round | null>;
  payouts(clan: number): Promise<Payout[]>;
  rpc<T>(fn: string, args: Record<string, unknown>): Promise<T>;
}
export interface Ctx { conn: Connection; db: Db; payer: Keypair; keyOf: (clan: number) => Keypair; /** 1 ORE in SOL, null when the price is old */ oreSol: number | null; /** false: no new rounds, but open ones finish and money still goes back */ mine: boolean }

type Fate = 'ok' | 'failed' | 'wait' | 'gone';
/** What became of a sent transaction. 'gone': it is past its last block and not on chain. Resends while it can land. */
export async function fate(conn: Connection, sig: string, tx: string, lastValid: number, pool: PublicKey): Promise<Fate> {
  // the height is read before the status, so a transaction that landed at the last moment is still seen
  const height = await conn.getBlockHeight('finalized');
  const st = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0];
  if (st) {
    // money decisions wait for finality, so a dropped fork can never undo a step already written down
    if (st.confirmationStatus !== 'finalized') return 'wait';
    return st.err ? 'failed' : 'ok';
  }
  if (height > lastValid + 150) {
    // one node saying "not found" is not enough to sign the money out again: ask two other ways
    const [t, list] = await Promise.all([conn.getTransaction(sig, { commitment: 'finalized', maxSupportedTransactionVersion: 0 }), conn.getSignaturesForAddress(pool, { limit: 1000 }, 'finalized')]);
    return t || list.some((x) => x.signature === sig) ? 'wait' : 'gone';
  }
  await conn.sendRawTransaction(Buffer.from(tx, 'base64'), { skipPreflight: true, maxRetries: 2 }).catch(() => undefined);
  return 'wait';
}
/** How much a finalized transaction changed the pool wallet's SOL. */
async function moved(conn: Connection, sig: string, pool: PublicKey): Promise<bigint> {
  const t = await conn.getTransaction(sig, { commitment: 'finalized', maxSupportedTransactionVersion: 0 });
  if (!t?.meta) throw new Error('transaction not readable yet');
  const i = t.transaction.message.getAccountKeys().staticAccountKeys.findIndex((k) => k.equals(pool));
  if (i < 0) throw new Error('pool is not in its own transaction');
  return BigInt(t.meta.postBalances[i]) - BigInt(t.meta.preBalances[i]);
}
async function signed(c: Ctx, pool: Keypair, ixs: TransactionInstruction[]) {
  const { blockhash, lastValidBlockHeight } = await c.conn.getLatestBlockhash('confirmed');
  const t = new Transaction({ feePayer: c.payer.publicKey, recentBlockhash: blockhash })
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000 }), ...ixs);
  const needsPool = ixs.some((x) => x.keys.some((y) => y.isSigner && y.pubkey.equals(pool.publicKey)));
  if (needsPool) t.sign(c.payer, pool);
  else t.sign(c.payer);
  const raw = t.serialize();
  const sim = await c.conn.simulateTransaction(t);
  if (sim.value.err) throw new Error(`would fail: ${JSON.stringify(sim.value.err)}`);
  return { raw, tx: raw.toString('base64'), sig: bs58(t.signature!), last: lastValidBlockHeight };
}
const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function bs58(b: Uint8Array) {
  let n = 0n, s = '';
  for (const x of b) n = n * 256n + BigInt(x);
  while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
  for (const x of b) { if (x) break; s = '1' + s; }
  return s;
}
const push = (c: Ctx, raw: Uint8Array) => c.conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 3 }).catch(() => undefined);

/** One step for one clan. Returns a word for the log. */
export async function step(c: Ctx, p: Pool): Promise<string> {
  const pool = c.keyOf(p.clan_id);
  const me = pool.publicKey;
  if (me.toBase58() !== p.address) throw new Error('CLAN_KEY does not match this pool');
  const purse = await c.conn.getBalance(c.payer.publicKey, 'confirmed');
  if (purse < PAYER_FLOOR) throw new Error('FEE WALLET IS EMPTY: top it up');
  const low = purse < PAYER_MIN; // no new rounds and nothing that may open a token account, but rounds finish and SOL goes back
  if (p.open_round !== null) return finish(c, p, pool);
  if (!(await c.db.rpc<boolean>('gali_clan_apply', { p_clan: p.clan_id }))) return 'busy';

  // money going out first
  const outs = await c.db.payouts(p.clan_id);
  let waiting = false;
  let have = outs.some((o) => o.kind === 'sol') ? BigInt(await c.conn.getBalance(me, 'confirmed')) : 0n;
  for (const o of outs) {
    if (o.sig) {
      const f = await fate(c.conn, o.sig, o.tx!, Number(o.last_valid), me);
      if (f === 'ok') { await c.db.rpc('gali_clan_payout_done', { p_id: o.id, p_sig: o.sig }); continue; }
      if (f === 'wait') { waiting ||= o.kind === 'sol'; continue; }
    }
    if (low && o.kind === 'ore') continue;
    const to = new PublicKey(o.wallet), n = BigInt(o.amount);
    const ixs = o.kind === 'sol' ? [SystemProgram.transfer({ fromPubkey: me, toPubkey: to, lamports: n })] : [makeAtaIx(c.payer.publicKey, to), sendOreIx(me, to, n)];
    // the wallet may not end between nothing and the rent minimum. The fee wallet adds it once per pool; it is never in the ledger, so it stays
    if (o.kind === 'sol') { have -= n; if (have < RENT_MIN) { ixs.push(SystemProgram.transfer({ fromPubkey: c.payer.publicKey, toPubkey: me, lamports: RENT_MIN })); have += RENT_MIN; } }
    try {
      const t = await signed(c, pool, ixs);
      waiting ||= o.kind === 'sol';
      if (await c.db.rpc<boolean>('gali_clan_payout_claim', { p_id: o.id, p_old: o.sig, p_sig: t.sig, p_tx: t.tx, p_last_valid: t.last })) await push(c, t.raw);
    } catch (e) {
      const why = String((e as Error).message);
      console.error('payout', o.id, why.slice(0, 120));
      // one payout that can't land (an empty wallet can't take a dust amount) must not hold up the others
      if (/would fail.*(InstructionError|InsufficientFunds)/.test(why)) await c.db.rpc('gali_clan_payout_park', { p_id: o.id, p_secs: 600 });
      else waiting = true;
    }
  }
  if (waiting) return 'paying';

  if (low) return 'fee wallet is low';
  const claim = await c.db.claim(p.clan_id);
  if (claim) return claimOre(c, p, pool, claim);
  return c.mine && p.active ? enter(c, p, pool) : 'idle';
}

/** A member's ORE claim: take their part out of the miner account, then owe them what it really brought. */
async function claimOre(c: Ctx, p: Pool, pool: Keypair, q: Claim): Promise<string> {
  const me = pool.publicKey;
  if (q.sig) {
    const f = await fate(c.conn, q.sig, q.tx!, Number(q.last_valid), me);
    if (f === 'wait') return 'claim pending';
    if (f === 'ok') {
      await c.db.rpc('gali_clan_claim_done', { p_id: q.id, p_sig: q.sig, p_grams: (await oreGained(c.conn, q.sig, me)).toString() });
      return 'claimed';
    }
  }
  const bps = Number(await c.db.rpc<number>('gali_clan_claim_bps', { p_id: q.id }));
  if (!(bps >= 1)) { await c.db.rpc('gali_clan_claim_drop', { p_id: q.id }); return 'claim too small'; }
  let t: Awaited<ReturnType<typeof signed>>;
  try {
    t = await signed(c, pool, [makeAtaIx(c.payer.publicKey, me), claimOreIx(me, bps)]);
  } catch (e) {
    // ORE refuses it: close it without burning anything, so mining goes on. The member can ask again
    if (!/would fail.*InstructionError/.test(String((e as Error).message))) throw e;
    await c.db.rpc('gali_clan_claim_drop', { p_id: q.id });
    return `claim refused ${String((e as Error).message).slice(0, 100)}`;
  }
  if (await c.db.rpc<boolean>('gali_clan_claim_sent', { p_id: q.id, p_old: q.sig, p_bps: bps, p_sig: t.sig, p_tx: t.tx, p_last_valid: t.last })) await push(c, t.raw);
  return `claiming ${bps} bps`;
}
/** ORE grams a finalized transaction added to the pool's own token account. */
async function oreGained(conn: Connection, sig: string, pool: PublicKey): Promise<bigint> {
  const t = await conn.getTransaction(sig, { commitment: 'finalized', maxSupportedTransactionVersion: 0 });
  if (!t?.meta) throw new Error('transaction not readable yet');
  const sum = (l: { owner?: string; mint: string; uiTokenAmount: { amount: string } }[] | null | undefined) =>
    (l ?? []).filter((b) => b.owner === pool.toBase58() && b.mint === ORE_MINT.toBase58()).reduce((a, b) => a + BigInt(b.uiTokenAmount.amount), 0n);
  const got = sum(t.meta.postTokenBalances) - sum(t.meta.preTokenBalances);
  if (got < 0n) throw new Error('a claim took ORE away');
  return got;
}

async function enter(c: Ctx, p: Pool, pool: Keypair): Promise<string> {
  const me = pool.publicKey;
  const [bi, ti, mi, wi] = await c.conn.getMultipleAccountsInfo([BOARD, TREASURY, minerPda(me), me], 'confirmed');
  if (!bi || !ti) throw new Error('ORE board not found');
  const board = decodeBoard(Buffer.from(bi.data));
  const slot = await c.conn.getSlot('confirmed');
  if (phaseOf(board, slot) === 'waiting') return 'waiting';
  const left = Number(board.endSlot - BigInt(slot));
  if (left > ENTER_FROM || left < ENTER_TO) return `slots ${left}`;
  const miner = mi ? minerOf(mi.data) : null;
  if (miner && miner.checkpointId !== miner.roundId) return 'unsettled';
  const size = sizeOf(BigInt(p.lamports), p.round_bps, SPARE);
  if (!size) return 'too small';
  if (!wi || BigInt(wi.lamports) < BigInt(p.lamports)) throw new Error('the wallet holds less than the ledger says');
  const ri = await c.conn.getAccountInfo(roundPda(board.roundId), 'confirmed');
  if (!ri || ri.data.length !== 952) return 'no round';
  const mask = soloMask(board.roundId);
  // the owner's switch, off by default: people mine to hold ORE unclaimed and earn refined ORE, not only for the price
  if (p.skip_expensive) {
    if (c.oreSol === null) return 'skip: no fresh price';
    const o = odds(Array.from({ length: 25 }, (_, i) => u64(ri.data, 8 + i * 8)), mask, size.per, c.oreSol, Number(u64(ti.data, 0)) / 1e11);
    if (!o.play) return 'skip';
  }
  const t = await signed(c, pool, [deployIx(me, board.roundId, size.per, mask), SystemProgram.transfer({ fromPubkey: me, toPubkey: REVENUE, lamports: size.fee - REFILL }), SystemProgram.transfer({ fromPubkey: me, toPubkey: c.payer.publicKey, lamports: REFILL })]);
  const ok = await c.db.rpc<boolean>('gali_clan_round_open', { p_clan: p.clan_id, p_round: Number(board.roundId), p_stake: Number(size.stake), p_fee: Number(size.fee), p_sig: t.sig, p_tx: t.tx, p_last_valid: t.last, p_ore_before: (miner?.rewardsOre ?? 0n).toString(), p_sol_before: (miner?.lifetimeSol ?? 0n).toString() });
  if (!ok) return 'not opened';
  await push(c, t.raw);
  return `deployed ${size.stake}`;
}

/** Take an open round to its end: deploy landed, round drawn, SOL collected, ledger settled. */
async function finish(c: Ctx, p: Pool, pool: Keypair): Promise<string> {
  const me = pool.publicKey;
  const r = await c.db.round(p.clan_id);
  if (!r) throw new Error('open round is missing');
  const id = BigInt(r.round_id);
  const key = { p_clan: p.clan_id, p_round: r.round_id };
  const d = await fate(c.conn, r.deploy_sig, r.deploy_tx, Number(r.deploy_last_valid), me);
  if (d === 'wait') return 'deploy pending';
  // failed on chain: the fee wallet paid, the pool wallet did not move
  if (d !== 'ok') { await c.db.rpc('gali_clan_round_void', key); return 'deploy void'; }
  if (r.collect_sig && (await fate(c.conn, r.collect_sig, r.collect_tx!, Number(r.collect_last_valid), me)) === 'wait') return 'collect pending';
  const [bi, mi, ri, ti] = await c.conn.getMultipleAccountsInfo([BOARD, minerPda(me), roundPda(id), TREASURY], 'finalized');
  if (!bi || !mi || !ti) throw new Error('ORE accounts not found');
  if (decodeBoard(Buffer.from(bi.data)).roundId <= id) return 'round running';
  const x = minerOf(mi.data);
  if (x.roundId !== id) throw new Error(`miner is on round ${x.roundId}, not ${id}`);
  // Anyone may checkpoint us, and ORE then sends the SOL straight to the pool wallet or keeps it for a claim. Either way
  // its lifetime counter says what came back, so it doesn't matter who did it. Settle once nothing is left at ORE.
  if (x.checkpointId === id && x.rewardsSol === 0n) {
    const net = (await moved(c.conn, r.deploy_sig, me)) + x.lifetimeSol - BigInt(r.sol_before);
    const got = x.rewardsOre - BigInt(r.ore_before);
    if (got < 0n || x.lifetimeSol < BigInt(r.sol_before)) throw new Error('ORE counters went backwards');
    const now = u64(ti.data, 8) + (u64(ti.data, 16) << 64n); // ORE's refining factor, 48 fraction bits
    const total = x.rewardsOre + x.refinedOre + (now > x.factor ? (x.rewardsOre * (now - x.factor)) >> 48n : 0n);
    const solo = got > 0n && Boolean(ri && ri.data.length === 952 && new PublicKey(ri.data.subarray(920, 952)).equals(me));
    await c.db.rpc('gali_clan_round_settle', { ...key, p_net: Number(net), p_ore: got.toString(), p_ore_total: total.toString(), p_solo: solo });
    return `settled ${net}${solo ? ' SOLO' : ''}`;
  }
  const t = await signed(c, pool, [x.checkpointId === id ? claimSolIx(me) : checkpointIx(c.payer.publicKey, me, id)]);
  if (await c.db.rpc<boolean>('gali_clan_collect_claim', { ...key, p_old: r.collect_sig, p_sig: t.sig, p_tx: t.tx, p_last_valid: t.last })) await push(c, t.raw);
  return 'collecting';
}

type SolIx = { program?: string; parsed?: { type?: string; info?: { source?: string; destination?: string; lamports?: number } } };
/**
 * Find SOL members sent to the pool that the app never reported (closed too early, slow confirmation). Same rule as the
 * clan function: finalized, top-level transfers from the member's own wallet. Others' SOL is left alone, never sent on.
 */
export async function scan(c: Ctx, p: { clan_id: number; address: string; scan_sig: string | null }, members: Set<string>, until: number, save: (sig: string) => Promise<void>): Promise<string> {
  const me = new PublicKey(p.address);
  // page back to the last one checked, so a burst of transactions can't push a deposit out of sight
  const list: { signature: string; err: unknown; blockTime?: number | null }[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await c.conn.getSignaturesForAddress(me, { limit: 1000, before, until: p.scan_sig ?? undefined }, 'finalized');
    list.push(...page);
    if (page.length < 1000) break;
    if (Date.now() > until || list.length >= 20_000) return 'scan behind';
    before = page[page.length - 1].signature;
  }
  let n = 0;
  for (const s of list.reverse()) {
    if (n >= 25 || Date.now() > until) return `scan left ${list.length - n}`;
    n++;
    if (!s.err) {
      let t: Awaited<ReturnType<typeof c.conn.getParsedTransaction>> = null;
      try { t = await c.conn.getParsedTransaction(s.signature, { commitment: 'finalized', maxSupportedTransactionVersion: 0 }); } catch { /* handled as unreadable */ }
      if (!t?.meta) {
        if (Date.now() / 1000 - (s.blockTime ?? 0) < 3600) return 'scan waiting';
        console.error('POOL SCAN skipped an unreadable transaction', p.clan_id, s.signature);
      } else if (!t.transaction.message.accountKeys.some((x) => x.signer && x.pubkey.equals(me))) {
        const from = new Map<string, number>();
        for (const ix of t.transaction.message.instructions as SolIx[]) {
          const i = ix.parsed?.info;
          if (ix.program === 'system' && ix.parsed?.type === 'transfer' && i?.destination === p.address && i.source) from.set(i.source, (from.get(i.source) ?? 0) + Number(i.lamports));
        }
        for (const [w, amount] of from) {
          if (amount < 10_000_000) continue;
          if (members.has(w)) await c.db.rpc('gali_clan_deposit', { p_clan: p.clan_id, p_wallet: w, p_sig: s.signature, p_lamports: amount });
          else console.error('POOL SCAN: SOL from a wallet outside the clan, not counted', p.clan_id, w, amount, s.signature);
        }
      }
    }
    await save(s.signature);
  }
  return 'scanned';
}
