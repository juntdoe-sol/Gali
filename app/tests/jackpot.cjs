// Run: node tests/jackpot.cjs
// Gali's jackpot on the server (supabase/functions/autopilot/jackpot.ts), against a fake RPC and database:
// autopilot saves every Gali wallet's stake on a motherlode round's winning square before any deploy, holds its
// deploys when it cannot, and only Gali-mined stakes share the jackpot.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const out = path.join(os.tmpdir(), 'gali-jackpot-unit.cjs');
const entry = path.join(os.tmpdir(), 'gali-jackpot-entry.ts');
const fn = path.join(__dirname, '../../supabase/functions/autopilot');
fs.writeFileSync(entry, `export * from ${JSON.stringify(path.join(fn, 'jackpot.ts'))}; export { pass, SIZE, EXECUTOR_ADDRESS } from ${JSON.stringify(path.join(fn, 'core.ts'))}; export { minedInGaliRound, setupPaid, closesAutomation } from ${JSON.stringify(path.join(fn, '../_shared/galiMined.ts'))};`);
const plugin = `{name:'deps',setup(b){b.onResolve({filter:/deps\\.ts$/},()=>({path:'deps',namespace:'deps'}));b.onLoad({filter:/.*/,namespace:'deps'},()=>({contents:"export { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js'; export { Buffer } from 'node:buffer';",resolveDir:${JSON.stringify(path.join(__dirname, '..'))}}))}}`;
fs.writeFileSync(out + '.build.cjs', `require(${JSON.stringify(require.resolve('esbuild', { paths: [path.join(__dirname, '..')] }))}).build({entryPoints:[${JSON.stringify(entry)}],bundle:true,platform:'node',format:'cjs',outfile:${JSON.stringify(out)},nodePaths:[${JSON.stringify(path.join(__dirname, '../node_modules'))}],logLevel:'error',plugins:[${plugin}]})`);
execFileSync(process.execPath, [out + '.build.cjs'], { stdio: 'inherit' });
const J = require(out);
const { Keypair, PublicKey } = require(require.resolve('@solana/web3.js', { paths: [path.join(__dirname, '..')] }));

const DISC = 8;
const ORE = J.ORE_PROGRAM;
function roundData(id, { square = 4, motherlode = 0n, drawn = true, onSquare = 0n } = {}) {
  const b = Buffer.alloc(DISC + 944);
  b.writeBigUInt64LE(BigInt(id), DISC);
  b.writeBigUInt64LE(onSquare, DISC + 8 + square * 8);
  if (drawn) b.writeBigUInt64LE(BigInt(square), DISC + 608); // entropy word 0 = square, the rest 0
  b.writeBigUInt64LE(motherlode, DISC + 648);
  return b;
}
function minerData(authority, roundId, perSquare) {
  const b = Buffer.alloc(DISC + 744);
  authority.toBuffer().copy(b, DISC);
  b.writeBigUInt64LE(BigInt(roundId), DISC + 656);
  for (const [sq, v] of Object.entries(perSquare)) b.writeBigUInt64LE(BigInt(v), DISC + 56 + Number(sq) * 8);
  return b;
}
function fakeConn(accounts) {
  return {
    reads: 0,
    async getAccountInfo(k) { this.reads++; return accounts.get(k.toBase58()) ?? null; },
    async getMultipleAccountsInfo(keys) { return keys.map((k) => accounts.get(k.toBase58()) ?? null); },
  };
}
function fakeDb(tables = {}) {
  const t = { gali_miners: [], gali_ore_wallets: [], gali_clan_pools: [], gali_jackpot_rounds: [], gali_jackpot_stakes: [], gali_jackpot_seen: [], ...tables };
  return {
    t,
    fail: false,
    async get(p) {
      if (this.fail) throw new Error('db down');
      const [table, q] = p.split('?');
      const m = /round_id=eq\.(\d+)/.exec(q ?? '');
      const off = Number(/offset=(\d+)/.exec(q ?? '')?.[1] ?? 0);
      return t[table].filter((r) => !m || String(r.round_id) === m[1]).slice(off, off + 1000);
    },
    async upsert(table, rows) {
      if (this.fail) throw new Error('db down');
      for (const r of rows) {
        const i = t[table].findIndex((x) => x.round_id === r.round_id && (x.wallet ?? '') === (r.wallet ?? ''));
        if (i < 0) t[table].push(r);
        else if (table === 'gali_jackpot_seen') t[table][i] = r; // merge: the later snapshot wins
      }
    },
    async patch() {},
    async del() {},
  };
}

