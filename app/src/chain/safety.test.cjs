// Offline regression harness. Run: node src/chain/safety.test.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const web3 = require('@solana/web3.js');
const A = web3.Keypair.generate(), B = web3.Keypair.generate();
const tests = [];
const test = (name, run) => tests.push({ name, run });
function load(file, mocks = {}, globals = {}) {
  const filename = path.resolve(__dirname, file);
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  vm.runInNewContext(code, { exports, require: id => id in mocks ? mocks[id] : require(id), Buffer, console, setTimeout, clearTimeout, TextEncoder, ...globals }, { filename });
  return exports;
}
function client(options = {}) {
  const data = options.data ?? new Map([['gali-owner', JSON.stringify({ owner: A.publicKey.toBase58() })], ['gali-mwa-auth', 'saved']]);
  let authorized = false, authCalls = 0, signs = 0, sends = 0;
  const rpc = {
    getLatestBlockhash: async () => ({ blockhash: web3.PublicKey.default.toBase58(), lastValidBlockHeight: 10 }),
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: 'confirmed', err: null }] }),
    getBlockHeight: async () => 11,
    sendRawTransaction: async () => { sends++; return 'signature'; },
    ...options.rpc,
  };
  const wallet = {
    authorize: async () => { authCalls++; if (options.authError && authCalls === 1) throw options.authError; authorized = true; return { auth_token: 'fresh', accounts: [{ address: (options.owner ?? A.publicKey).toBuffer().toString('base64') }] }; },
    signAndSendTransactions: async () => { signs++; return ['signature']; },
    signTransactions: async ({ transactions }) => { signs++; for (const tx of transactions) tx.sign(A); return transactions; },
  };
  const c = load('client.ts', {
    './polyfill-web': {},
    '@coral-xyz/anchor': { AnchorProvider: class {}, Program: class { account = {}; }, utils: { bytes: { bs58: { encode: b => Buffer.from(b).toString('hex') } } } },
    '@solana-mobile/mobile-wallet-adapter-protocol-web3js': { transact: fn => fn(wallet) },
    '@solana/web3.js': { ...web3, Connection: class { constructor() { return rpc; } } },
    '@noble/curves/ed25519.js': { ed25519: {} },
    '@react-native-async-storage/async-storage': { getItem: async k => data.get(k) ?? null, setItem: async (k,v) => data.set(k,v), removeItem: async k => data.delete(k) },
    './secure': { getSecret: async k => data.get(k) ?? null, setSecret: async (k,v) => { data.set(k,v); }, removeSecret: async k => { data.delete(k); } },
    'react-native': { Platform: { OS: 'android' } },
    './webWallet': { PickWalletError: class extends Error {} }, './swap': { SWAP_TOKENS: { SKR: { mint: 'SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3' } } }, './nativeEmail': { nativeEmailOn: () => false }, './idl.json': { accounts: [{ name: 'Player', discriminator: [] }] }, './deployment.json': { skrDecimals: 6 },
    './ore/consts': { ORE_MINT: A.publicKey, BOARD_ADDRESS: A.publicKey, minerPda: () => A.publicKey, roundPda: () => A.publicKey }, './ore/accounts': {}, './light': { CLUSTER: 'mainnet-beta', PROGRAM_ID_STR: web3.PublicKey.default.toBase58(), SKR_MINT_STR: A.publicKey.toBase58(), TIP_LIMITS: {}, TIP_SKR_MINT: '', MAX_SESSION_FUND_SOL: .1 },
  }, options.globals);
  return { c, data, rpc, authorized: () => authorized, authCalls: () => authCalls, signs: () => signs, sends: () => sends };
}
test('secure storage migrates a legacy plain-storage key, never loses it when encryption fails', async () => {
  const plain = new Map([['k', 'old']]), vault = new Map();
  let broken = false;
  const mk = () => load('secure.ts', {
    '@react-native-async-storage/async-storage': { getItem: async k => plain.get(k) ?? null, setItem: async (k, v) => plain.set(k, v), removeItem: async k => plain.delete(k) },
    'expo-secure-store': { getItemAsync: async k => { if (broken) throw new Error('x'); return vault.get(k) ?? null; }, setItemAsync: async (k, v) => { if (broken) throw new Error('x'); vault.set(k, v); }, deleteItemAsync: async k => vault.delete(k) },
  });
  let s = mk();
  assert.equal(await s.getSecret('k'), 'old');
  assert.equal(vault.get('k'), 'old'); assert.equal(plain.has('k'), false);
  await s.setSecret('k2', 'v'); assert.equal(vault.get('k2'), 'v'); assert.equal(plain.has('k2'), false);
  broken = true;
  await s.setSecret('k3', 'z'); assert.equal(plain.get('k3'), 'z');
  assert.equal(await s.getSecret('k3'), 'z');
  broken = false; await s.removeSecret('k2'); assert.equal(vault.has('k2'), false);
});
const transfer = owner => [web3.SystemProgram.transfer({ fromPubkey: owner, toPubkey: B.publicKey, lamports: 1 })];
test('cold restored displayed owner A cannot authorize and spend B', async () => {
  const h = client({ owner: B.publicKey });
  await assert.rejects(h.c.sendWithWallet(async owner => transfer(owner), A.publicKey), /Wallet changed/);
  assert.equal(h.signs(), 0);
});
test('wallet cancellation never opens a second authorization prompt', async () => {
  const h = client({ authError: Object.assign(new Error('User cancelled'), { code: -1 }) });
  await assert.rejects(h.c.connectWallet(), /cancelled/);
  assert.equal(h.authCalls(), 1);
});
test('a stale saved token ("authorization request failed") retries once without the token', async () => {
  const h = client({ authError: Object.assign(new Error('authorization request failed'), { code: -1 }) });
  const owner = await h.c.connectWallet();
  assert.equal(owner.toBase58(), A.publicKey.toBase58());
  assert.equal(h.authCalls(), 2);
  assert.equal(h.data.get('gali-mwa-auth'), 'fresh');
});
test('cached wallet rebuilds against fresh round after authorization', async () => {
  const h = client();
  await h.c.connectWallet();
  await h.c.sendWithWallet(async owner => { assert.equal(h.authCalls(), 2, 'built before authorization'); return transfer(owner); }, A.publicKey);
});
test('processed then expired is unknown, signature survives restart, repeat is blocked', async () => {
  const rpc = { getSignatureStatuses: async () => ({ value: [{ confirmationStatus: 'processed', err: null }] }) };
  const h = client({ rpc, globals: { setTimeout: (fn, ms) => (ms === 1000 || ms === 500) ? setTimeout(fn, 0) : setTimeout(fn, ms) } });
  await assert.rejects(h.c.sendWithWallet(async owner => transfer(owner), A.publicKey), /unknown/i);
  assert.equal(h.signs(), 1);
  const saved = [...h.data.entries()].find(([k]) => k.includes('pending'));
  assert.ok(saved && JSON.parse(saved[1]).signature, 'signature must be durable');
  const restarted = client({ data: h.data, rpc });
  await assert.rejects(restarted.c.sendWithWallet(async owner => transfer(owner), A.publicKey), /unknown|pending/i);
  assert.equal(restarted.signs(), 0);
});
test('token RPC outage is unavailable, not zero', async () => {
  const h = client({ rpc: { getTokenAccountBalance: async () => { throw new Error('RPC unavailable'); } } });
  await assert.rejects(h.c.fetchSkrBalance(A.publicKey), /unavailable/);
  await assert.rejects(h.c.fetchOreBalance(A.publicKey, B.publicKey.toBase58()), /unavailable/);
});
test('a missing token account is zero even when a proxy hides the node message', async () => {
  const h = client({ rpc: { getTokenAccountBalance: async () => { throw new Error('502: RPC unavailable'); }, getAccountInfo: async () => null } });
  assert.equal(await h.c.fetchOreBalance(A.publicKey, B.publicKey.toBase58()), 0);
});
test('live wallet still shows claimable SOL when the ORE balance read fails', async () => {
  const b = load('board.ts', {
    './polyfill-web': {}, './client': { connection: {}, fetchSolBalance: async () => 2, fetchOreBalance: async () => { throw new Error('RPC unavailable'); } },
    './light': { REFINING_FEE_BPS: 1000 }, './ore/consts': { ORE_MINT: A.publicKey },
    './ore/read': { ORE_REFINING_BPS: 1000n, fetchOreTreasury: async () => ({ motherlode: 0n }), fetchClock: async () => ({}), fetchOreMiner: async () => null,
      readRewards: () => ({ sol: 1500000000n, unrefined: 0n, refined: 0n, roundId: 7n, checkpointed: true }), needsCheckpoint: () => null },
    './ore/tx': { toSol: (l) => Number(l) / 1e9, toOre: (g) => Number(g) / 1e11 }, './ore/accounts': {},
  });
  const w = await b.fetchLiveWallet(A.publicKey);
  assert.equal(w.sol, 2);
  assert.equal(w.unclaimed.sol, 1.5);
  assert.equal('ore' in w, false);
});
test('live wallet fails visibly when rewards RPC fails', async () => {
  const b = load('board.ts', {
    './polyfill-web': {}, './client': { connection: {}, fetchSolBalance: async () => 2, fetchOreBalance: async () => 3 },
    './light': { REFINING_FEE_BPS: 1000 }, './ore/consts': { ORE_MINT: A.publicKey },
    './ore/read': { ORE_REFINING_BPS: 1000n, fetchOreTreasury: async () => ({ motherlode: 0n }), fetchClock: async () => { throw new Error('rewards RPC unavailable'); }, fetchOreMiner: async () => null },
    './ore/tx': {}, './ore/accounts': {},
  });
  await assert.rejects(b.fetchLiveWallet(A.publicKey), /unavailable/);
});
test('mainnet never creates or funds insecure sessions; existing key remains recoverable', async () => {
  const h = client();
  await assert.rejects(h.c.loadSession(A.publicKey), /disabled.*mainnet/i);
  await assert.rejects(h.c.startSession(A.publicKey, B, false), /disabled.*mainnet/i);
  h.data.set(`gali-session-${A.publicKey.toBase58()}`, JSON.stringify(Array.from(B.secretKey)));
  assert.equal((await h.c.loadSession(A.publicKey)).publicKey.toBase58(), B.publicKey.toBase58());
});
function store(board = {}, chainOverride = {}) {
  const constants = load('../game/constants.ts', { './season': load('../game/season.ts') });
  const pot = load('../game/pot.ts', { './constants': constants });
  const sounds = [];
  const c = { ...client().c, ...chainOverride };
  const s = load('../game/store.ts', {
    '../ui/layout': { PHONE_APP: false }, './txNotice': { txCard: () => null }, './verifiedXp': { addPending() {}, loadVerified: async () => undefined, useVerified: { getState: () => ({ wallet: null, xp: null, pending: 0, at: 0 }), setState() {}, subscribe: () => () => {} } },
    '../config/features': { FEATURE_GALI_PROGRAM: false },
    './lobby': { announce() {}, announceXp() {} }, './oreFeed': { followOreFeed() {}, unfollowOreFeed() {}, freshOre: () => null }, '../chain/lazy': { loadChain: async () => c, loadBoard: async () => board, loadOreTx: async () => ({}) },
    '../chain/light': { oreLive: true, chainReady: false, onChainMode: true, NOTHING_CLAIMABLE: { sol: 0, unrefined: 0, refined: 0, fee: 0 }, short: x => x, isRateLimited: () => false },
    './constants': constants, './pot': pot,
    './sfx': { play: x => sounds.push(x), announce() {}, setMuted() {}, haptic: { win() {}, thud() {}, tap() {}, heavy() {} } },
    './storage': { saveJson() {}, loadJson: async (_, fallback) => fallback },
    './play': { addBonusXp() {}, reportRound() {} },
  }, { setTimeout: () => 0 });
  return { ...s, sounds };
}
test('SOL balance updates even when a secondary ORE/rewards read fails', async () => {
  const h = store(
    { fetchLiveWallet: async () => { throw new Error('ORE rewards unavailable'); } },
    { fetchSolBalance: async () => 0.0523 },
  );
  const g = h.useGame;
  g.setState({ wallet: { ...g.getState().wallet, owner: A.publicKey.toBase58(), sol: 0 } });
  await g.getState().refreshWallet();
  assert.equal(g.getState().wallet.sol, 0.0523, 'independent SOL read must survive secondary failure');
  assert.match(g.getState().wallet.readError ?? '', /unavailable|stale/i);
});
test('wallet refresh outage preserves prior values and flags stale data', async () => {
  const h = store({ fetchLiveWallet: async () => { throw new Error('offline'); } });
  const g = h.useGame;
  g.setState({ wallet: { ...g.getState().wallet, owner: A.publicKey.toBase58(), sol: 12, ore: 3 } });
  await g.getState().refreshWallet();
  assert.match(g.getState().wallet.readError ?? '', /unavailable|stale/i);
  assert.equal(g.getState().wallet.sol, 12);
  assert.equal(g.getState().wallet.ore, 3);
});
test('confirmed claim never promises stale estimated payout', async () => {
  const h = store({ claimBoardSol: async () => 'sig', fetchLiveWallet: async () => { throw new Error('offline'); } });
  const g = h.useGame;
  g.setState({ wallet: { ...g.getState().wallet, owner: A.publicKey.toBase58(), unclaimed: { sol: 123.45 } } });
  await g.getState().claimRewards('sol');
  assert.ok(g.getState().claimedAt > 0, 'confirmed claim stamps the cosmetic event');
  assert.ok(g.getState().toasts.some(t => /confirmed/i.test(t.text)));
  assert.ok(g.getState().toasts.every(t => !t.text.includes('123.4500')));
});
test('failed or unknown claim never fires cosmetic claim juice', async () => {
  const h = store({ claimBoardSol: async () => { throw new Error('Transaction outcome unknown. Do not repeat.'); } });
  const g = h.useGame;
  g.setState({ wallet: { ...g.getState().wallet, owner: A.publicKey.toBase58(), unclaimed: { sol: 1 } } });
  await g.getState().claimRewards('sol');
  assert.equal(g.getState().claimedAt, 0);
  assert.ok(g.getState().toasts.some(t => /unknown/i.test(t.text)));
});
test('live clock uses measured 240-slot span rather than legacy 200', async () => {
  const h = store();
  const st = h.useGame.getState();
  assert.equal(h.roundSpanMs({ ...st, wallet: { ...st.wallet, owner: A.publicKey.toBase58() }, liveClock: { spanMs: 96_000 } }), 96_000);
});
test('Android solo-mask failure cannot discard a valid ORE clock', async () => {
  const h = store({
    fetchOreClock: async () => ({ roundId: 430166n, phase: 'mining', msLeft: 40_000, startSlot: 100n, endSlot: 340n }),
    oreSoloMask: async () => { throw new Error('noble crypto subpath unavailable'); },
    fetchBoardRound: async () => null,
  });
  const g = h.useGame;
  g.setState({ wallet: { ...g.getState().wallet, owner: A.publicKey.toBase58() } });
  g.getState().tick();
  await new Promise((r) => setImmediate(r));
  assert.equal(g.getState().liveClock?.roundId, 430166);
  assert.equal(g.getState().liveClock?.solo, 0);
  assert.equal(g.getState().liveClockError, null);
});
test('disconnected mainnet never simulates a pot, runs or countdown audio', async () => {
  const h = store();
  const g = h.useGame;
  await g.getState().refreshPot();
  assert.equal(g.getState().pot.total, 0);
  const run = { kind: 'lite', blocks: 'all', perRound: .025, total: 1, smartN: 8, manualMask: 0 };
  await g.getState().startRun(run);
  assert.equal(g.getState().run, null);
  g.setState({ roundId: Math.floor(Date.now() / 60000), now: 0 });
  g.getState().tick();
  assert.equal(h.sounds.length, 0);
});
test('claims bind to displayed account even when cached storage differs', async () => {
  let expected;
  const h = store({ claimBoardSol: async owner => { expected = owner; }, fetchLiveWallet: async () => { throw new Error('offline'); } });
  const g = h.useGame;
  g.setState({ wallet: { ...g.getState().wallet, owner: B.publicKey.toBase58(), unclaimed: { sol: 1 } } });
  await g.getState().claimRewards('sol');
  assert.equal(expected?.toBase58(), B.publicKey.toBase58());
});
test('prebuilt mint check: only a Core create to the fee payer passes; transfer, burn and other owners are refused', async () => {
  const { c } = client();
  const CORE = new web3.PublicKey('CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d');
  const asset = web3.Keypair.generate().publicKey, coll = web3.Keypair.generate().publicKey, auth = web3.Keypair.generate().publicKey;
  // create: asset, collection, authority, payer, owner, updateAuthority, systemProgram, logWrapper
  const create = (kind, owner = A.publicKey) => new web3.TransactionInstruction({ programId: CORE, data: Buffer.from([kind, 1, 2, 3]), keys: [asset, coll, auth, A.publicKey, owner, CORE, web3.SystemProgram.programId, CORE].map((pubkey, i) => ({ pubkey, isSigner: i === 0 || i === 2 || i === 3, isWritable: i <= 1 || i === 3 })) });
  const coreIx = (kind) => new web3.TransactionInstruction({ programId: CORE, data: Buffer.from([kind]), keys: [asset, coll, A.publicKey, A.publicKey, B.publicKey, web3.SystemProgram.programId, CORE].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })) });
  const budget = new web3.TransactionInstruction({ programId: new web3.PublicKey('ComputeBudget111111111111111111111111111111'), data: Buffer.from([2, 0, 0, 1, 0]), keys: [] });
  const tx = (...ixs) => { const t = new web3.Transaction({ feePayer: A.publicKey, recentBlockhash: web3.PublicKey.default.toBase58() }); t.add(...ixs); return t; };
  c.checkPrebuilt(tx(budget, create(0)));
  c.checkPrebuilt(tx(budget, create(20)));
  const refused = (t, why) => assert.throws(() => c.checkPrebuilt(t), /Not signed/, why);
  refused(tx(budget, create(20, B.publicKey)), 'create to another owner');
  refused(tx(budget, create(20), coreIx(14)), 'TransferV1');
  refused(tx(budget, create(20), coreIx(12)), 'BurnV1');
  refused(tx(coreIx(15)), 'UpdateV1');
  refused(tx(coreIx(2)), 'AddPluginV1');
  refused(tx(budget, new web3.TransactionInstruction({ programId: CORE, data: Buffer.alloc(0), keys: [] })), 'empty Core data');
});
(async () => {
  let failures = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log('PASS', name); }
    catch (e) { failures++; console.error('FAIL', name, e.message); }
  }
  process.exitCode = failures ? 1 : 0;
})();
