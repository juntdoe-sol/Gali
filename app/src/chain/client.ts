import './polyfill-web';
import { AnchorProvider, BN, Program, utils, type Idl } from '@coral-xyz/anchor';
import { transact, type Web3MobileWallet } from '@solana-mobile/mobile-wallet-adapter-protocol-web3js';
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { Buffer } from 'buffer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getSecret, removeSecret, setSecret } from './secure';
import { Platform } from 'react-native';
import { webConnect, webDisconnect, webOwner, webSign, webSignMessage, PickWalletError as PickError } from './webWallet';
import { nativeEmailConnect, nativeEmailLogout, nativeEmailOn, nativeEmailOwner, nativeEmailSignMessage, nativeEmailSignRaw, nativeEmailSignTx } from './nativeEmail';
export { exportEmailWallet, listWebWallets, PickWalletError, type WebWalletInfo } from './webWallet';
import idlJson from './idl.json';
import deployment from './deployment.json';
import { checkSwap, swapPlan, SWAP_TOKENS, type SwapQuote } from './swap';
import { CLUSTER, MAX_SESSION_FUND_SOL, PROGRAM_ID_STR, REVENUE_WALLET, RPC_URL, retryingFetch, SKR_MINT_STR, TIP_LIMITS, TIP_SKR_MINT } from './light';
import { ORE_MINT, BOARD_ADDRESS, minerPda as oreMinerPda, roundPda as oreRoundPda } from './ore/consts';
import { decodeBoard, decodeMiner, decodeRound } from './ore/accounts';

export { CLUSTER, RPC_URL, chainReady, oreLive, onChainMode, isRateLimited, clockOffsetMs, MAX_SESSION_FUND_SOL, short, explorer } from './light';
// PublicKey for code outside src/chain, which reaches web3 only through this lazily loaded module.
export { PublicKey };
export const PROGRAM_ID = new PublicKey(PROGRAM_ID_STR);
export const SKR_MINT = new PublicKey(SKR_MINT_STR);
/** The real SKR token on mainnet. SKR_MINT above belongs to Gali's own program, which is off on mainnet (a placeholder there). */
const REAL_SKR = new PublicKey(TIP_SKR_MINT || SWAP_TOKENS.SKR.mint);
export const SKR_DECIMALS = deployment.skrDecimals;
export const TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const APP_IDENTITY = { name: 'Gali', uri: 'https://play.gali.lol', icon: 'favicon.png' };
export const connection = new Connection(RPC_URL, { commitment: 'confirmed', fetch: retryingFetch, disableRetryOnRateLimit: true });
const readOnlyWallet = {
  publicKey: Keypair.generate().publicKey,
  signTransaction: async <T,>(t: T) => t,
  signAllTransactions: async <T,>(t: T[]) => t,
};
const provider = new AnchorProvider(connection, readOnlyWallet as never, { commitment: 'confirmed' });
export const program = new Program(idlJson as Idl, provider);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const accounts = program.account as any;

/* ---------- PDAs ---------- */
const find = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
export const pda = {
  config: find(Buffer.from('config')),
  vault: find(Buffer.from('vault')),
  treasury: find(Buffer.from('treasury')),
  motherlode: find(Buffer.from('motherlode')),
  oreTreasury: find(Buffer.from('ore_treasury')),
  oreMotherlode: find(Buffer.from('ore_motherlode')),
  player: (o: PublicKey) => find(Buffer.from('player'), o.toBuffer()),
};
export const ata = (owner: PublicKey, mint = SKR_MINT) =>
  PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID)[0];

/* ---------- reads ---------- */
export interface ChainPlayer {
  points: number;
  xp: number;
  wins: number;
  rounds: number;
  day: number;
  streak: number;
  stakedSkr: number; // whole SKR
  gearMask: number;
  session: string;
  sessionExpires: number;
  skrWon: number; // whole SKR won from the Motherlode Pool
  solDeployed: number; // SOL
  solWon: number; // SOL
  skrMined: number; // whole SKR mined from rounds
}
const toNum = (v: BN | number) => (typeof v === 'number' ? v : Number(v.toString()));
const fromRaw = (v: BN | number) => toNum(v) / 10 ** SKR_DECIMALS;

export async function fetchPlayer(owner: PublicKey): Promise<ChainPlayer | null> {
  const p = await accounts.player.fetchNullable(pda.player(owner));
  if (!p) return null;
  return {
    points: toNum(p.points),
    xp: toNum(p.xp),
    wins: p.wins,
    rounds: p.rounds,
    day: p.day,
    streak: p.streak,
    stakedSkr: fromRaw(p.stakedSkr),
    gearMask: p.gearMask,
    session: p.session.toBase58(),
    sessionExpires: toNum(p.sessionExpires),
    skrWon: fromRaw(p.skrWon),
    solDeployed: toNum(p.solDeployed) / LAMPORTS_PER_SOL,
    solWon: toNum(p.solWon) / LAMPORTS_PER_SOL,
    skrMined: fromRaw(p.skrMined),
  };
}

/** Send the leftover SOL on the session key back to the wallet (keeps enough for one fee). */
export async function sweepSession(owner: PublicKey, session: Keypair) {
  const balance = await connection.getBalance(session.publicKey);
  const amount = balance - 5_000;
  if (amount <= 0) throw new Error('the session key is already empty');
  await sendWithKey(session, [SystemProgram.transfer({ fromPubkey: session.publicKey, toPubkey: owner, lamports: amount })]);
  return amount / LAMPORTS_PER_SOL;
}

export async function fetchSkrBalance(owner: PublicKey, mint = SKR_MINT): Promise<number> {
  try {
    const b = await withTimeout(connection.getTokenAccountBalance(ata(owner, mint)));
    return Number(b.value.uiAmountString ?? b.value.uiAmount ?? 0);
  } catch (e) {
    // A missing token account is zero; transport/rate-limit/malformed-account failures are not. Any failure is
    // checked against the account itself: a proxy can hide the node's "could not find account" behind its own error.
    const info = await (async () => withTimeout(connection.getAccountInfo(ata(owner, mint))))().catch(() => undefined);
    if (info === null) return 0;
    throw e;
  }
}

export const fetchOreBalance = (owner: PublicKey, oreMint: string) => fetchSkrBalance(owner, new PublicKey(oreMint));

/** What the shop needs from the config: the ORE mint it accepts and the dollar rates. */
export interface ShopConfig {
  oreMint: string;
  skrUsd: number; // what one whole SKR costs
  oreUsd: number; // what one whole ORE costs
  gearUsd: number[]; // item price in dollars, by gear id
}
export async function fetchShopConfig(): Promise<ShopConfig> {
  const c = await accounts.config.fetch(pda.config);
  const usd = (micro: BN) => toNum(micro) / 1e6;
  return {
    oreMint: c.oreMint.toBase58(),
    skrUsd: usd(c.skrPriceMicro),
    oreUsd: usd(c.orePriceMicro),
    gearUsd: (c.gearPricesUsd as BN[]).map(usd),
  };
}