(async () => {
  // ---- decide: only Gali-mined stakes share, and nothing is decided while a verdict is missing ----
  const a = 'A'.repeat(43), b = 'B'.repeat(43), c = 'C'.repeat(43);
  const rows = [{ wallet: a, stake: '300', gali: true }, { wallet: b, stake: '100', gali: true }, { wallet: c, stake: '600', gali: false }];
  let d = J.decide(rows, 60_000);
  assert.equal(d.wait, false);
  assert.deepEqual(d.winners.map((w) => w.wallet), [a, b], 'a wallet that mined elsewhere is left out');
  assert.equal(d.total, 400n, 'the split is over Gali stakes only');
  d = J.decide([...rows, { wallet: 'D'.repeat(43), stake: '50', gali: null }], 60_000);
  assert.equal(d.wait, true, 'waits while any verdict is unknown');
  d = J.decide([...rows, { wallet: 'D'.repeat(43), stake: '50', gali: null }], 25 * 3600_000);
  assert.equal(d.wait, false);
  assert.equal(d.total, 400n, 'after a day an unknown verdict counts as no');

  // ---- capture: a motherlode round's Gali stakes are saved, from the miner, on the winning square ----
  const R = 500n;
  const sq = 7;
  const [onSq, offSq, movedOn, batchOnly, outsider, pool, early] = Array.from({ length: 7 }, () => Keypair.generate().publicKey);
  const accounts = new Map();
  const put = (k, data, owner = ORE) => accounts.set(k.toBase58(), { data, owner });
  put(J.roundPda(R), roundData(R, { square: sq, motherlode: 5n, onSquare: 10_000n }));
  put(J.roundPda(R - 1n), roundData(R - 1n, { square: 2 })); // no motherlode
  put(J.minerPda(onSq), minerData(onSq, R, { [sq]: 3000, 1: 50 }));
  put(J.minerPda(offSq), minerData(offSq, R, { 3: 999 }));
  put(J.minerPda(movedOn), minerData(movedOn, R + 1n, { [sq]: 77 }));
  put(J.minerPda(batchOnly), minerData(batchOnly, R, { [sq]: 1000 }));
  put(J.minerPda(outsider), minerData(outsider, R, { [sq]: 5000 })); // on the square, but not a Gali wallet
  put(J.minerPda(pool), minerData(pool, R, { [sq]: 4000 })); // a clan pool wallet: not a player
  put(J.minerPda(early), minerData(early, R + 1n, { 0: 5 })); // deployed again before the capture...
  const db = fakeDb({
    gali_ore_wallets: [onSq, offSq, movedOn, pool].map((k) => ({ wallet: k.toBase58() })),
    gali_miners: [batchOnly, early, onSq].map((k) => ({ wallet: k.toBase58() })),
    gali_clan_pools: [{ address: pool.toBase58() }],
  });
  const conn = fakeConn(accounts);
  // ...but the snapshot taken as round R closed still has its stake on the square
  const closing = Array(25).fill('0');
  closing[sq] = '700';
  db.t.gali_jackpot_seen.push({ round_id: Number(R), wallet: early.toBase58(), deployed: closing });
  const note = await J.captureJackpot(conn, db, R + 1n);
  assert.match(note, /3 Gali stakes on square 8, 1 moved on unseen/);
  assert.deepEqual(
    db.t.gali_jackpot_stakes.map((s) => [s.wallet, s.stake, s.source]).sort(),
    [[onSq.toBase58(), '3000', 'miner'], [batchOnly.toBase58(), '1000', 'miner'], [early.toBase58(), '700', 'closing']].sort(),
    'only Gali wallets with SOL on the winning square, only that square; clan pools and outsiders never',
  );
  assert.equal(db.t.gali_jackpot_rounds.length, 1);
  assert.deepEqual([db.t.gali_jackpot_rounds[0].square, db.t.gali_jackpot_rounds[0].square_total, db.t.gali_jackpot_rounds[0].moved_on], [sq, '10000', 1]);
  assert.equal(await J.captureJackpot(conn, db, R + 1n), null, 'a captured round is not captured again');
  assert.equal(db.t.gali_jackpot_rounds.length, 1);

  // an undrawn round is retried, not skipped
  const R2 = 900n;
  const acc2 = new Map();
  acc2.set(J.roundPda(R2).toBase58(), { data: roundData(R2, { drawn: false, motherlode: 5n }), owner: ORE });
  const db2 = fakeDb({ gali_miners: [{ wallet: onSq.toBase58() }] });
  assert.equal(await J.captureJackpot(fakeConn(acc2), db2, R2 + 1n), null);
  acc2.set(J.roundPda(R2).toBase58(), { data: roundData(R2, { square: 1, motherlode: 5n }), owner: ORE });
  acc2.set(J.minerPda(onSq).toBase58(), { data: minerData(onSq, R2, { 1: 42 }), owner: ORE });
  assert.match(await J.captureJackpot(fakeConn(acc2), db2, R2 + 1n), /1 Gali stakes/, 'captured once drawn');

  // the closing snapshot: every Gali wallet still in the round, all 25 squares; a later one replaces it
  const R4 = 2000n;
  const acc4 = new Map([[J.minerPda(onSq).toBase58(), { data: minerData(onSq, R4, { 3: 10 }), owner: ORE }], [J.minerPda(offSq).toBase58(), { data: minerData(offSq, R4 - 1n, { 3: 10 }), owner: ORE }]]);
  const db4 = fakeDb({ gali_miners: [onSq, offSq].map((k) => ({ wallet: k.toBase58() })) });
  await J.snapshotClosing(fakeConn(acc4), db4, R4, 'locked');
  assert.equal(db4.t.gali_jackpot_seen.length, 0, 'nothing saved while deploys are still possible');
  acc4.set(J.minerPda(onSq).toBase58(), { data: minerData(onSq, R4, { 3: 10, 9: 20 }), owner: ORE });
  await J.snapshotClosing(fakeConn(acc4), db4, R4, 'intermission');
  assert.equal(db4.t.gali_jackpot_seen.length, 1, 'only wallets still holding this round');
  assert.equal(db4.t.gali_jackpot_seen[0].deployed[9], '20', 'the snapshot once the round closed');

  // a motherlode round that cannot be saved throws (autopilot then holds its deploys)
  const R3 = 1300n;
  const acc3 = new Map([[J.roundPda(R3).toBase58(), { data: roundData(R3, { square: 1, motherlode: 5n }), owner: ORE }]]);
  const db3 = fakeDb();
  db3.fail = true;
  await assert.rejects(J.captureJackpot(fakeConn(acc3), db3, R3 + 1n), /db down/);

  // ---- autopilot's pass sends nothing when the capture throws ----
  const w64 = (buf, o, v) => buf.writeBigUInt64LE(BigInt(v), DISC + o);
  const board = Buffer.alloc(J.SIZE.board);
  w64(board, 0, 77); w64(board, 8, 900); w64(board, 16, 1100);
  const player = Keypair.generate().publicKey;
  const auto = Buffer.alloc(J.SIZE.automation);
  w64(auto, 0, 400_000); player.toBuffer().copy(auto, DISC + 8); w64(auto, 40, 100_000_000); J.EXECUTOR_ADDRESS.toBuffer().copy(auto, DISC + 48);
  w64(auto, 80, 10_000); w64(auto, 88, 1); w64(auto, 96, 0x1ffffff);
  const sent = [];
  const pconn = {
    async getSlot() { return 1000; },
    async getAccountInfo(k) { return k.equals(new PublicKey('BrcSxdp1nXFzou1YyDnQJcPNBNHgoypZmTsyKBSLLXzi')) ? { data: board } : null; },
    async getProgramAccounts() { return [{ pubkey: player, account: { data: auto } }]; },
    async getMultipleAccountsInfo(keys) { return keys.map(() => ({ data: minerData(player, 76, { 2: 1000 }) })); },
    async getLatestBlockhash() { return { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 1 }; },
    async sendRawTransaction(raw) { sent.push(raw); return 'sig'; },
  };
  const held = await J.pass(pconn, Keypair.generate(), new Set(), undefined, undefined, async (_c, phase) => { if (phase === 'mining') throw new Error('not saved'); return null; });
  assert.equal(held.sent, 0, 'no deploy while a motherlode round is not saved');
  assert.equal(sent.length, 0);
  assert.match(held.errors.join(' '), /holding this pass/);
  let seen = null;
  const ok = await J.pass(pconn, Keypair.generate(), new Set(), undefined, undefined, async (current, phase) => { seen = [current, phase]; return null; });
  assert.equal(ok.sent, 1, 'deploys once the capture is done');
  assert.deepEqual(seen, [77n, 'mining'], 'the capture runs first, with the round and the phase');
  // while the round is closing, a failed snapshot holds nothing and the pass just reports it
  w64(board, 16, 990); // ended at slot 990, now 1000: intermission
  const closingPass = await J.pass(pconn, Keypair.generate(), new Set(), undefined, undefined, async () => { throw new Error('db down'); });
  assert.equal(closingPass.phase, 'intermission');
  assert.match(closingPass.errors.join(' '), /jackpot snapshot/);

  // ---- the stricter Gali check for one round (_shared/galiMined.ts minedInGaliRound) ----
  const bs58 = require(require.resolve('bs58', { paths: [path.join(__dirname, '..')] }));
  const b58 = (buf) => (bs58.default ?? bs58).encode(buf);
  const ORE_ID = 'oreV3EG1i9BEgiAJ8b177Z2S2rMarzak4NMv1kULvWv';
  const REV = 'HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw';
  const SERVER = Keypair.generate().publicKey.toBase58();
  const OTHER_EXEC = Keypair.generate().publicKey.toBase58();
  const W = Keypair.generate().publicKey.toBase58();
  const keys = { miner: 'MINER', automation: 'AUTO', round: 'ROUND' };
  const deployIx = (amount, mask, round = 'ROUND') => {
    const d = Buffer.alloc(13); d[0] = 6; d.writeBigUInt64LE(BigInt(amount), 1); d.writeUInt32LE(mask, 9);
    return { programId: ORE_ID, data: b58(d), accounts: ['SIGNER', W, 'AUTO', 'BOARD', 'CONFIG', 'MINER', round] };
  };
  const automateIx = (amount, deposit, mask, strategy = 1, fee = 10_000) => {
    const d = Buffer.alloc(42); d[0] = 0; d.writeBigUInt64LE(BigInt(amount), 1); d.writeBigUInt64LE(BigInt(deposit), 9); d.writeBigUInt64LE(BigInt(fee), 17); d.writeBigUInt64LE(BigInt(mask), 25); d[33] = strategy;
    return { programId: ORE_ID, data: b58(d), accounts: [W, 'AUTO', OTHER_EXEC, 'MINER', '11111111111111111111111111111111'] };
  };
  const fee = (lamports) => ({ program: 'system', parsed: { type: 'transfer', info: { source: W, destination: REV, lamports } } });
  const tx = (signers, ixs) => ({ meta: { err: null }, transaction: { message: { accountKeys: signers.map((k) => ({ pubkey: k, signer: true })), instructions: ixs } } });
  const fakeCall = (miner, txs = {}) => async (method, params) => {
    if (method === 'getSignaturesForAddress') {
      const before = params[1].before;
      const i = before ? miner.findIndex((x) => x.signature === before) + 1 : 0;
      return miner.slice(i);
    }
    if (method === 'getTransaction') return txs[params[0]] ?? null;
    throw new Error(method);
  };
  const T = 1_000_000;
  const sig = (s, t = T, slot = 500) => ({ signature: s, slot, err: null, blockTime: t });
  const old = sig('old', T - 5000); // before the window: the walk stops here
  const all25 = 0x1ffffff;
  const never = async () => { throw new Error('setup record must not be asked'); };
  const check = (c, setup = never) => J.minedInGaliRound(c, W, keys, T - 600, T + 180, setup);
  // 0.04 SOL on all 25 squares = 1 SOL, so Gali's 1% is 0.01 SOL
  assert.equal(await check(fakeCall([sig('d1'), old], { d1: tx([W], [deployIx(40_000_000, all25), fee(10_000_000)]) })), true, 'own deploy paying the 1%');
  assert.equal(await check(fakeCall([sig('d1'), old], { d1: tx([W], [deployIx(40_000_000, all25), fee(1)]) })), false, 'a 1-lamport tip is not the fee');
  assert.equal(await check(fakeCall([sig('d1'), old], { d1: tx([W], [deployIx(40_000_000, all25), fee(2_500_000)]) })), true, "an older app build's 0.25% counts");
  assert.equal(await check(fakeCall([sig('d1'), old], { d1: tx([W], [deployIx(40_000_000, all25), fee(2_499_999)]) })), false, 'under 0.25% does not');
  assert.equal(await check(fakeCall([sig('d1'), old], { d1: tx([W], [deployIx(40_000_000, all25), deployIx(40_000_000, all25), fee(4_000_000)]) })), false, 'two deploys in one transaction: the fee counts against both');
  assert.equal(await check(fakeCall([sig('d2'), sig('d1'), old], { d1: tx([W], [deployIx(40_000_000, all25), fee(10_000_000)]), d2: tx([W], [deployIx(1_000_000_000, 1)]) })), false, 'one deploy made elsewhere in the round makes it no');
  assert.equal(await check(fakeCall([sig('d1'), sig('dX'), old], { d1: tx([W], [deployIx(40_000_000, all25), fee(10_000_000)]), dX: tx([W], [deployIx(5, 1, 'OTHER_ROUND')]) })), true, 'deploys into other rounds are not this round');
  assert.equal(await check(fakeCall([sig('d1'), old], {})), null, 'an unreadable transaction is unknown, never a no');
  // pressed by an executor (Gali's server, the phone, anyone): the newest setup at or before it decides, even for Gali's own key
  let asked = null;
  const pressed = fakeCall([sig('d1', T, 777), old], { d1: tx([SERVER], [deployIx(40_000_000, all25)]) });
  assert.equal(await check(pressed, async (slot) => { asked = slot; return true; }), true, 'paid setup');
  assert.equal(asked, 777, 'asked about the deploy\'s slot');
  assert.equal(await check(pressed, async () => false), false, "Gali's own key pressing an unpaid automation is not Gali");
  assert.equal(await check(pressed, async () => null), null, 'setup record not caught up yet: unknown');
  // the setup's fee must cover every round its deposit funds (app: 1% of amount x squares x rounds)
  const perRound = 40_000_000 * 25 + 10_000;
  const setup = (paid, rounds = 10, mask = all25, strategy = 1) => tx([W], [automateIx(40_000_000, perRound * rounds, mask, strategy), fee(paid)]).transaction.message.instructions;
  const ixOf = (ixs) => ixs[0].data;
  assert.equal(J.setupPaid(ixOf(setup(100_000_000)), setup(100_000_000), W), true, '1% of 10 rounds');
  assert.equal(J.setupPaid(ixOf(setup(10_000_000)), setup(10_000_000), W), false, 'the fee on one round does not cover ten');
  assert.equal(J.setupPaid(ixOf(setup(25_000_000)), setup(25_000_000), W), true, "an older app build's 0.25% of ten rounds");
  assert.equal(J.setupPaid(ixOf(setup(0)), setup(0), W), false, 'no fee');
  const rnd = tx([W], [automateIx(40_000_000, (40_000_000 * 5 + 10_000) * 4, 5, 0), fee(2_000_000)]).transaction.message.instructions;
  assert.equal(J.setupPaid(rnd[0].data, rnd, W), true, 'Random with a count of 5 squares, 4 rounds');
  const dust = tx([W], [automateIx(40_000_000, perRound - 1, all25), fee(1)]).transaction.message.instructions;
  assert.equal(J.setupPaid(dust[0].data, dust, W), false, 'a top-up under one round funds nothing a fee covers');
  assert.equal(J.closesAutomation([W, 'AUTO', '11111111111111111111111111111111']), true);
  assert.equal(J.closesAutomation([W, 'AUTO', OTHER_EXEC]), false);

  console.log('jackpot server tests passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
