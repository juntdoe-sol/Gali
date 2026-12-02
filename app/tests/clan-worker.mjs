// The Clan Pool worker against a fake chain and a fake database: crashes, dropped sends, failures. Nothing is ever
// deployed or paid twice, and the ledger gets exactly what moved on chain.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import os from 'node:os'; import path from 'node:path';
const req = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const out = path.join(os.tmpdir(), 'gali-clan-worker.cjs');
await build({ stdin: { contents: "export * from '../supabase/functions/clan-pool/core.ts'; export {Keypair, PublicKey, Transaction, SystemProgram} from 'deps.ts';", resolveDir: root, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: out, nodePaths: [path.join(root, 'node_modules')], logLevel: 'error',
  plugins: [{ name: 'deps', setup(b) { b.onResolve({ filter: /deps\.ts$/ }, () => ({ path: 'deps', namespace: 'deps' })); b.onLoad({ filter: /.*/, namespace: 'deps' }, () => ({ resolveDir: root, contents: "export * from '@solana/web3.js';export {keccak_256} from '@noble/hashes/sha3';export {Buffer} from 'node:buffer';" })); } }] });
const k = req(out);

function world() {
  const pool = k.Keypair.generate(), payer = k.Keypair.generate();
  const me = pool.publicKey.toBase58();
  const w = { height: 1000, slot: 960, round: 500n, sol: 2_000_000_000, rewards: 0n, lifeSol: 0n, unref: 0n, auto: true, refined: 0n, badTo: null, oreAta: 0n, drawn: false, checkpointed: true, minerRound: 499n, hasMiner: false, deployed: 0n, landed: new Map(), drop: false, failNext: false, deploys: 0, paid: [], crash: null };
  const b = (n, set) => { const x = Buffer.alloc(n); set(x); return x; };
  w.check = () => { if (w.checkpointed) return; w.checkpointed = true; const back = (w.deployed * 89n) / 100n; w.lifeSol += back; if (w.auto) w.sol += Number(back); else w.rewards += back; w.unref += 1000n; w.refined += 77n; w.deployed = 0n; };
  const q = (x, o, v) => x.writeBigUInt64LE(BigInt(v), 8 + o);
  const miner = () => b(752, (x) => { q(x, 40, w.checkpointed ? w.minerRound : w.minerRound - 1n); q(x, 656, w.minerRound); q(x, 680, w.rewards); q(x, 688, w.refined); q(x, 696, w.unref); q(x, 720, w.unref + w.refined); q(x, 736, w.lifeSol); });
  const info = (key) => {
    const a = key.toBase58();
    if (key.equals(k.BOARD)) return { lamports: 1, data: b(40, (x) => { q(x, 0, w.round); q(x, 8, 800); q(x, 16, 1000); }) };
    if (key.equals(k.TREASURY)) return { lamports: 1, data: b(48, () => {}) };
    if (key.equals(k.minerPda(pool.publicKey))) return w.hasMiner ? { lamports: 1, data: miner() } : null;
    if (a === me) return { lamports: w.sol, data: Buffer.alloc(0) };
    if (key.equals(payer.publicKey)) return { lamports: 1e9, data: Buffer.alloc(0) };
    if (key.equals(k.ata(pool.publicKey))) return { lamports: 1, data: b(165, (x) => x.writeBigUInt64LE(w.oreAta, 64)) };
    return { lamports: 1, data: b(952, (x) => { for (let i = 0; i < 25; i++) q(x, 8 + i * 8, 300_000_000); }) };
  };
  const apply = (raw) => {
    const t = k.Transaction.from(raw), sig = k.bs58(t.signature);
    if (w.landed.has(sig)) return;
    if (w.failNext) { w.failNext = false; w.landed.set(sig, { err: 'x', pre: w.sol, post: w.sol, opre: w.oreAta, opost: w.oreAta, keys: t.compileMessage().accountKeys }); return; }
    const pre = w.sol, opre = w.oreAta;
    for (const ix of t.instructions) {
      if (ix.programId.equals(k.SystemProgram.programId)) { const n = Number(ix.data.readBigUInt64LE(4)); if (ix.keys[1].pubkey.toBase58() === me) { w.sol += n; continue; } w.sol -= n; if (!ix.keys[1].pubkey.equals(k.REVENUE) && !ix.keys[1].pubkey.equals(payer.publicKey)) w.paid.push(['sol', ix.keys[1].pubkey.toBase58(), n]); }
      else if (ix.programId.toBase58().startsWith('oreV3')) {
        const op = ix.data[0];
        if (op === 6) { const n = ix.data.readBigUInt64LE(1) * 10n; w.deploys++; w.deployed = n; w.sol -= Number(n); w.minerRound = w.round; w.checkpointed = false; w.hasMiner = true; }
        if (op === 2) w.check();
        if (op === 3) { w.sol += Number(w.rewards); w.rewards = 0n; }
        if (op === 4) { const g = (w.unref * ix.data.readBigUInt64LE(1)) / 10000n; w.unref -= g; w.oreAta += (g * 9n) / 10n; }
      } else if (ix.data[0] === 12) { const n = ix.data.readBigUInt64LE(1); w.oreAta -= n; w.paid.push(['ore', ix.keys[2].pubkey.toBase58(), Number(n)]); }
    }
    w.landed.set(sig, { err: null, pre, post: w.sol, opre, opost: w.oreAta, keys: t.compileMessage().accountKeys });
  };
  const conn = {
    getBlockHeight: async () => w.height, getSlot: async () => w.slot,
    getSignatureStatuses: async ([s]) => ({ value: [w.landed.has(s) && !w.hide ? { confirmationStatus: 'finalized', err: w.landed.get(s).err } : null] }),
    sendRawTransaction: async (raw) => { if (!w.drop && w.height <= w.last.get(k.bs58(k.Transaction.from(raw).signature))) apply(raw); },
    getLatestBlockhash: async () => ({ blockhash: k.Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: w.height + 150 }),
    simulateTransaction: async (t) => { w.last.set(k.bs58(t.signature), w.height + 150); return { value: { err: t.instructions.some((i) => i.keys.some((y) => y.pubkey.toBase58() === w.badTo)) ? { InsufficientFundsForRent: { account_index: 2 } } : null } }; },
    getBalance: async (x) => (x.equals(payer.publicKey) ? w.purse ?? 1e9 : w.sol), getSignaturesForAddress: async () => (w.hide ? [...w.landed.keys()].map((signature) => ({ signature })) : []),
    getMultipleAccountsInfo: async (l) => l.map(info), getAccountInfo: async (x) => info(x),
    getTransaction: async (s) => { const x = w.landed.get(s); if (!x) return null; const bal = (n) => [{ owner: me, mint: k.ORE_MINT.toBase58(), uiTokenAmount: { amount: n.toString() } }];
      return { transaction: { message: { getAccountKeys: () => ({ staticAccountKeys: x.keys }) } }, meta: { preBalances: x.keys.map((y) => (y.toBase58() === me ? x.pre : 0)), postBalances: x.keys.map((y) => (y.toBase58() === me ? x.post : 0)), preTokenBalances: bal(x.opre), postTokenBalances: bal(x.opost) } }; },
  };
  w.last = new Map();
  const d = { pool: { clan_id: 1, address: me, lamports: 2_000_000_000, round_bps: 500, skip_expensive: false, active: true, open_round: null }, round: null, outs: [], claim: null, settled: [] };
  const fns = {
    gali_clan_apply: () => d.pool.open_round === null,
    gali_clan_round_open: (a) => { if (d.pool.open_round !== null || d.round || d.outs.some((o) => o.kind === 'sol' && !o.parked) || d.claim) return false; d.round = { round_id: a.p_round, stake: a.p_stake, gali_fee: a.p_fee, deploy_sig: a.p_sig, deploy_tx: a.p_tx, deploy_last_valid: a.p_last_valid, collect_sig: null, collect_tx: null, collect_last_valid: null, ore_before: a.p_ore_before, sol_before: a.p_sol_before }; d.pool.open_round = a.p_round; return true; },
    gali_clan_round_void: () => { d.round = null; d.pool.open_round = null; return true; },
    gali_clan_collect_claim: (a) => { if (d.round.collect_sig !== a.p_old) return false; Object.assign(d.round, { collect_sig: a.p_sig, collect_tx: a.p_tx, collect_last_valid: a.p_last_valid }); return true; },
    gali_clan_round_settle: (a) => { d.settled.push(a); d.pool.lamports += a.p_net; d.round = null; d.pool.open_round = null; return true; },
    gali_clan_payout_claim: (a) => { const o = d.outs.find((x) => x.id === a.p_id); if (o.sig !== a.p_old) return false; Object.assign(o, { sig: a.p_sig, tx: a.p_tx, last_valid: a.p_last_valid }); return true; },
    gali_clan_payout_done: (a) => { d.outs = d.outs.filter((o) => o.id !== a.p_id); return true; },
    gali_clan_payout_park: (a) => { d.outs.find((o) => o.id === a.p_id).parked = true; },
    gali_clan_claim_drop: () => { d.claim = null; return true; },
    gali_clan_claim_bps: () => d.bps ?? 5000,
    gali_clan_claim_sent: (a) => { if (d.claim.sig !== a.p_old) return false; Object.assign(d.claim, { sig: a.p_sig, tx: a.p_tx, last_valid: a.p_last_valid }); return true; },
    gali_clan_claim_done: (a) => { d.claim = null; d.got = Number(a.p_grams); return true; },
  };
  const db = { pools: async () => [d.pool], round: async () => d.round, payouts: async () => d.outs.filter((o) => !o.parked), claim: async () => d.claim, rpc: async (f, a) => { const r = fns[f](a); if (w.crash === f) { w.crash = null; throw new Error('crash'); } return r; } };
  const ctx = { conn, db, payer, keyOf: () => pool, oreSol: 1.07, mine: true };
  return { w, d, go: async () => k.step(ctx, d.pool).catch((e) => `error ${e.message}`), ctx };
}
const next = (w) => { w.round += 1n; };

{ // a normal round
  const { w, d, go } = world();
  assert.match(await go(), /^deployed 100000000/);
  assert.equal(await go(), 'round running');
  next(w); assert.equal(await go(), 'collecting');
  assert.match(await go(), /^settled/);
  assert.equal(d.pool.lamports, w.sol, 'ledger is not what is in the wallet');
  assert.equal(d.settled[0].p_net, -(11_000_000 + 1_000_000));
  assert.equal(d.settled[0].p_ore, '1000');
}
{ // crash right after the round was written, before the send: the same deploy goes out, once
  const { w, d, go } = world();
  w.crash = 'gali_clan_round_open';
  assert.match(await go(), /crash/);
  assert.equal(w.deploys, 0);
  assert.equal(await go(), 'deploy pending'); await go();
  assert.equal(w.deploys, 1);
  next(w); w.crash = 'gali_clan_collect_claim'; for (let i = 0; i < 6 && !d.settled.length; i++) await go();
  assert.equal(d.settled.length, 1); assert.equal(d.pool.lamports, w.sol); assert.equal(w.deploys, 1);
}
{ // a dropped deploy is voided only once it can no longer land
  const { w, d, go } = world();
  w.drop = true; await go();
  w.height += 100; assert.equal(await go(), 'deploy pending');
  w.height += 300; assert.equal(await go(), 'deploy void');
  assert.equal(d.pool.lamports, w.sol); assert.equal(w.deploys, 0);
}
{ // a deploy that fails on chain moves nothing
  const { w, d, go } = world();
  w.failNext = true; await go(); assert.equal(await go(), 'deploy void'); assert.equal(d.pool.lamports, w.sol);
}
{ // a withdrawal: crash after signing, then a dropped one re-signed; paid exactly once each
  const { w, d, go } = world();
  const to = k.Keypair.generate().publicKey.toBase58();
  d.outs = [{ id: 1, wallet: to, kind: 'sol', amount: '5000000', sig: null, tx: null, last_valid: null }];
  w.crash = 'gali_clan_payout_claim'; await go(); await go(); await go(); await go();
  assert.equal(w.paid.filter((p) => p[0] === 'sol').length, 1);
  d.outs = [{ id: 2, wallet: to, kind: 'sol', amount: '7000000', sig: null, tx: null, last_valid: null }];
  w.drop = true; await go(); w.height += 400; w.drop = false; await go(); await go(); await go();
  assert.deepEqual(w.paid.filter((p) => p[0] === 'sol').map((p) => p[2]), [5000000, 7000000]);
  assert.equal(d.outs.length, 0);
}
{ // an ORE claim: half the account, the real amount is what gets owed, and no mining meanwhile
  const { w, d, go } = world();
  w.hasMiner = true; w.unref = 100_000n; d.claim = { id: 1, wallet: 'x', part: 50, sig: null, tx: null, last_valid: null };
  assert.equal(await go(), 'claiming 5000 bps'); assert.equal(await go(), 'claimed');
  assert.equal(d.got, 45_000); assert.equal(w.unref, 50_000n); assert.equal(w.deploys, 0);
}
{ // switched off: nothing new starts, an open round still finishes
  const { w, d, go, ctx } = world();
  await go(); ctx.mine = false; next(w); await go(); assert.match(await go(), /^settled/); assert.equal(await go(), 'idle'); assert.equal(w.deploys, 1);
}
{ // the wrong key never signs
  const { go, d, w } = world(); d.pool.address = 'someone else'; assert.match(await go(), /does not match/); assert.equal(w.deploys, 0);
}
{ // a stranger checkpoints us first: the SOL they sent to the wallet still counts, and refined ORE is not mined ORE
  const { w, d, go } = world();
  for (let i = 0; i < 5; i++) { assert.match(await go(), /^deployed/); next(w); w.check(); assert.match(await go(), /^settled/); assert.equal(d.pool.lamports, w.sol, 'SOL belongs to nobody'); }
  assert.ok(d.settled.every((s) => s.p_ore === '1000'), 'refined ORE counted as mined');
}
{ // a miner without auto-return: checkpoint, then claim, then settle
  const { w, d, go } = world(); w.auto = false;
  await go(); next(w); assert.equal(await go(), 'collecting'); assert.equal(await go(), 'collecting'); assert.match(await go(), /^settled/); assert.equal(d.pool.lamports, w.sol);
}
{ // a payout that can't land is parked; the others go out and mining goes on
  const { w, d, go } = world();
  const bad = k.Keypair.generate().publicKey.toBase58(), good = k.Keypair.generate().publicKey.toBase58(); w.badTo = bad;
  d.outs = [bad, good].map((wallet, i) => ({ id: i + 1, wallet, kind: 'sol', amount: '10000000', sig: null, tx: null, last_valid: null }));
  d.pool.lamports -= 20_000_000; // the database takes payouts off the ledger before they are sent
  await go(); assert.match(await go(), /^deployed/); assert.deepEqual(w.paid.map((p) => p[1]), [good]);
}
{ // a claim that became too small is closed, not stuck
  const { d, go } = world(); d.bps = 0; d.claim = { id: 1, wallet: 'x', part: 1, sig: null, tx: null, last_valid: null };
  assert.equal(await go(), 'claim too small'); assert.match(await go(), /^deployed/);
}
{ // the RPC forgets a payout that landed: it is not paid again
  const { w, d, go } = world();
  d.outs = [{ id: 1, wallet: k.Keypair.generate().publicKey.toBase58(), kind: 'sol', amount: '5000000', sig: null, tx: null, last_valid: null }];
  await go(); w.hide = true; w.height += 5000; await go(); await go(); assert.equal(w.paid.length, 1); w.hide = false; await go(); assert.equal(d.outs.length, 0);
}
{ // everything goes out: the wallet keeps the rent minimum, from the fee wallet
  const { w, d, go } = world(); d.pool.lamports = 0;
  d.outs = [{ id: 1, wallet: k.Keypair.generate().publicKey.toBase58(), kind: 'sol', amount: '2000000000', sig: null, tx: null, last_valid: null }];
  await go(); assert.equal(w.sol, 890_880);
}
{ // a low fee wallet stops everything before anything is signed
  const { w, go } = world(); w.purse = 20_000_000; assert.equal(await go(), 'fee wallet is low'); assert.equal(w.deploys, 0);
}
{ // ... but an open round still finishes and SOL still goes back
  const { w, d, go } = world(); await go(); w.purse = 20_000_000; next(w);
  for (let i = 0; i < 4 && !d.settled.length; i++) await go();
  assert.equal(d.settled.length, 1); d.pool.lamports -= 10_000_000;
  d.outs = [{ id: 1, wallet: k.Keypair.generate().publicKey.toBase58(), kind: 'sol', amount: '10000000', sig: null, tx: null, last_valid: null }];
  await go(); assert.equal(w.paid.length, 1);
}
{ // deposits the app never reported: found behind 1,300 other transactions, once, only from members
  const pool = k.Keypair.generate().publicKey.toBase58(), member = k.Keypair.generate().publicKey, stranger = k.Keypair.generate().publicKey;
  const all = Array.from({ length: 1300 }, (_, i) => ({ signature: `s${i}`, err: i === 3 ? null : i === 5 ? null : 'x', blockTime: 1 })); // s0 is the newest
  all[1299] = { signature: 's1299', err: null, blockTime: 1 };
  const tx = (who) => ({ meta: {}, transaction: { message: { accountKeys: [{ signer: true, pubkey: who }], instructions: [{ program: 'system', parsed: { type: 'transfer', info: { source: who.toBase58(), destination: pool, lamports: 500_000_000 } } }] } } });
  const got = []; let cur = null;
  const c = { conn: { getSignaturesForAddress: async (_a, o) => { let l = all; if (o.until) l = l.slice(0, l.findIndex((x) => x.signature === o.until)); if (o.before) l = l.slice(l.findIndex((x) => x.signature === o.before) + 1); return l.slice(0, o.limit); },
    getParsedTransaction: async (s) => (s === 's5' ? tx(stranger) : s === 's3' ? null : tx(member)) }, db: { rpc: async (_f, a) => got.push([a.p_wallet, a.p_sig]) } };
  const err = console.error; console.error = () => {};
  for (let i = 0; i < 60; i++) await k.scan(c, { clan_id: 1, address: pool, scan_sig: cur }, new Set([member.toBase58()]), Date.now() + 5000, async (s) => { cur = s; });
  console.error = err;
  assert.equal(cur, 's0'); assert.deepEqual(got, [[member.toBase58(), 's1299']]);
}
console.log('clan pool worker: rounds, crashes, drops, payouts and claims passed');