/** Current SKR in the Motherlode Pool (whole SKR). */
export async function fetchMotherlodePool(): Promise<number> {
  try {
    const b = await connection.getTokenAccountBalance(pda.motherlode);
    return Number(b.value.uiAmount ?? 0);
  } catch {
    return 0;
  }
}

export const fetchSolBalance = async (k: PublicKey) => (await connection.getBalance(k)) / LAMPORTS_PER_SOL;

export interface LeaderRow {
  owner: string;
  points: number;
  wins: number;
  level: number;
}
let board: { at: number; rows: LeaderRow[] } | null = null;
/** Top 25 by points. Reads only the first 60 bytes of each Player account and caches for a minute. */
export async function fetchLeaderboard(): Promise<LeaderRow[]> {
  if (board && Date.now() - board.at < 60_000) return board.rows;
  const raw = await connection.getProgramAccounts(PROGRAM_ID, {
    dataSlice: { offset: 0, length: 60 }, // discriminator | owner | points | xp | wins
    filters: [{ memcmp: { offset: 0, bytes: utils.bytes.bs58.encode(Buffer.from(playerDisc)) } }],
  });
  const rows = raw
    .map(({ account }) => {
      const d = account.data;
      const v = new DataView(d.buffer, d.byteOffset, d.length);
      return {
        owner: new PublicKey(d.subarray(8, 40)).toBase58(),
        points: Number(v.getBigUint64(40, true)),
        xp: Number(v.getBigUint64(48, true)),
        wins: v.getUint32(56, true),
      };
    })
    .sort((a, b) => b.points - a.points)
    .slice(0, 25)
    .map((r) => ({ owner: r.owner, points: r.points, wins: r.wins, level: levelOf(r.xp) }));
  board = { at: Date.now(), rows };
  return rows;
}
const playerDisc: number[] = (idlJson as { accounts: { name: string; discriminator: number[] }[] }).accounts.find((a) => a.name === 'Player')!.discriminator;
const levelOf = (xp: number) => {
  let l = 1;
  while (xp >= (100 * l * (l + 1)) / 2) l++;
  return l;
};

/* ---------- wallet: Mobile Wallet Adapter on Android, injected browser wallet on web ---------- */
export const IS_WEB = Platform.OS === 'web';
const AUTH_KEY = 'gali-mwa-auth';
let cachedOwner: PublicKey | null = null;
async function authorize(wallet: Web3MobileWallet) {
  const saved = await getSecret(AUTH_KEY);
  const go = (auth_token?: string) => wallet.authorize({ chain: `solana:${CLUSTER}`, identity: APP_IDENTITY, auth_token });
  // A wallet that no longer accepts the saved token answers "-1/authorization request failed" (Phantom does this
  // often). Drop the token and ask once more with no token, which shows a normal approval prompt. A person who
  // declines that prompt gets the error straight away, so cancelling never loops.
  const res = await go(saved ?? undefined).catch(async (e) => {
    const text = String(e?.message ?? e);
    const staleToken = /auth(?:orization)?[_ ]token.*(?:expired|invalid)|(?:expired|invalid).*auth(?:orization)?[_ ]token/i.test(text);
    const refused = /authorization request failed/i.test(text) && !/cancel|declin|denied|reject/i.test(text);
    if (!saved || !(staleToken || refused)) throw e;
    await removeSecret(AUTH_KEY);
    return go();
  });
  await setSecret(AUTH_KEY, res.auth_token);
  cachedOwner = new PublicKey(Buffer.from(res.accounts[0].address, 'base64'));
  return cachedOwner;
}

/** Android: which way this phone signs, a wallet app (MWA) or the email wallet. */
const KIND_KEY = 'gali-native-wallet';
export const NATIVE_APP = 'Wallet app';
export const NATIVE_EMAIL = 'Email';
async function nativeKind(): Promise<'email' | 'app' | null> {
  if (IS_WEB) return null;
  const k = await AsyncStorage.getItem(KIND_KEY);
  return k === 'email' || k === 'app' ? k : null;
}
/** Android signing with the email wallet (no wallet app): true once the player chose email. */
export async function usingEmailWallet() {
  return (await nativeKind()) === 'email';
}

/** `webWallet`: on web, the wallet the player picked from the list; on Android, "Wallet app" or "Email". */
export async function connectWallet(webWallet?: string): Promise<PublicKey> {
  if (IS_WEB) return webConnect(webWallet);
  // Android with email sign-in on: the player picks a wallet app (Seed Vault, Phantom...) or email, once
  const choice = webWallet === NATIVE_EMAIL ? 'email' : webWallet === NATIVE_APP ? 'app' : await nativeKind();
  if (!choice && nativeEmailOn()) throw new PickError([{ name: NATIVE_APP }, { name: NATIVE_EMAIL }]);
  if (choice === 'email') {
    const owner = await nativeEmailConnect();
    await AsyncStorage.setItem(KIND_KEY, 'email');
    cachedOwner = owner;
    return owner;
  }
  if (choice === 'app') await AsyncStorage.setItem(KIND_KEY, 'app');
  // A wallet that starts cold or is locked can miss MWA's first reply window ("TimeoutException: Timed out waiting
  // for response with id=1"). The wallet is awake by the second try, so ask once more, then explain in plain words.
  const timedOut = (e: unknown) => /timeout|timed out/i.test(String((e as Error)?.message ?? e));
  try {
    return await transact(authorize);
  } catch (e) {
    if (!timedOut(e)) throw e;
  }
  try {
    return await transact(authorize);
  } catch (e) {
    if (!timedOut(e)) throw e;
    throw new Error('Your wallet did not answer. Open it, unlock it, then tap Connect wallet again.');
  }
}

export async function disconnectWallet() {
  if (IS_WEB) return webDisconnect();
  if ((await nativeKind()) === 'email') {
    await AsyncStorage.removeItem(KIND_KEY);
    cachedOwner = null;
    return nativeEmailLogout();
  }
  await AsyncStorage.removeItem(KIND_KEY);
  const saved = await getSecret(AUTH_KEY);
  await removeSecret(AUTH_KEY);
  cachedOwner = null;
  if (saved) await transact((w) => w.deauthorize({ auth_token: saved })).catch(() => undefined);
}

/**
 * Wait for a transaction to confirm by polling its status. web3's confirmTransaction
 * waits on a websocket subscription and only checks the status once that socket is
 * up, so an RPC without websockets (or a phone that drops the socket) hangs it until
 * the blockhash expires. Polling works with any HTTP endpoint.
 */
class VerifiedTransactionFailure extends Error {}
export class PendingTransactionError extends Error {
  constructor(public signature: string) {
    super(`Transaction outcome unknown. Do not repeat. Check signature: ${signature}`);
  }
}
const pendingKey = `gali-pending-tx-${CLUSTER}`;
interface PendingTransaction { signature: string; owner: string; lastValidBlockHeight: number }
let sending = false;

/** The latest blockhash, kept for a few seconds so a transaction does not wait a network round trip for one. */
let bhCache: { at: number; v: { blockhash: string; lastValidBlockHeight: number } } | null = null;
const BH_FRESH_MS = 20_000;
export async function freshBlockhash(maxAgeMs = BH_FRESH_MS) {
  if (bhCache && Date.now() - bhCache.at < maxAgeMs) return bhCache.v;
  const v = await withTimeout(connection.getLatestBlockhash());
  bhCache = { at: Date.now(), v };
  return v;
}
/** Called while the app is idle so the next transaction finds a fresh blockhash waiting. */
export function warmBlockhash() {
  void freshBlockhash(8_000).catch(() => undefined);
}

export async function confirmSig(sig: string, lastValidBlockHeight: number, raw?: Uint8Array | Buffer, abortIf?: () => Error | null): Promise<void> {
  let expired = false;
  let landed: Error | 'ok' | null = null;
  const check = async (withHistory: boolean) => {
    try {
      const { value } = await withTimeout(connection.getSignatureStatuses([sig], withHistory ? { searchTransactionHistory: true } : undefined));
      const st = value[0];
      if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) {
        landed = st.err ? new VerifiedTransactionFailure(`Transaction failed on chain (network fee may apply): ${JSON.stringify(st.err)}`) : 'ok';
      }
    } catch {
      /* a slow or failed read: the next check tries again */
    }
  };
  let inflight = 0;
  try {
    for (let i = 0; i < 60 && landed === null; i++) {
      const stop = abortIf?.();
      if (stop) throw stop;
      // Checks overlap: a read through the proxy can take a second or two, and waiting for each before asking again
      // adds that wait to the time you see the result. Two at a time while the transaction is fresh, one after that.
      if (inflight < (i < 16 ? 2 : 1)) {
        inflight++;
        void check(i >= 12).finally(() => { inflight--; });
      }
      // Send the same signed bytes again every couple of seconds. A busy leader can drop a transaction it saw once;
      // the signature is the same, so it can only ever land once, and a duplicate is ignored.
      if (raw && i % 5 === 4) connection.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
      if (i % 12 === 11 && (await withTimeout(connection.getBlockHeight('confirmed'))) > lastValidBlockHeight) {
        expired = true;
        break;
      }
      await new Promise((r) => setTimeout(r, i < 16 ? 450 : 1500));
    }
  } catch (e) {
    if (e instanceof VerifiedTransactionFailure) throw e;
  }
  if (landed === 'ok') return;
  if (landed) throw landed;
  if (expired) {
    // The blockhash is gone. Once the chain is final past it, a transaction that is not on chain never will be.
    try {
      const [{ value }, height] = await Promise.all([
        withTimeout(connection.getSignatureStatuses([sig], { searchTransactionHistory: true })),
        withTimeout(connection.getBlockHeight('finalized')),
      ]);
      const st = value[0];
      if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) {
        if (st.err) throw new VerifiedTransactionFailure(`Transaction failed on chain (network fee may apply): ${JSON.stringify(st.err)}`);
        return;
      }
      if (!st && height > lastValidBlockHeight) throw new VerifiedTransactionFailure("The transaction never landed (the network dropped it). Nothing was spent. Try again.");
    } catch (e) {
      if (e instanceof VerifiedTransactionFailure) throw e;
    }
  }
  throw new PendingTransactionError(sig);
}

/** Reconcile only; never resubmit an uncertain transaction. Null status is not proof of failure. */
export async function reconcilePendingTransaction(): Promise<void> {
  const raw = await AsyncStorage.getItem(pendingKey);
  if (!raw) return;
  const pending: PendingTransaction = JSON.parse(raw);
  let st;
  try {
    st = (await withTimeout(connection.getSignatureStatuses([pending.signature], { searchTransactionHistory: true }))).value[0];
  } catch { throw new PendingTransactionError(pending.signature); }
  if (!st) {
    // No record even in history, and its blockhash has expired: it never landed and never can.
    // Without this an unsent or dropped transaction would lock the wallet out for good.
    let height: number;
    try { height = await withTimeout(connection.getBlockHeight('finalized')); }
    catch { throw new PendingTransactionError(pending.signature); }
    if (height > pending.lastValidBlockHeight) { await AsyncStorage.removeItem(pendingKey); return; }
    throw new PendingTransactionError(pending.signature);
  }
  if (st.confirmationStatus !== 'confirmed' && st.confirmationStatus !== 'finalized') throw new PendingTransactionError(pending.signature);
  await AsyncStorage.removeItem(pendingKey);
  // Stop this invocation even when reconciliation succeeds: the user must review before choosing another action.
  throw new Error(st.err ? 'Previous transaction failed on chain; network fee may apply. Review before retrying.' : 'Previous transaction confirmed. Refresh balances before another action.');
}

/** Persist the signature before waiting, so a crash or lost response cannot hide a possibly-landed tx. */
async function trackAndConfirm(signature: string, owner: PublicKey, lastValidBlockHeight: number, raw?: Uint8Array | Buffer, abortIf?: () => Error | null): Promise<string> {
  // the signature was saved before anything was sent (see broadcastSigned and the wallet path)
  try {
    await confirmSig(signature, lastValidBlockHeight, raw, abortIf);
    await AsyncStorage.removeItem(pendingKey);
    return signature;
  } catch (e) {
    if (e instanceof VerifiedTransactionFailure) { await AsyncStorage.removeItem(pendingKey); throw e; }
    throw e instanceof PendingTransactionError ? e : new PendingTransactionError(signature);
  }
}

async function broadcastSigned(tx: Transaction, owner: PublicKey, lastValidBlockHeight: number): Promise<string> {
  if (!tx.signature || !tx.feePayer?.equals(owner) || !tx.verifySignatures()) throw new Error('Wallet returned an invalid signature');
  return broadcastRaw(utils.bytes.bs58.encode(tx.signature), tx.serialize(), owner, lastValidBlockHeight);
}

async function broadcastRaw(signature: string, raw: Uint8Array | Buffer, owner: PublicKey, lastValidBlockHeight: number): Promise<string> {
  await AsyncStorage.setItem(pendingKey, JSON.stringify({ signature, owner: owner.toBase58(), lastValidBlockHeight } satisfies PendingTransaction));
  // Send and start watching at the same moment: the send can take a second or two, and the watch does not need to wait for it.
  let rejected: Error | null = null;
  void withTimeout(connection.sendRawTransaction(raw, { maxRetries: 0 })).catch((e) => {
    const m = String((e as Error)?.message ?? e);
    // The node simulated it and said no: it was never sent, so say why instead of "outcome unknown".
    if (/simulation failed|custom program error|insufficient (funds|lamports)|AccountNotFound|invalid account/i.test(m) && !/blockhash not found/i.test(m)) {
      rejected = new VerifiedTransactionFailure(`Rejected before sending (nothing was spent): ${m.replace(/\s+/g, ' ').slice(0, 160)}`);
    }
    // anything else (a timeout, a busy node) is uncertain: keep watching, and the same bytes are sent again while waiting
  });
  return trackAndConfirm(signature, owner, lastValidBlockHeight, raw, () => rejected);
}

export async function withTimeout<T>(work: Promise<T>, ms = 12_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Network read timed out')), ms); })]);
  } finally { clearTimeout(timer); }
}

export async function sendWithWallet(build: (owner: PublicKey) => Promise<TransactionInstruction[]>, expectedOwner?: PublicKey): Promise<string> {
  if (sending) throw new Error('A transaction is already pending');
  sending = true;
  try {
    const savedOwner = JSON.parse((await AsyncStorage.getItem('gali-owner')) ?? '{}').owner;
    if (!expectedOwner && !savedOwner) throw new Error('Connect a wallet before signing');
    const displayed = expectedOwner ?? new PublicKey(savedOwner);
    await reconcilePendingTransaction();
    const prepare = async (owner: PublicKey) => {
      if (!owner.equals(displayed)) throw new Error('Wallet changed; reconnect before signing');
      // Fresh round and blockhash after authorization. A timeout cannot continue into signing.
      const [ixs, latest] = await Promise.all([withTimeout(build(owner)), freshBlockhash(10_000)]);
      const tx = new Transaction({ feePayer: owner, ...latest }).add(...ixs);
      return { tx, lastValidBlockHeight: latest.lastValidBlockHeight };
    };
    if (IS_WEB || (await usingEmailWallet())) {
      const owner = IS_WEB ? await webOwner() : await nativeEmailOwner();
      const { tx, lastValidBlockHeight } = await prepare(owner);
      const message = tx.serializeMessage();
      const signed = IS_WEB ? await webSign(tx) : await nativeEmailSignTx(tx);
      if (!message.equals(signed.serializeMessage())) throw new Error('Wallet changed the transaction');
      return await broadcastSigned(signed, owner, lastValidBlockHeight);
    }
    // Which step the wallet link was on, so a failure says where it happened.
    let step = 'opening wallet';
    const sent = await transact(async (wallet) => {
      step = 'wallet authorization';
      const owner = await authorize(wallet);
      step = 'building transaction';
      const { tx, lastValidBlockHeight } = await prepare(owner);
      step = 'wallet approval';
      // signAndSendTransactions is mandatory in MWA 2.0; signTransactions is deprecated and optional.
      const [signature] = await wallet.signAndSendTransactions({ transactions: [tx] });
      if (!signature) throw new Error('Wallet returned no signature');
      await AsyncStorage.setItem(pendingKey, JSON.stringify({ signature, owner: owner.toBase58(), lastValidBlockHeight } satisfies PendingTransaction));
      return { signature, owner, lastValidBlockHeight };
    }).catch((e) => {
      if (/Timed out waiting/i.test(String(e?.message ?? e))) throw new Error('Wallet did not respond. Check your wallet activity before trying again.');
      if (e instanceof Error && !/\(at: /.test(e.message)) e.message = `${e.message} (at: ${step})`;
      throw e;
    });
    return await trackAndConfirm(sent.signature, sent.owner, sent.lastValidBlockHeight);
  } finally { sending = false; }
}

/**
 * What a server-built transaction may hold (the certificate and gear mints): compute budget, a Metaplex Core
 * CreateV1/CreateV2 that mints the new asset to the fee payer, and at most one small SOL fee to Gali's revenue wallet.
 * Anything else (any other Core instruction such as a transfer or burn, a token transfer, SOL to another wallet) is
 * refused unsigned.
 */
const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';
const MPL_CORE_PROGRAM = 'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d';
// mpl-core instruction discriminators (first data byte): CreateV1 = 0, CreateV2 = 20.
const CORE_CREATE_V1 = 0, CORE_CREATE_V2 = 20;
// Account order for both creates: asset, collection, authority, payer, owner, updateAuthority, systemProgram, logWrapper.
const CORE_CREATE_OWNER = 4;
const PREBUILT_MAX_FEE = 0.1 * LAMPORTS_PER_SOL;
export function checkPrebuilt(tx: Transaction) {
  let fees = 0;
  const payer = tx.feePayer;
  for (const ix of tx.instructions) {
    const prog = ix.programId.toBase58();
    if (prog === COMPUTE_BUDGET_PROGRAM) continue;
    if (prog === MPL_CORE_PROGRAM) {
      const kind = ix.data[0];
      const owner = ix.keys[CORE_CREATE_OWNER]?.pubkey;
      if ((kind === CORE_CREATE_V1 || kind === CORE_CREATE_V2) && payer && owner?.equals(payer)) continue;
      throw new Error('This transaction does something unexpected. Not signed.');
    }
    if (ix.programId.equals(SystemProgram.programId) && ix.data.length === 12 && ix.data.readUInt32LE(0) === 2) {
      const lamports = Number(ix.data.readBigUInt64LE(4));
      if (ix.keys[1]?.pubkey.toBase58() === REVENUE_WALLET && lamports <= PREBUILT_MAX_FEE && ++fees === 1) continue;
    }
    throw new Error('This transaction does something unexpected. Not signed.');
  }
}

/**
 * Sign and send a transaction someone else built and already part-signed (the Founding Miner mint: Gali's server
 * signs for the new asset and the collection). The wallet only adds the fee payer's signature. The wallet may not
 * change the message, and the fee payer must be the connected wallet.
 */
export async function sendPrebuilt(raw: Uint8Array, lastValidBlockHeight: number, expectedOwner?: PublicKey): Promise<string> {
  if (sending) throw new Error('A transaction is already pending');
  sending = true;
  try {
    const savedOwner = JSON.parse((await AsyncStorage.getItem('gali-owner')) ?? '{}').owner;
    if (!expectedOwner && !savedOwner) throw new Error('Connect a wallet before signing');
    const displayed = expectedOwner ?? new PublicKey(savedOwner);
    await reconcilePendingTransaction();
    const tx = Transaction.from(Buffer.from(raw));
    if (!tx.feePayer?.equals(displayed)) throw new Error('This transaction is for another wallet');
    checkPrebuilt(tx);
    const message = tx.serializeMessage();
    if (IS_WEB || (await usingEmailWallet())) {
      const owner = IS_WEB ? await webOwner() : await nativeEmailOwner();
      if (!owner.equals(displayed)) throw new Error('Wallet changed; reconnect before signing');
      const signed = IS_WEB ? await webSign(tx) : await nativeEmailSignTx(tx);
      if (!message.equals(signed.serializeMessage())) throw new Error('Wallet changed the transaction');
      return await broadcastSigned(signed, owner, lastValidBlockHeight);
    }
    let step = 'opening wallet';
    const sent = await transact(async (wallet) => {
      step = 'wallet authorization';
      const owner = await authorize(wallet);
      if (!owner.equals(displayed)) throw new Error('Wallet changed; reconnect before signing');
      step = 'wallet approval';
      const [signature] = await wallet.signAndSendTransactions({ transactions: [tx] });
      if (!signature) throw new Error('Wallet returned no signature');
      await AsyncStorage.setItem(pendingKey, JSON.stringify({ signature, owner: owner.toBase58(), lastValidBlockHeight } satisfies PendingTransaction));
      return { signature, owner };
    }).catch((e) => {
      if (/Timed out waiting/i.test(String(e?.message ?? e))) throw new Error('Wallet did not respond. Check your wallet activity before trying again.');
      if (e instanceof Error && !/\(at: /.test(e.message)) e.message = `${e.message} (at: ${step})`;
      throw e;
    });
    return await trackAndConfirm(sent.signature, sent.owner, lastValidBlockHeight);
  } finally { sending = false; }
}

/**
 * Send SOL from the connected wallet to another address (the email wallet's "Send out" in the Profile). The wallet
 * shows its own approval; nothing is sent without it.
 */
export async function sendSolOut(to: string, lamports: number, expectedOwner: string): Promise<string> {
  let dest: PublicKey;
  try {
    dest = new PublicKey(to.trim());
  } catch {
    throw new Error('That is not a Solana address.');
  }
  if (dest.toBase58() === expectedOwner) throw new Error('That is this wallet. Paste the address you want to send to.');
  if (!Number.isSafeInteger(lamports) || lamports <= 0) throw new Error('Enter an amount of SOL.');
  return sendWithWallet(async (owner) => [SystemProgram.transfer({ fromPubkey: owner, toPubkey: dest, lamports })], new PublicKey(expectedOwner));
}

/** Send ORE or SKR out of the email wallet to any wallet address (Profile, My wallet). */
export async function sendTokenOut(token: 'ORE' | 'SKR', to: string, amount: number, expectedOwner: string): Promise<string> {
  let dest: PublicKey;
  try {
    dest = new PublicKey(to.trim());
  } catch {
    throw new Error('That is not a Solana address.');
  }
  // a token account or a program address is not a wallet: tokens sent there can be lost
  if (!PublicKey.isOnCurve(dest.toBytes())) throw new Error('That is not a wallet address. Paste the wallet, not a token account.');
  if (dest.toBase58() === expectedOwner) throw new Error('That is this wallet. Paste the address you want to send to.');
  if (!(amount > 0) || !Number.isFinite(amount)) throw new Error('Enter an amount.');
  return sendToken(token, dest, amount, token === 'SKR' ? REAL_SKR : ORE_MINT, new PublicKey(expectedOwner));
}
/**
 * Swap SOL, ORE and SKR in the phone app's email wallet (chain/swap.ts, through Jupiter). The plan is checked, the
 * wallet signs exactly the message built here, and the chain refuses less than the minimum the player saw.
 */
export async function swapTokens(quote: SwapQuote, expectedOwner: string): Promise<string> {
  if (CLUSTER !== 'mainnet') throw new Error('Swaps work on mainnet only.');
  if (IS_WEB || !(await usingEmailWallet())) throw new Error('Swap in your wallet app.');
  if (sending) throw new Error('A transaction is already pending');
  sending = true;
  try {
    const owner = await nativeEmailOwner();
    if (owner.toBase58() !== expectedOwner) throw new Error('Wallet changed; reconnect before signing');
    await reconcilePendingTransaction();
    const plan = await swapPlan(quote, expectedOwner);
    checkSwap(plan, quote, expectedOwner, (mint) => ata(owner, new PublicKey(mint)).toBase58());
    const [latest, ...tables] = await Promise.all([freshBlockhash(10_000), ...plan.tables.map((t) => withTimeout(connection.getAddressLookupTable(new PublicKey(t))))]);
    const message = new TransactionMessage({
      payerKey: owner,
      recentBlockhash: latest.blockhash,
      instructions: plan.ixs.map((i) => new TransactionInstruction({ programId: new PublicKey(i.programId), keys: i.accounts.map((k) => ({ ...k, pubkey: new PublicKey(k.pubkey) })), data: Buffer.from(i.data, 'base64') })),
    }).compileToV0Message(tables.flatMap((t) => (t.value ? [t.value] : [])));
    const signed = VersionedTransaction.deserialize(await nativeEmailSignRaw(new VersionedTransaction(message).serialize()));
    if (!Buffer.from(signed.message.serialize()).equals(Buffer.from(message.serialize()))) throw new Error('Wallet changed the transaction');
    if (signed.signatures.length !== 1 || signed.signatures[0].every((b) => b === 0)) throw new Error('Wallet returned an invalid signature');
    return await broadcastRaw(utils.bytes.bs58.encode(signed.signatures[0]), signed.serialize(), owner, latest.lastValidBlockHeight);
  } finally { sending = false; }
}

/** How much SKR a wallet holds (0 when it has no SKR account). */
export async function skrBalance(owner: string): Promise<number> {
  try {
    const r = await connection.getTokenAccountBalance(ata(new PublicKey(owner), REAL_SKR));
    return r.value.uiAmount ?? 0;
  } catch {
    return 0;
  }
}

/** Pay for an early rename: `lamports` from the connected wallet to Gali's revenue wallet. Returns the signature. */
export async function payNameChange(lamports: number, expectedOwner: string): Promise<string> {
  if (!Number.isSafeInteger(lamports) || lamports <= 0 || lamports > 200_000_000) throw new Error('Unexpected rename price');
  const to = new PublicKey(REVENUE_WALLET);
  return sendWithWallet(async (owner) => [SystemProgram.transfer({ fromPubkey: owner, toPubkey: to, lamports })], new PublicKey(expectedOwner));
}

export async function sendWithKey(signer: Keypair, ixs: TransactionInstruction[]): Promise<string> {
  if (sending) throw new Error('A transaction is already pending');
  sending = true;
  try {
    await reconcilePendingTransaction();
    const { blockhash, lastValidBlockHeight } = await freshBlockhash();
    const tx = new Transaction({ feePayer: signer.publicKey, blockhash, lastValidBlockHeight }).add(...ixs);
    tx.sign(signer);
    return await broadcastSigned(tx, signer.publicKey, lastValidBlockHeight);
  } finally { sending = false; }
}

/* ---------- session key: one wallet approval, then rounds are silent ---------- */
const sessionKey = (owner: PublicKey) => `gali-session-${owner.toBase58()}`;
export function assertSessionFundingAllowed() {
  if (String(CLUSTER).startsWith('mainnet')) throw new Error('Session creation and funding are disabled on mainnet; existing keys remain available for recovery');
}
export async function loadSession(owner: PublicKey): Promise<Keypair> {
  const raw = await getSecret(sessionKey(owner));
  if (raw) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
  assertSessionFundingAllowed();
  const k = Keypair.generate();
  await setSecret(sessionKey(owner), JSON.stringify(Array.from(k.secretKey)));
  return k;
}

export const SESSION_HOURS = 24;
export const SESSION_FUND_SOL = 0.05;

/** `needSol`: SOL the session key should hold afterwards (for SOL deploys); topped up in the same approval. */
export async function startSession(owner: PublicKey, session: Keypair, hasPlayer: boolean, needSol = 0) {
  assertSessionFundingAllowed();
  const expires = Math.floor(Date.now() / 1000) + SESSION_HOURS * 3600;
  const bal = (await connection.getBalance(session.publicKey)) / LAMPORTS_PER_SOL;
  const want = Math.max(SESSION_FUND_SOL, needSol + 0.01);
  const fundSol = bal < Math.max(0.02, needSol + 0.005) ? Math.min(MAX_SESSION_FUND_SOL, want - bal) : 0;
  const fund = Math.max(0, Math.round(fundSol * LAMPORTS_PER_SOL));
  return sendWithWallet(async (o) => {
    if (!o.equals(owner)) throw new Error('Wallet changed; reconnect');
    const ixs: TransactionInstruction[] = [];
    if (!hasPlayer)
      ixs.push(await program.methods.initPlayer().accountsStrict({ owner: o, player: pda.player(o), systemProgram: SystemProgram.programId }).instruction());
    ixs.push(
      await program.methods
        .setSession(session.publicKey, new BN(expires), new BN(fund))
        .accountsStrict({ owner: o, player: pda.player(o), session: session.publicKey, systemProgram: SystemProgram.programId })
        .instruction(),
    );
    return ixs;
  });
}

/* ---------- SKR transfers between miners ---------- */
const TRANSFER_CHECKED = 12;
export async function sendSkr(to: PublicKey, amount: number) {
  return sendWithWallet(async (o) => {
    if (o.equals(to)) throw new Error("You can't send SKR to yourself");
    const dest = ata(to);
    const createIdempotent = new TransactionInstruction({
      programId: ASSOCIATED_TOKEN_PROGRAM_ID,
      keys: [
        { pubkey: o, isSigner: true, isWritable: true },
        { pubkey: dest, isSigner: false, isWritable: true },
        { pubkey: to, isSigner: false, isWritable: false },
        { pubkey: SKR_MINT, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data: Buffer.from([1]),
    });
    const data = Buffer.alloc(10);
    data[0] = TRANSFER_CHECKED;
    new DataView(data.buffer, data.byteOffset, 10).setBigUint64(1, BigInt(Math.round(amount * 10 ** SKR_DECIMALS)), true);
    data[9] = SKR_DECIMALS;
    const transfer = new TransactionInstruction({
      programId: TOKEN_PROGRAM_ID,
      keys: [
        { pubkey: ata(o), isSigner: false, isWritable: true },
        { pubkey: SKR_MINT, isSigner: false, isWritable: false },
        { pubkey: dest, isSigner: false, isWritable: true },
        { pubkey: o, isSigner: true, isWritable: false },
      ],
      data,
    });
    return [createIdempotent, transfer];
  });
}

/* ---------- Lobby tips: SOL, ORE or SKR from one player to another ---------- */
const TOKEN_2022 = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
export type TipToken = 'SOL' | 'ORE' | 'SKR';
export async function sendTip(token: TipToken, to: PublicKey, amount: number) {
  // only the preset amounts the lobby offers go through, whatever calls this
  if (!(TIP_LIMITS[token] as readonly number[]).includes(amount)) throw new Error('Pick one of the tip amounts');
  if (token === 'SKR' && !TIP_SKR_MINT) throw new Error('SKR tips are not set up in this build');
  return sendToken(token, to, amount, token === 'SKR' ? new PublicKey(TIP_SKR_MINT) : ORE_MINT);
}

/** Gali's card wallet: holds each Mining Card's SOL until the code is redeemed. Fixed in the build, never from the server. */
export const CARD_WALLET = (typeof process !== 'undefined' ? process.env.EXPO_PUBLIC_CARD_WALLET : undefined) ?? '';
/**
 * Buy a Mining Card (game/miningCards.ts): `pay` lamports to the card wallet and `fee` (Gali's 1%) to the revenue
 * wallet, in one transaction. The addresses are fixed in the app, and the amount must fit the card's dollar value
 * at any SOL price above $20, so a wrong quote can never send a player's SOL anywhere else or charge far too much.
 */
export async function payCardSol(value: number, to: string, pay: number, feeTo: string, fee: number, expectedOwner: string): Promise<string> {
  if (!CARD_WALLET || to !== CARD_WALLET || feeTo !== REVENUE_WALLET) throw new Error('This payment is not going to Gali. Payment not sent.');
  if (!Number.isSafeInteger(pay) || !Number.isSafeInteger(fee) || pay <= 0 || fee < 0) throw new Error('Bad card price. Payment not sent.');
  if (pay > (value / 20) * LAMPORTS_PER_SOL + 20_000 || fee > Math.ceil(pay / 100)) throw new Error('This card price looks wrong. Payment not sent.');
  const owner = new PublicKey(expectedOwner);
  return sendWithWallet(async (o) => {
    if (!o.equals(owner)) throw new Error('Wallet changed; reconnect before paying');
    const have = await withTimeout(connection.getBalance(o)).catch(() => undefined);
    if (have !== undefined && have < pay + fee + 10_000) throw new Error('Not enough SOL in your wallet. Nothing was sent.');
    const ixs = [SystemProgram.transfer({ fromPubkey: o, toPubkey: new PublicKey(CARD_WALLET), lamports: pay })];
    if (fee > 0) ixs.push(SystemProgram.transfer({ fromPubkey: o, toPubkey: new PublicKey(REVENUE_WALLET), lamports: fee }));
    return ixs;
  }, owner);
}

/** Put SOL in a clan pool. The caller has checked that Gali's key signed the address (game/ticket.ts poolAddressOk). */
export async function payClanPool(address: string, lamports: number, expectedOwner: string): Promise<string> {
  if (!Number.isSafeInteger(lamports) || lamports < 10_000_000) throw new Error('The smallest deposit is 0.01 SOL.');
  const owner = new PublicKey(expectedOwner);
  return sendWithWallet(async (o) => {
    if (!o.equals(owner)) throw new Error('Wallet changed; reconnect before paying');
    return [SystemProgram.transfer({ fromPubkey: o, toPubkey: new PublicKey(address), lamports })];
  }, owner);
}

/** Pay Gali in SKR or ORE (NUGS packs, game/nugsShop.ts): `amount` of the token from the signed-in wallet to `to`. */
export async function payToken(token: 'SKR' | 'ORE', to: string, amount: number, expectedOwner: string): Promise<string> {
  if (!(amount > 0)) throw new Error('Nothing to pay');
  // a NUGS pack is always paid to Gali's revenue wallet: never to an address the server names
  if (to !== REVENUE_WALLET) throw new Error('This payment is not going to Gali. Payment not sent.');
  return sendToken(token, new PublicKey(to), amount, token === 'SKR' ? REAL_SKR : ORE_MINT, new PublicKey(expectedOwner));
}

async function sendToken(token: TipToken, to: PublicKey, amount: number, mint: PublicKey, expectedOwner?: PublicKey) {
  return sendWithWallet(async (o) => {
    if (o.equals(to)) throw new Error("You can't send to yourself");
    if (token === 'SOL') return [SystemProgram.transfer({ fromPubkey: o, toPubkey: to, lamports: Math.round(amount * LAMPORTS_PER_SOL) })];
    const info = await withTimeout(connection.getAccountInfo(mint));
    if (!info) throw new Error(`${token} token not found on this network`);
    const prog = info.owner;
    if (!prog.equals(TOKEN_PROGRAM_ID) && !prog.equals(TOKEN_2022)) throw new Error(`${token} mint is not a token`);
    const decimals = info.data[44];
    const addr = (w: PublicKey) => PublicKey.findProgramAddressSync([w.toBuffer(), prog.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID)[0];
    const src = addr(o);
    const dest = addr(to);
    // say so before the wallet opens: no account means none of this token. A read that fails never blocks the payment
    const from = await withTimeout(connection.getAccountInfo(src)).catch(() => undefined);
    if (from !== undefined && (from === null || new DataView(from.data.buffer, from.data.byteOffset, from.data.length).getBigUint64(64, true) < BigInt(Math.round(amount * 10 ** decimals)))) throw new Error(`Not enough ${token} in your wallet. Nothing was sent.`);
    const make = new TransactionInstruction({
      programId: ASSOCIATED_TOKEN_PROGRAM_ID,
      keys: [
        { pubkey: o, isSigner: true, isWritable: true },
        { pubkey: dest, isSigner: false, isWritable: true },
        { pubkey: to, isSigner: false, isWritable: false },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: prog, isSigner: false, isWritable: false },
      ],
      data: Buffer.from([1]),
    });
    const data = Buffer.alloc(10);
    data[0] = TRANSFER_CHECKED;
    new DataView(data.buffer, data.byteOffset, 10).setBigUint64(1, BigInt(Math.round(amount * 10 ** decimals)), true);
    data[9] = decimals;
    const xfer = new TransactionInstruction({
      programId: prog,
      keys: [
        { pubkey: src, isSigner: false, isWritable: true },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: dest, isSigner: false, isWritable: true },
        { pubkey: o, isSigner: true, isWritable: false },
      ],
      data,
    });
    return [make, xfer];
  }, expectedOwner);
}
export const tipSkrReady = Boolean(TIP_SKR_MINT);

/**
 * Sign plain text with the wallet itself (a sign-in: no transaction, no fee). Returns the wallet and the
 * 64-byte signature as base64, checked here before it is handed back. Some wallets return the message
 * with the signature attached, so the signature is found by checking which part verifies.
 */
export async function signTextWithWallet(text: string): Promise<{ owner: string; sig: string }> {
  const msg = new TextEncoder().encode(text);
  let owner: PublicKey;
  let out: Uint8Array;
  if (IS_WEB) {
    owner = await webOwner();
    out = await webSignMessage(msg);
  } else if (await usingEmailWallet()) {
    owner = await nativeEmailOwner();
    out = await nativeEmailSignMessage(msg);
  } else {
    const r = await transact(async (w) => {
      const o = await authorize(w);
      const [signed] = await w.signMessages({ addresses: [Buffer.from(o.toBytes()).toString('base64')], payloads: [msg] });
      return { o, signed };
    });
    owner = r.o;
    out = r.signed;
  }
  const pk = owner.toBytes();
  const tries = out.length === 64 ? [out] : [out.slice(out.length - 64), out.slice(0, 64)];
  const sig = tries.find((t) => t.length === 64 && ed25519.verify(t, msg, pk));
  if (!sig) throw new Error('The wallet did not sign the text. Try again.');
  return { owner: owner.toBase58(), sig: Buffer.from(sig).toString('base64') };
}

/** Sign a chat message with the session key (the chat server checks it against the Player account). */
export function signWithSession(session: Keypair, message: string) {
  const sig = ed25519.sign(new TextEncoder().encode(message), session.secretKey.slice(0, 32));
  return Buffer.from(sig).toString('base64');
}

/**
 * Check that `wallet` really controls `session` right now (its on-chain Player names that key and it
 * hasn't expired) and that `sig` is the session key's signature of `message`. Player reads are cached.
 */
const playerCache = new Map<string, { at: number; p: ChainPlayer | null }>();
export async function verifySessionClaim(wallet: string, session: string, message: string, sigB64: string): Promise<boolean> {
  try {
    const hit = playerCache.get(wallet);
    const fresh = hit && Date.now() - hit.at < 60_000;
    const p = fresh ? hit!.p : await fetchPlayer(new PublicKey(wallet));
    if (!fresh) {
      if (playerCache.size > 200) playerCache.clear(); // peers can't grow this without bound
      playerCache.set(wallet, { at: Date.now(), p });
    }
    if (!p || p.session !== session || p.sessionExpires * 1000 < Date.now()) return false;
    return ed25519.verify(Buffer.from(sigB64, 'base64'), new TextEncoder().encode(message), new PublicKey(session).toBytes());
  } catch {
    return false;
  }
}

/* ---------- SKR actions (wallet approval each) ---------- */
const raw = (whole: number) => new BN(Math.round(whole * 10 ** SKR_DECIMALS).toString());

export const stakeSkr = (amount: number) =>
  sendWithWallet(async (o) => [
    await program.methods
      .stakeSkr(raw(amount))
      .accountsStrict({ owner: o, config: pda.config, player: pda.player(o), skrMint: SKR_MINT, userAta: ata(o), vault: pda.vault, tokenProgram: TOKEN_PROGRAM_ID })
      .instruction(),
  ]);

export const unstakeSkr = (amount: number) =>
  sendWithWallet(async (o) => [
    await program.methods
      .unstakeSkr(raw(amount))
      .accountsStrict({
        owner: o,
        config: pda.config,
        player: pda.player(o),
        skrMint: SKR_MINT,
        userAta: ata(o),
        vault: pda.vault,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction(),
  ]);

/**
 * The most raw tokens a buyer accepts for `item`: the price the program will compute from the
 * config right now (usd_micro * 10^decimals / rate_micro, floored, exactly as `token_units` does),
 * plus 2% slack. If the rate moves further than that before the transaction lands, the program
 * refuses with PriceAboveMax instead of charging more.
 */
const MAX_PRICE_SLACK_BPS = 200n;
async function maxPriceFor(item: number, pay: 'skr' | 'ore', mint: PublicKey): Promise<BN> {
  const c = await accounts.config.fetch(pda.config);
  const usd = (c.gearPricesUsd as BN[])[item];
  if (!usd || usd.isZero()) throw new Error('That item is not for sale.');
  const rate = BigInt((pay === 'skr' ? c.skrPriceMicro : c.orePriceMicro).toString());
  if (rate === 0n) throw new Error('No exchange rate is set for that token.');
  const decimals = (await connection.getTokenSupply(mint)).value.decimals;
  const price = (BigInt(usd.toString()) * 10n ** BigInt(decimals)) / rate;
  const max = price + (price * MAX_PRICE_SLACK_BPS + 9_999n) / 10_000n; // round the slack up
  return new BN(max.toString());
}

/** Buy gear with ORE at the config's dollar rate. The mint must be the one the config names. */
export const buyGearOre = (item: number, oreMintB58: string) =>
  sendWithWallet(async (o) => {
    const oreMint = new PublicKey(oreMintB58);
    const maxPrice = await maxPriceFor(item, 'ore', oreMint);
    return [
      await program.methods
      .buyGearOre(item, maxPrice)
      .accountsStrict({
        owner: o,
        config: pda.config,
        player: pda.player(o),
        oreMint,
        userAta: ata(o, oreMint),
        oreTreasury: pda.oreTreasury,
        oreMotherlode: pda.oreMotherlode,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction(),
    ];
  });

export const buyGear = (item: number) =>
  sendWithWallet(async (o) => {
    const maxPrice = await maxPriceFor(item, 'skr', SKR_MINT);
    return [
      await program.methods
        .buyGear(item, maxPrice)
        .accountsStrict({ owner: o, config: pda.config, player: pda.player(o), skrMint: SKR_MINT, userAta: ata(o), treasury: pda.treasury, motherlode: pda.motherlode, tokenProgram: TOKEN_PROGRAM_ID })
        .instruction(),
    ];
  });

export async function requestDevnetSol(owner: PublicKey) {
  const sig = await connection.requestAirdrop(owner, LAMPORTS_PER_SOL);
  await connection.confirmTransaction(sig, 'confirmed');
  return sig;
}

/* ---------- Gali's record and jackpot claim, riding along with the next ORE deploy ---------- */
/** How many ORE rounds after a hit its jackpot can still be claimed (RELEASE_AFTER_ROUNDS in the program). */
const JACKPOT_CLAIM_ROUNDS = 10_000n;
const u64le = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};
/** ORE's winning square for a round's entropy, as programs/gali/src/ore.rs works it out; null while undrawn or refunded. */
function winningSquare(entropy: Uint8Array): number | null {
  if (entropy.length !== 32 || entropy.every((b) => b === 0) || entropy.every((b) => b === 0xff)) return null;
  let rng = 0n;
  for (let w = 0; w < 4; w++) rng ^= Buffer.from(entropy.slice(w * 8, w * 8 + 8)).readBigUInt64LE(0);
  return Number(rng % 25n);
}

/**
 * Gali's `record_ore_round`, and `claim_jackpot` when that round hit ORE's motherlode and the player was on the winning
 * square, for the finished round the player's ORE miner still holds. They go between ORE's checkpoint and the next
 * deploy in the same transaction: the deploy replaces the round in the miner, after which neither could run any more,
 * so a player who keeps mining no longer forfeits points or a jackpot by deploying first.
 *
 * Empty when Gali's program is not live on this network, the player has no Gali account, the round is already
 * recorded, or anything about it would make the program refuse: an instruction that fails would sink the deploy.
 */
export async function galiRoundIxs(owner: PublicKey): Promise<TransactionInstruction[]> {
  try {
    const [cfgInfo, playerInfo, boardInfo, minerInfo] = await connection.getMultipleAccountsInfo([pda.config, pda.player(owner), BOARD_ADDRESS, oreMinerPda(owner)]);
    if (!cfgInfo || !playerInfo || !boardInfo || !minerInfo || !cfgInfo.owner.equals(PROGRAM_ID) || !playerInfo.owner.equals(PROGRAM_ID)) return [];
    const cfg = program.coder.accounts.decode('config', cfgInfo.data);
    const player = program.coder.accounts.decode('player', playerInfo.data);
    if (cfg.paused) return [];
    const current = decodeBoard(boardInfo.data).roundId;
    const miner = decodeMiner(minerInfo.data);
    const roundId = miner.roundId;
    if (roundId >= current || !miner.deployed.some((v) => v > 0n)) return [];
    const roundInfo = await connection.getAccountInfo(oreRoundPda(roundId));
    if (!roundInfo) return [];
    const round = decodeRound(roundInfo.data);
    if (round.slotHash.every((b) => b === 0)) return []; // not drawn yet
    const oreRound = oreRoundPda(roundId);
    const oreMiner = oreMinerPda(owner);
    const ixs: TransactionInstruction[] = [];
    if (BigInt(player.lastOreRound.toString()) < roundId) {
      ixs.push(
        await program.methods
          .recordOreRound(new BN(roundId.toString()))
          .accountsStrict({ cranker: owner, config: pda.config, player: pda.player(owner), oreBoard: BOARD_ADDRESS, oreRound, oreMiner })
          .instruction(),
      );
    }
    const square = winningSquare(round.slotHash);
    const onIt = square !== null && miner.deployed[square] > 0n;
    if (round.motherlode > 0n && onIt && BigInt(player.jackpotRound.toString()) < roundId && current - roundId < JACKPOT_CLAIM_ROUNDS) {
      const skrMint = new PublicKey(cfg.skrMint);
      const oreMint = new PublicKey(cfg.oreMint);
      ixs.push(
        await program.methods
          .claimJackpot(new BN(roundId.toString()))
          .accountsStrict({
            owner,
            config: pda.config,
            player: pda.player(owner),
            jackpot: find(Buffer.from('jackpot'), u64le(roundId)),
            skrMint,
            oreMint,
            motherlode: pda.motherlode,
            oreMotherlode: pda.oreMotherlode,
            ownerSkr: ata(owner, skrMint),
            ownerOre: ata(owner, oreMint),
            oreBoard: BOARD_ADDRESS,
            oreRound,
            oreMiner,
            tokenProgram: TOKEN_PROGRAM_ID,
            associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          })
          .instruction(),
      );
    }
    return ixs;
  } catch {
    return []; // Gali's extras never stop a deploy
  }
}

/** True when these instructions would run as one transaction (a simulation without signatures). */
export async function simulates(owner: PublicKey, ixs: TransactionInstruction[]): Promise<boolean> {
  try {
    // the node swaps in its own recent blockhash, so this is one round trip instead of two
    const msg = new TransactionMessage({ payerKey: owner, recentBlockhash: PublicKey.default.toBase58(), instructions: ixs }).compileToLegacyMessage();
    const r = await connection.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' });
    return !r.value.err;
  } catch {
    return false;
  }
}
