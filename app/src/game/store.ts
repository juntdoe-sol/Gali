import { addBonusXp, addCaveXp, reportRound } from './play';
import { PHONE_APP } from '../ui/layout';
import { txCard } from './txNotice';
import { addPending, loadVerified, useVerified } from './verifiedXp';
import { create } from 'zustand';
import { FEATURE_GALI_PROGRAM } from '../config/features';
import type { Keypair, PublicKey } from '@solana/web3.js';
import { loadBoard, loadChain, loadOreTx, type BoardMod } from '../chain/lazy';
import type { OreClock } from '../chain/board';
import { followOreFeed, freshOre } from './oreFeed';
import type { OreFeedFrame } from './relay';
import { announce, announceXp } from './lobby';
import {
  chainReady, clockOffsetMs, isPickWalletError, isRateLimited, MAX_SESSION_FUND_SOL, NOTHING_CLAIMABLE,
  onChainMode, oreLive, PLATFORM_FEE_BPS, REFINING_FEE, short,
  type ChainPlayer, type Claimable, type ShopConfig, type WebWalletInfo,
} from '../chain/light';
import {
  ACHIEVEMENTS, BLOCKS, boostFor, FREE_GEAR_MASK, GEAR, LOCK_MS, NFT_GEAR, galiDay, levelFromXp, MOTHERLODE_ODDS,
  pointsFor, QUESTS, REVEAL_MIN_MS, ROUND_REWARD_ORE, ROUND_SECS, type Gear,
} from './constants';
import { holds } from './nftGear';
import { addToPot, emptyPot, fmtOreAmt, idxOf, maskOf, MIN_SOL_PER_BLOCK, payoutFor, practiceMotherlode, practiceOreMotherlode, PRACTICE_SOL, randomPick, simPot, soloMask, DEFAULT_SMART, SMART_COUNTS, type PotView } from './pot';
import { announce as say, haptic, play, setMuted } from './sfx';
import { loadJson, saveJson } from './storage';

export type Phase = 'mining' | 'settling' | 'reveal';

export interface RoundResult {
  roundId: number;
  winning: number;
  covered: number;
  won: boolean;
  points: number;
  motherlode: boolean;
  onChain: boolean;
  skr: number; // your share of Gali's SKR Motherlode Pool
  oreMotherlode: number; // your share of ORE's own motherlode
  solIn: number; // SOL deployed this round
  solOut: number; // SOL given back this round (after fees; credited to Unclaimed)
  oreMined: number; // ORE the gold spot mined this round
  split?: boolean; // the round's SKR was split (false: a solo spot won and one miner took it)
  lucky?: boolean; // you were the lucky winner
  auto?: boolean; // a round of an autopilot run
}

export interface Preset {
  amount: string; // older saves: SOL per round (no longer used)
  perSpot?: string; // SOL on each spot, like the amount per block on other mining boards
  perRound?: string; // PRO: SOL a round, split evenly over the tiles (like ORE)
  blocks: 'manual' | 'all' | 'smart';
  smartN: number;
  rounds: number;
}
const defaultPresets = (): Preset[] => [
  { amount: '', perSpot: '0.001', blocks: 'manual', smartN: 8, rounds: 1 },
  { amount: '', perSpot: '0.001', blocks: 'smart', smartN: 8, rounds: 5 },
  { amount: '', perSpot: '0.0005', blocks: 'smart', smartN: 15, rounds: 10 },
  { amount: '', perSpot: '0.0002', blocks: 'all', smartN: 25, rounds: 20 },
];

export type DockTab = 'lite' | 'pro' | 'ai';
export type LiteMode = 'all' | 'smart' | 'pick';

export interface Run {
  kind: 'lite' | 'pro';
  perRound: number; // SOL (LITE: spread over the spots)
  perSpot?: number; // PRO: fixed SOL on each spot
  blocks: Preset['blocks'];
  smartN: number;
  manualMask: number;
  total: number; // rounds planned
  /** live: rounds run from an ORE automation, signed by the device key (no wallet pop-up per round) */
  automated?: boolean;
  left: number;
  lastRound: number;
}

/** An autopilot round that should stay quiet: a small note instead of the big pop-up. A motherlode or a solo win always pops. */
export function quietPop(r: RoundResult, save: { autoPopBig?: boolean }): boolean {
  return Boolean(r.auto) && !save.autoPopBig && !(r.motherlode && r.won) && !r.lucky;
}

export interface Pending {
  roundId: number;
  mask: number;
  boostBps: number;
  onChain: boolean;
  perBlock: number; // SOL on each covered block
  total: number; // SOL deployed
  /** the mask is exactly what ORE deployed (false for Smart autopilot: ORE picks those spots itself) */
  exact?: boolean;
  /** one round of a multi-round run (autopilot): its result shows as a small note, not the big pop-up */
  auto?: boolean;
}

export interface Toast {
  id: number;
  text: string;
  tone: 'good' | 'bad' | 'info' | 'gold';
}

export interface Save {
  xp: number; // practice xp + quest/mole bonus xp
  bonusXp: number; // quest/mole xp that isn't on-chain
  points: number; // practice points
  wins: number;
  digs: number; // rounds played in practice mode
  dayStreak: number;
  lastDigDay: string;
  winStreak: number;
  bestStreak: number;
  moles: number;
  achievements: string[];
  questDay: string;
  questProgress: Record<string, number>;
  questClaimed: string[];
  /** lifetime counts of things done around Gali (track()), for achievements */
  counts: Record<string, number>;
  history: RoundResult[];
  pickaxe: string;
  helmet: string;
  outfit: string;
  pet: string | null;
  practiceSol: number;
  practiceSkr: number; // SKR "mined" in practice mode (not real)
  /** on-chain rounds we deployed in and haven't settled yet; retried in the background */
  unsettled: number[];
  practiceUnclaimedSol: number;
  practiceUnclaimedSkr: number; // unrefined
  practiceRefinedSkr: number;
  presets: Preset[];
  preset: number;
  muted: boolean;
  /** music off, sound effects still on */
  musicOff?: boolean;
  /** the player turned off the "hold your unrefined ORE" reminder */
  holdTipOff?: boolean;
  /** show the big result pop-up for every autopilot round too (default: a short note, big only for a motherlode or a solo win) */
  autoPopBig?: boolean;
  /** the last season whose welcome this device has seen */
  seasonSeen?: string;
  onboarded: boolean;
  /** Accepted the real-money notice for live ORE rounds. */
  liveAccepted: boolean;
}

const SAVE_KEY = 'gali-save-v2';
const freshSave = (): Save => ({
  xp: 0,
  bonusXp: 0,
  points: 0,
  wins: 0,
  digs: 0,
  dayStreak: 0,
  lastDigDay: '',
  winStreak: 0,
  bestStreak: 0,
  moles: 0,
  achievements: [],
  questDay: galiDay(),
  questProgress: {},
  questClaimed: [],
  counts: {},
  history: [],
  pickaxe: 'pick-wood',
  helmet: 'hat-yellow',
  outfit: 'fit-blue',
  pet: null,
  practiceSol: PRACTICE_SOL,
  practiceSkr: 0,
  unsettled: [],
  practiceUnclaimedSol: 0,
  practiceUnclaimedSkr: 0,
  practiceRefinedSkr: 0,
  presets: defaultPresets(),
  preset: 0,
  muted: false,
  onboarded: false,
  liveAccepted: false,
});

interface Wallet {
  owner: string | null;
  player: ChainPlayer | null;
  skr: number;
  sol: number;
  sessionSol: number;
  pool: number; // SKR in Gali's Motherlode Pool
  orePool: number; // ORE in ORE's own motherlode
  ore: number; // ORE in the wallet
  shop: ShopConfig | null; // gear prices and token rates from the config
  unclaimed: Claimable;
  busy: string | null;
  /** Present while balances/rewards are unavailable or last-known, never verified zero. */
  readError?: string;
}

/** ORE's board clock, in live mode. `endsAt` is chain-time ms, 0 while the round waits for its first deploy. */
export interface LiveClock {
  roundId: number;
  phase: 'waiting' | 'mining' | 'intermission';
  endsAt: number;
  spanMs: number;
  /** ORE's solo squares for this round, as a bitmask. */
  solo: number;
}

interface GameState {
  loaded: boolean;
  liveClock: LiveClock | null;
  /** Last ORE board-clock read failure. Never substitute the local practice round in live UI. */
  liveClockError: string | null;
  /** The real-money notice is up. A string is the web wallet to connect once accepted. */
  liveNotice: boolean | string;
  /** The app came back to the foreground: read the live board and wallet again at once. */
  resumeLive: () => void;
  save: Save;
  wallet: Wallet;
  offsetMs: number;
  now: number;
  roundId: number;
  phase: Phase;
  settleStartAt: number;
  revealStartAt: number;
  /** the round being revealed hit ORE's motherlode */
  revealMotherlode: boolean;
  winning: number | null;
  pending: Pending | null;
  pot: PotView;
  potAt: number;
  run: Run | null;
  /** live: the player's ORE automation (autopilot), when one exists */
  autopilot: { balance: number; perSpot: number; runnable: boolean; ai?: boolean } | null;
  dockTab: DockTab;
  /** LITE's spot choice: all 25, Smart (random liteSmart spots) or the spots picked by hand. */
  liteMode: LiteMode;
  liteSmart: number;
  /** The LITE / PRO panel. Closed by default; the MINE button opens it. */
  dockOpen: boolean;
  selected: number[];
  lastResult: RoundResult | null;
  resultAt: number;
  toasts: Toast[];
  /** ms timestamp of the last CONFIRMED claim; read only by the island for a cosmetic coin spray. */
  claimedAt: number;
  levelUp: number | null;
  emote: number;
  gearReveal: string | null;
  /** web only: wallets to choose from when several are installed */
  walletPicker: WebWalletInfo[] | null;

  boot: () => Promise<void>;
  tick: () => void;
  toggleBlock: (i: number) => void;
  selectRandom: (n: number) => void;
  selectAll: () => void;
  clearSelection: () => void;
  shakePick: () => void;
  bonkMole: () => void;
  /** Count something done around Gali: moves its daily quest and lifetime achievements along. */
  track: (k: TrackKind, n?: number) => void;
  /** Take this wallet's XP and points from another device when they are higher than this one's. */
  mergeProgress: (p: { xp: number; points: number }) => void;
  /** XP from Cave Run. Local game XP only: it feeds the miner level and nothing else. */
  /** `cave`: Cave Run XP, which the server counts in its own daily pool */
  gainXp: (n: number, from?: 'cave') => void;
  doEmote: () => void;
  claimQuest: (id: string) => void;
  equip: (key: string) => void;
  buyGear: (key: string, pay?: 'skr' | 'ore') => Promise<void>;
  stake: (amount: number) => Promise<void>;
  unstake: (amount: number) => Promise<void>;
  claimRewards: (what: 'sol' | 'skr') => Promise<void>;
  sweepSession: () => Promise<void>;
  connect: (webWallet?: string) => Promise<void>;
  acceptLive: () => void;
  /** the phone app's one start card: it says this is real SOL, so one tap accepts that and signs in (`how`: "Email" or "Wallet app") */
  startWith: (how: string) => void;
  declineLive: () => void;
  closeWalletPicker: () => void;
  disconnect: () => Promise<void>;
  refreshWallet: () => Promise<void>;
  /** live: close the autopilot and take its balance back (one wallet approval) */
  stopAutopilot: () => Promise<void>;
  /** Add SOL to the running autopilot or bot without stopping it. */
  topUpAutopilot: (sol: number) => Promise<boolean>;
  /** Gali AI: fund an ORE automation the AI plays. True when it went through. */
  startAiMining: (depositSol: number, maxPerSpotSol: number) => Promise<boolean>;
  /** Gali AI: pay 0.1 SOL for a week. The signature, or null when it did not go through. */
  payAiPass: () => Promise<string | null>;
  /** TV pairing: fund an all-spots autopilot for a TV and top up the TV's fee key, in one approval. Resolves to the owner, or null. */
  startTvAutopilot: (perSpot: number, rounds: number, tv: PublicKey) => Promise<PublicKey | null>;
  airdrop: () => Promise<void>;
  setMute: (m: boolean) => void;
  setMusicOff: (off: boolean) => void;
  setAutoPopBig: (on: boolean) => void;
  setHoldTipOff: (off: boolean) => void;
  markSeason: (id: string) => void;
  finishOnboarding: () => void;
  toast: (text: string, tone?: Toast['tone']) => void;
  setDockTab: (t: DockTab) => void;
  setLiteSmart: (n: number) => void;
  setLiteMode: (m: LiteMode) => void;
  setDockOpen: (open: boolean) => void;
  startRun: (r: Omit<Run, 'left' | 'lastRound'>) => Promise<void>;
  stopRun: () => void;
  /** a deploy is about to be pressed: read ahead so the wallet opens sooner (live only, at most every 10 s) */
  prewarmDeploy: () => void;
  refreshPot: () => Promise<void>;
  choosePreset: (i: number) => void;
  editPreset: (p: Partial<Preset>) => void;
  refillPractice: () => void;
  session: () => Keypair | null;
  dismissLevel: () => void;
  dismissGear: () => void;
}

let toastId = 1;
const NO_UNCLAIMED: Claimable = NOTHING_CLAIMABLE;
/** Practice mode: other (simulated) miners' refining fees add this share of your unrefined SKR each round. */
const PRACTICE_REFINE_RATE = 0.003;
let lastClockSync = Date.now();
let session: Keypair | null = null;
const chainNow = (offset: number) => Date.now() + offset;
const roundOf = (t: number) => Math.floor(t / 1000 / ROUND_SECS);
export const roundEnd = (rid: number) => (rid + 1) * ROUND_SECS * 1000;

/** Fallback only until ORE's actual start/end slots are available. */
export const LIVE_SPAN_MS = 96_000;
/** Live deploys stop this long before ORE closes the round: a wallet approval takes a few seconds. */
export const LIVE_LOCK_MS = 10_000;
/** SOL kept back for fees and, on a first deploy, the rent of ORE's miner account (about 0.0061 SOL). */
const LIVE_FEE_SOL = 0.008;

type Clocked = Pick<GameState, 'wallet' | 'roundId' | 'liveClock'>;
/** Live mode: a mainnet build with a wallet connected plays ORE's real board. */
export const isLive = (s: Pick<GameState, 'wallet'>) => Boolean(oreLive && s.wallet.owner);
/** Any on-chain play: Gali's program, or ORE's board in live mode. */
export const isOnChain = (s: Pick<GameState, 'wallet'>) => Boolean(s.wallet.owner && onChainMode);
/** When the current round's mining closes, in chain-time ms. 0 while a live round waits for its first deploy. */
export const roundEndsAt = (s: Clocked) => (isLive(s) ? (s.liveClock?.roundId === s.roundId ? s.liveClock.endsAt : 0) : roundEnd(s.roundId));
/** How long a round's mining window is, for the timer bar. */
export const roundSpanMs = (s: Pick<GameState, 'wallet' | 'liveClock'>) => (isLive(s) ? (s.liveClock?.spanMs || LIVE_SPAN_MS) : ROUND_SECS * 1000);
/** The round's solo squares: ORE's real ones in live mode, the practice board's otherwise. */
export const soloOf = (s: Pick<GameState, 'wallet' | 'liveClock'>, rid: number) =>
  isLive(s) ? (s.liveClock?.roundId === rid ? s.liveClock.solo : 0) : soloMask(rid);
/** The round a deploy would go into right now. */
const curRound = (s: Clocked & Pick<GameState, 'offsetMs'>) => (isLive(s) ? (s.liveClock?.roundId ?? s.roundId) : roundOf(chainNow(s.offsetMs)));
/** Whether a deploy can still make the current round, leaving `marginMs` spare. */
const deployOpen = (s: Clocked & Pick<GameState, 'offsetMs'>, marginMs: number) => {
  const now = chainNow(s.offsetMs);
  if (!isLive(s)) return roundEnd(roundOf(now)) - now > LOCK_MS + marginMs;
  const c = s.liveClock;
  return Boolean(c && (c.phase === 'waiting' || (c.phase === 'mining' && c.endsAt - now > LIVE_LOCK_MS)));
};
const errMsg = (e: unknown) => {
  const m = String((e as Error)?.message ?? e);
  if (/RoundLocked/.test(m)) return 'Round is locking. Try next round';
  if (/AutopilotOn/.test(m)) return 'Autopilot is running. Stop it first to pick by hand';
  if (/Paused/.test(m)) return 'Gali is paused for maintenance. Try again soon';
  if (/insufficient|0x1\b/i.test(m)) return 'Not enough balance';
  if (/declined|cancel|rejected/i.test(m) && !/Rejected before sending/.test(m)) return 'Cancelled in wallet';
  if (/found no installed|wallet/i.test(m) && /not found|no.*wallet/i.test(m)) return 'No Solana wallet app found';
  // a failed simulation: keep the part that says which instruction failed and why
  const ix = m.match(/Error processing Instruction (\d+): ([^\n]+?)(?:\.\s|\n|$)/);
  if (ix) {
    const logs = (e as { logs?: string[] })?.logs ?? [];
    console.warn('[gali] transaction failed', m, logs);
    return `Transaction failed at step ${Number(ix[1]) + 1}: ${ix[2].slice(0, 70)}`;
  }
  return m.length > 90 ? `${m.slice(0, 90)}…` : m;
};

function rollDay(s: Save): Save {
  const today = galiDay();
  let out = s;
  if (s.questDay !== today) out = { ...out, questDay: today, questProgress: {}, questClaimed: [] };
  return out;
}

export type TrackKind = 'cave' | 'arena' | 'ko' | 'win' | 'smash' | 'arcade' | 'chat' | 'sticker' | 'tip' | 'autopilot' | 'visit-island' | 'visit-cave' | 'visit-arena' | 'visit-games' | 'visit-market';
/** which daily quest each tracked thing moves */
const TRACK_QUEST: Partial<Record<TrackKind, string>> = { cave: 'cave1', arena: 'arena1', ko: 'ko1', smash: 'smash5', arcade: 'arcade1', sticker: 'chat1' };

function checkAchievements(s: Save, extra: { staked: number; wins: number; xp: number }, push: (t: string) => void): Save {
  const has = new Set(s.achievements);
  const last = s.history[0];
  const checks: Record<string, boolean> = {
    'first-dig': s.digs > 0,
    'first-win': extra.wins > 0,
    'wins-10': extra.wins >= 10,
    sniper: Boolean(last?.won && last.covered === 1),
    motherlode: s.history.some((h) => h.motherlode && h.won),
    'lvl-5': levelFromXp(extra.xp) >= 5,
    'hot-3': s.bestStreak >= 3,
    'moles-10': s.moles >= 10,
    staker: extra.staked > 0,
    'streak-3': s.dayStreak >= 3,
    brawler: (s.counts?.ko ?? 0) >= 1,
    champion: (s.counts?.win ?? 0) >= 1,
    spelunker: (s.counts?.cave ?? 0) >= 10,
    'high-roller': (s.counts?.arcade ?? 0) >= 10,
    smasher: (s.counts?.smash ?? 0) >= 50,
    autopilot: (s.counts?.autopilot ?? 0) >= 1,
    generous: (s.counts?.tip ?? 0) >= 1,
    chatty: (s.counts?.sticker ?? 0) >= 10,
    explorer: ['island', 'cave', 'arena', 'games'].every((k) => (s.counts?.[`visit-${k}`] ?? 0) > 0),
  };
  const add = ACHIEVEMENTS.filter((a) => checks[a.id] && !has.has(a.id));
  if (!add.length) return s;
  add.forEach((a) => push(`Achievement: ${a.label}`));
  return { ...s, achievements: [...s.achievements, ...add.map((a) => a.id)] };
}

export const useGame = create<GameState>((set, get) => {
  const persist = (save: Save) => saveJson(SAVE_KEY, { ...save, history: save.history.slice(0, 30) });
  const totalXp = () => {
    const { save, wallet } = get();
    return wallet.player ? wallet.player.xp + save.bonusXp : save.xp;
  };
  const totalWins = () => get().wallet.player?.wins ?? get().save.wins;
  const staked = () => get().wallet.player?.stakedSkr ?? 0;
  /** The connected wallet as a PublicKey. Loads the chain code, so only on-chain paths call it. */
  let lastPrewarm = 0;
  const ownerKey = async (): Promise<PublicKey | null> => {
    const o = get().wallet.owner;
    if (!o) return null;
    const chain = await loadChain();
    return new chain.PublicKey(o);
  };
  const setWallet = (w: Partial<Wallet>) => set((st) => ({ wallet: { ...st.wallet, ...w } }));
  const updateSave = (fn: (s: Save) => Save) => {
    const before = levelFromXp(totalXp());
    let s = fn(rollDay(get().save));
    s = checkAchievements(s, { staked: staked(), wins: totalWins(), xp: totalXp() }, (t) => get().toast(t, 'gold'));
    set({ save: s });
    persist(s);
    const after = levelFromXp(totalXp());
    if (after > before) set({ levelUp: after });
  };

  async function ensureSession(owner: PublicKey, needSol: number) {
    const chain = await loadChain();
    session = session ?? (await chain.loadSession(owner));
    const p = get().wallet.player;
    const valid = p && p.session === session.publicKey.toBase58() && p.sessionExpires * 1000 > chainNow(get().offsetMs) + 120_000;
    const sessionSol = await chain.fetchSolBalance(session.publicKey);
    if (valid && sessionSol > Math.max(0.005, needSol + 0.004)) return session;
    setWallet({
      busy: `Approve: fund your 24h miner session with ${Math.min(MAX_SESSION_FUND_SOL, needSol + 0.01).toFixed(3)} SOL`,
    });
    await chain.startSession(owner, session, Boolean(p), needSol);
    await get().refreshWallet();
    get().toast('Session started. Rounds now run without pop-ups', 'good');
    return session;
  }

  async function settle(roundId: number) {
    const { pending, offsetMs } = get();
    if (!pending) return;
    if (pending.onChain) updateSave((sv) => ({ ...sv, unsettled: [...new Set([...(sv.unsettled ?? []), roundId])] }));
    let winning: number;
    let motherlode = false;
    let solOut = 0;
    let oreMined = 0;
    let skr = 0; // share of Gali's SKR Motherlode Pool
    let oreMotherlode = 0; // share of ORE's motherlode
    let split = true;
    let lucky = false;
    if (pending.onChain) {
      try {
        const owner = await ownerKey();
        if (!owner) throw new Error('wallet disconnected');
        const board = await loadBoard();
        let r: Awaited<ReturnType<typeof board.readOutcome>>;
        if (isLive(get())) {
          // ORE draws the round a few seconds after mining closes; wait for it
          for (let i = 0; ; i++) {
            if (await board.isRoundDrawn(roundId).catch(() => false)) break;
            if (i >= 75) throw new Error('SlowDraw');
            await new Promise((res) => setTimeout(res, 2000));
          }
          // the game knows what it deployed, so the result still reads after autopilot's next deploy
          r = await board.readOutcome(owner, roundId, pending.exact ? { mask: pending.mask, lamportsPerSquare: BigInt(Math.floor(pending.perBlock * 1e9)) } : undefined);
        } else {
          if (!session) throw new Error('wallet disconnected');
          r = await board.settleAndRead(owner, session, roundId);
        }
        winning = r.winning;
        motherlode = r.motherlode;
        solOut = r.payout;
        oreMined = r.oreMined;
        oreMotherlode = r.oreMotherlode;
        // Gali's SKR jackpot splits by the same share; the player claims it with claim_jackpot
        skr = r.motherlode ? r.share * get().wallet.pool : 0;
        split = r.split;
        lucky = r.lucky;
      } catch (e) {
        const busy = isRateLimited(e) || /SlowDraw|timed? ?out|fetch|network|503|502|429/i.test(String((e as Error)?.message ?? e));
        // the round is safe on chain either way and is retried in the background; only say so once in a while
        if (!busy) get().toast(`Couldn't read the round result: ${errMsg(e)}. It will show in Rounds`, 'info');
        else if (!get().run?.automated) get().toast('The result is slow to arrive. It will show in Rounds', 'info');
        set({ phase: 'mining', pending: null, roundId: isLive(get()) ? curRound(get()) : roundOf(chainNow(offsetMs)) });
        return; // the round stays in save.unsettled and is retried in the background
      }
      updateSave((sv) => ({ ...sv, unsettled: (sv.unsettled ?? []).filter((r) => r !== roundId) }));
    } else {
      await new Promise((r) => setTimeout(r, 900));
      winning = Math.floor(Math.random() * BLOCKS);
      motherlode = Math.random() < 1 / MOTHERLODE_ODDS;
      split = (soloMask(roundId) & (1 << winning)) === 0;
      const final = addToPot(simPot(roundId, 1), pending.mask, pending.perBlock);
      const pay = payoutFor(
        final,
        winning,
        pending.perBlock,
        pending.mask,
        motherlode ? practiceMotherlode(roundId) : 0,
        motherlode ? practiceOreMotherlode(roundId) : 0,
        split,
        Math.random(),
      );
      solOut = pay.sol;
      oreMined = pay.ore;
      skr = pay.skrMotherlode;
      oreMotherlode = pay.oreMotherlode;
      lucky = pay.lucky;
    }
    play('rumble');
    set({ phase: 'reveal', winning, revealStartAt: Date.now(), revealMotherlode: motherlode });
    const covered = pending.mask.toString(2).split('1').length - 1;
    const won = (pending.mask & (1 << winning)) !== 0;
    const points = won ? pointsFor(covered, motherlode, pending.boostBps) : 0;
    const solIn = pending.total;
    setTimeout(async () => {
      if (pending.onChain) await get().refreshWallet();
      const result: RoundResult = { roundId, winning, covered, won, points, motherlode, onChain: pending.onChain, skr, oreMotherlode, solIn, solOut, oreMined, split, lucky, auto: pending.auto };
      // the boards only count what the server checks on chain itself
      if (pending.onChain && oreLive) reportRound(roundId);
      updateSave((s) => {
        const winStreak = won ? s.winStreak + 1 : 0;
        const qp = { ...s.questProgress };
        if (won) qp.win1 = (qp.win1 ?? 0) + 1;
        if (won && covered <= 5) qp.sharp = 1;
        const practiceWin = !pending.onChain && won;
        return {
          ...s,
          // Live (ORE) rounds score on this device: Gali has no program of its own to keep points in now.
          // XP is 10 + the spots you covered for playing, and 50 more for a win, the same as every round.
          xp: pending.onChain ? s.xp + 10 + covered + (won ? 50 : 0) : s.xp + (practiceWin ? 50 : 0),
          points: s.points + points,
          wins: s.wins + (won ? 1 : 0),
          practiceUnclaimedSol: pending.onChain ? s.practiceUnclaimedSol : (s.practiceUnclaimedSol ?? 0) + solOut,
          // ORE pays a motherlode share as unrefined ORE, the same as the round's mining reward
          practiceUnclaimedSkr: pending.onChain ? s.practiceUnclaimedSkr : (s.practiceUnclaimedSkr ?? 0) + oreMined + oreMotherlode,
          practiceRefinedSkr: pending.onChain
            ? s.practiceRefinedSkr
            : (s.practiceRefinedSkr ?? 0) + ((s.practiceUnclaimedSkr ?? 0) + oreMined + oreMotherlode) * PRACTICE_REFINE_RATE,
          winStreak,
          bestStreak: Math.max(s.bestStreak, winStreak),
          questProgress: qp,
          history: [result, ...s.history].slice(0, 30),
        };
      });
      if (won && quietPop(result, get().save)) {
        // an autopilot round on the gold spot (Lite covers all 25, so most are): a soft coin sound, no fanfare
        play('mint');
      } else if (won) {
        announce({ k: 'win', sol: Math.round(solOut * 10000) / 10000, pts: points });
        play(motherlode ? 'motherlode' : 'win');
        setTimeout(() => say(motherlode ? 'motherlode' : 'gold-strike'), motherlode ? 500 : 250);
        haptic.win();
        if (FEATURE_GALI_PROGRAM && get().save.winStreak >= 2) get().toast(`Hot streak x${get().save.winStreak}`, 'gold');
      } else {
        play('lose');
        haptic.lose();
      }
      const run = get().run;
      set({
        phase: 'mining',
        pending: null,
        winning: null,
        lastResult: result,
        resultAt: Date.now(),
        roundId: curRound(get()),
        run: run && run.left <= 0 ? null : run,
      });
      // autopilot: a short note per round instead of the big pop-up (unless the player asked for big ones)
      if (result.auto && !quietPop(result, get().save)) {
        /* the big pop-up shows */
      } else if (result.auto) {
        const ore = result.oreMined + (result.oreMotherlode ?? 0);
        get().toast(`Round #${roundId % 100000}: ${ore > 0 ? `+${fmtOreAmt(ore)} ORE · ` : ''}${result.solOut.toFixed(4)} SOL back`, ore > 0 ? 'good' : 'info');
      }
      if (run && run.left <= 0 && run.total > 1) get().toast(`Autopilot finished ${run.total} rounds`, 'info');
    }, REVEAL_MIN_MS - 1400);
  }

  let retryAt = 0;
  /** Settles rounds a failed attempt left behind, and takes the SOL back from rounds nobody revealed. */
  async function retryUnsettled() {
    const st = get();
    const list = st.save.unsettled ?? [];
    const live = isLive(st);
    if (!isOnChain(st) || (!live && !session) || !list.length || st.phase !== 'mining' || st.pending || st.wallet.busy) return;
    if (Date.now() < retryAt) return;
    retryAt = Date.now() + 30_000;
    const roundId = list[0];
    const done = () => updateSave((sv) => ({ ...sv, unsettled: (sv.unsettled ?? []).filter((r) => r !== roundId) }));
    const loaded = await Promise.all([ownerKey(), loadBoard()]).catch(() => null); // null: chain code didn't load (offline); try later
    if (!loaded || !loaded[0] || (!live && !session)) return;
    const [owner, board] = loaded;
    if (live) {
      // nothing to sign: read the result. ORE settles it on the next deploy or claim.
      try {
        const r = await board.readOutcome(owner, roundId);
        done();
        await get().refreshWallet();
        if (r.payout > 0 || r.oreMined > 0) get().toast(`Round #${roundId} paid ${r.payout.toFixed(4)} SOL. Claim it any time`, 'good');
      } catch (e) {
        if (/gone|replaced/.test(String((e as Error)?.message ?? e))) done();
      }
      return;
    }
    if (!session) return;
    try {
      const r = await board.settleAndRead(owner, session, roundId);
      done();
      await get().refreshWallet();
      if (r.payout > 0 || r.oreMined > 0) get().toast(`Round #${roundId % 100000} settled: +${r.payout.toFixed(4)} SOL`, 'good');
      return;
    } catch (e) {
      if (isRateLimited(e)) return; // try again later
      const ageSecs = chainNow(get().offsetMs) / 1000 - (roundId + 1) * ROUND_SECS;
      if (ageSecs < 3_600) return;
      // A round that never drew refunds through ORE's own checkpoint, so there is
      // nothing separate to call: settling it again is the refund.
      try {
        await board.settleBoardRound(owner, session);
        done();
        await get().refreshWallet();
      } catch {
        if (ageSecs > 86_400) done(); // ORE expired the round; the position is gone
      }
    }
  }

  function recordRound(blocks: number, onChain: boolean) {
    updateSave((s) => {
      const today = galiDay();
      const yesterday = galiDay(Date.now() - 86_400_000);
      const dayStreak = s.lastDigDay === today ? s.dayStreak : s.lastDigDay === yesterday ? s.dayStreak + 1 : 1;
      const qp: Record<string, number> = { ...s.questProgress, dig5: (s.questProgress.dig5 ?? 0) + 1 };
      return { ...s, digs: s.digs + 1, dayStreak, lastDigDay: today, xp: onChain ? s.xp : s.xp + 10 + blocks, questProgress: qp };
    });
  }

  /** One round of a run: deploy SOL on the current round. */
  const ROUND_RENT_SOL = 0.01;
  let lastMissToast = 0;
  async function runRound() {
    const st = get();
    const run = st.run;
    if (!run) return;
    const live = isLive(st);
    let roundId = curRound(st);
    const first = run.lastRound < 0;
    set({ run: { ...run, lastRound: roundId } });
    let idx: number[];
    if (run.blocks === 'all') idx = [...Array(BLOCKS).keys()];
    // Smart is random: the first round plays the spots on screen, autopilot rolls new ones each round
    else if (run.blocks === 'smart') idx = first && st.selected.length === run.smartN ? [...st.selected] : randomPick(run.smartN);
    else idx = idxOf(run.manualMask);
    const stop = (msg: string, err?: unknown) => {
      set({ run: null });
      setWallet({ busy: null });
      if (err !== undefined && !run.automated && txCard('Deploy', err)) return;
      get().toast(run.automated ? `${msg}. Autopilot funds are still in ORE: stop autopilot in the wallet panel to take them back` : msg, 'bad');
      if (run.automated) void get().refreshWallet();
    };
    if (!idx.length) return stop('Pick spots on the map first');
    const perBlock = run.perSpot ?? Math.floor((run.perRound / idx.length) * 1e9) / 1e9;
    if (perBlock < MIN_SOL_PER_BLOCK) return stop(`Minimum is ${MIN_SOL_PER_BLOCK} SOL per spot`);
    const mask = maskOf(idx);
    const total = perBlock * idx.length;
    const onChain = isOnChain(st);
    set({ selected: idx });
    try {
      if (live) {
        if (!run.automated && st.wallet.sol < total + LIVE_FEE_SOL) throw new Error('insufficient SOL');
        const [board, { maskToSquares }] = await Promise.all([loadBoard(), loadOreTx()]);
        const displayed = await ownerKey();
        if (!displayed) throw new Error('wallet disconnected');
        if (run.automated) {
          // autopilot: the device key deploys from the player's ORE automation, no pop-up
          setWallet({ busy: `Autopilot: ${total.toFixed(4)} SOL on ORE's board` });
          roundId = await board.deployAutopilot(displayed, maskToSquares(mask), perBlock);
        } else {
          if (get().autopilot) throw new Error('AutopilotOn');
          setWallet({ busy: `Approve in your wallet: ${total.toFixed(4)} SOL on ORE's board` });
          roundId = await board.deployLive(maskToSquares(mask), perBlock, displayed);
        }
        const cur = get().run;
        if (cur) set({ run: { ...cur, lastRound: roundId } });
      } else if (onChain) {
        if (st.wallet.sol + st.wallet.sessionSol < total + ROUND_RENT_SOL) throw new Error('insufficient SOL');
        const [owner, board, { maskToSquares }] = await Promise.all([ownerKey(), loadBoard(), loadOreTx()]);
        if (!owner) throw new Error('wallet disconnected');
        // the session key also pays account rent (round pot, reveal, stake) and fees, ~0.01 SOL a round
        const s = await ensureSession(owner, Math.min(MAX_SESSION_FUND_SOL - 0.01, (total + ROUND_RENT_SOL) * run.left));
        setWallet({ busy: `Deploying ${total.toFixed(4)} SOL…` });
        const nowMs = chainNow(get().offsetMs);
        if (roundOf(nowMs) !== roundId || roundEnd(roundId) - nowMs <= LOCK_MS) throw new Error('RoundLocked');
        await board.deployToBoard(owner, s, maskToSquares(mask), perBlock);
      } else {
        if (get().save.practiceSol < total) throw new Error('insufficient practice SOL. Refill it in the panel');
        updateSave((sv) => ({ ...sv, practiceSol: sv.practiceSol - total }));
      }
    } catch (e) {
      console.warn('[gali] deploy failed', e);
      const msg = String((e as Error)?.message ?? e);
      const transient = /RoundLocked|WrongRound|timed? ?out|fetch|network|blockhash|block height|503|502|429/i.test(msg) || isRateLimited(e);
      if (transient && live && run.automated) {
        // autopilot: one round got away (it closed first, or the network hiccuped). The SOL stays in
        // ORE's automation, so skip it quietly and play the next round.
        setWallet({ busy: null });
        if (Date.now() - lastMissToast > 60_000) {
          lastMissToast = Date.now();
          get().toast('Autopilot missed a round. It plays the next one', 'info');
        }
        return;
      }
      if (/RoundLocked|WrongRound/.test(msg) || isRateLimited(e)) {
        if (live) return stop('That round closed before it landed. Tap MINE to try the next one', e);
        // this round got away: keep the run and try the next one
        setWallet({ busy: null });
        get().toast('Missed that round. Trying the next one', 'info');
        return;
      }
      return stop(errMsg(e), e);
    }
    setWallet({ busy: null });
    play('dig');
    haptic.thud();
    const cur = get().run;
    set({
      pending: { roundId, mask, boostBps: boostFor(staked()), onChain, perBlock, total, exact: !(run.automated && run.blocks === 'smart'), auto: run.total > 1 || run.automated },
      roundId,
      run: cur ? { ...cur, left: cur.left - 1 } : null,
      pot: addToPot(get().pot.roundId === roundId ? get().pot : emptyPot(roundId), mask, perBlock),
    });
    recordRound(idx.length, onChain);
    if (onChain) void get().refreshWallet();
  }

  /** Live mode: read ORE's board clock every couple of seconds. */
  const LIVE_CLOCK_POLL_MS = 4_000;
  const LIVE_CLOCK_RETRY_MS = 3_000;
  const LIVE_CLOCK_STUCK_MS = 20_000;
  const LIVE_POT_POLL_MS = 3_000;
  let clockAt = 0;
  let clockBusy = false;
  let livePotBusy = false;
  // A hidden browser tab with no autopilot running polls the chain 3x less often (saves RPC credits).
  function idleFactor() {
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    return hidden && !get().run ? 3 : 1;
  }
  /** Commit ORE's clock (read by us or pushed by the relay's board feed). */
  function applyClock(b: BoardMod, c: OreClock) {
    if (!isLive(get())) return;
    const roundId = Number(c.roundId);
    const prev = get().liveClock;
    // Commit the authoritative clock immediately. The display-only ★ mask is
    // patched in asynchronously, so its crypto chunk can never discard the board.
    const solo = prev?.roundId === roundId ? prev.solo : 0;
    let endsAt = c.phase === 'mining' ? chainNow(get().offsetMs) + c.msLeft : 0;
    // slots are 400 ms and reads arrive a little late: don't make the countdown twitch for that
    if (prev && prev.roundId === roundId && prev.phase === c.phase && endsAt && Math.abs(prev.endsAt - endsAt) < 1200) endsAt = prev.endsAt;
    const spanMs = c.phase === 'waiting' ? (prev?.spanMs ?? LIVE_SPAN_MS) : Math.max(1, Number(c.endSlot - c.startSlot)) * 400;
    set({ liveClock: { roundId, phase: c.phase, endsAt, solo, spanMs }, liveClockError: null });
    void loadChain().then((ch) => ch.warmBlockhash()).catch(() => {});
    if (prev?.roundId !== roundId) void b.oreSoloMask(roundId).then((mask) => {
      const live = get().liveClock;
      if (live?.roundId === roundId) set({ liveClock: { ...live, solo: mask } });
    }).catch(() => undefined);
  }

  /** A frame from the relay's board feed: the clock, the pot, and now and then the chain's wall clock. */
  let feedBtAt = 0;
  function onOreFeed(f: OreFeedFrame) {
    if (!isLive(get())) return;
    const got = Date.now();
    void loadBoard()
      .then((b) => {
        if (typeof f.bt === 'number') {
          feedBtAt = got;
          lastClockSync = got;
          set({ offsetMs: f.bt - got });
        }
        const c = b.clockFromFeed(f.b, f.s);
        applyClock(b, c);
        const rid = Number(c.roundId);
        const st = get();
        if (!f.r || st.phase !== 'mining' || st.roundId !== rid) return;
        const p = b.boardRoundFromFeed(f.r);
        if (p && p.roundId === rid) set({ pot: { roundId: rid, perBlock: p.perSquare, total: p.total, miners: p.miners }, potAt: Date.now() });
      })
      .catch(() => undefined);
  }

  function pollLiveClock() {
    // With the relay up, the board arrives on its own every few seconds; read the chain only without it.
    followOreFeed(onOreFeed);
    if (freshOre()) return;
    // Countdown advances locally from `endsAt`; chain reads only correct drift / round rollover.
    // With no clock yet, or after a failed read, try again every 3 s instead of every 10.
    const have = get().liveClock && !get().liveClockError;
    const since = Date.now() - clockAt;
    // A read that has not answered in 20 s is abandoned, so one stuck request can never freeze the board.
    if (clockBusy && since < LIVE_CLOCK_STUCK_MS) return;
    if (since < (have ? LIVE_CLOCK_POLL_MS * idleFactor() : LIVE_CLOCK_RETRY_MS)) return;
    clockBusy = true;
    clockAt = Date.now();
    const started = clockAt;
    loadBoard()
      .then(async (b) => {
        const c = await b.fetchOreClock();
        if (started !== clockAt) return; // an abandoned read that answered late
        applyClock(b, c);
      })
      .catch((e) => {
        if (started === clockAt && isLive(get())) set({ liveClockError: errMsg(e) });
      })
      .finally(() => {
        if (started === clockAt) clockBusy = false;
      });
  }

  /**
   * Back from the background (a wallet approval, the home screen): read the board
   * and the wallet again at once. Timers were paused and any read in flight is stale.
   */
  /**
   * The app was closed or reloaded while ORE still held autopilot funds: the run lived only in memory,
   * so pick it up again with the same spots and amount, for as many rounds as the balance still pays.
   */
  function resumeAutopilot(a: { balance: number; perSpot: number; runnable: boolean; mask: number; random: boolean; fee: number }) {
    const st = get();
    if (st.run || !a.runnable || !isLive(st) || a.perSpot < MIN_SOL_PER_BLOCK) return;
    const squares = idxOf(a.mask);
    const n = squares.length;
    if (!n) return;
    const perRound = a.perSpot * n + a.fee;
    const left = Math.floor(a.balance / perRound + 1e-9);
    if (left < 1) return;
    const blocks: Preset['blocks'] = n === BLOCKS ? 'all' : a.random ? 'smart' : 'manual';
    set({ run: { kind: 'pro', perRound: a.perSpot * n, perSpot: a.perSpot, blocks, smartN: n, manualMask: a.mask, total: left, automated: true, left, lastRound: -1 } });
    get().toast(`Autopilot resumed: ${left} round${left === 1 ? '' : 's'} left`, 'good');
  }

  function resumeLive() {
    if (!isLive(get())) return;
    clockBusy = false;
    livePotBusy = false;
    clockAt = 0;
    set({ potAt: 0 });
    void get().refreshWallet();
  }

  function liveTick() {
    const st = get();
    // the board feed carries the chain's clock every 30 s; read it ourselves only when that stops
    if (Date.now() - lastClockSync > 30_000 && Date.now() - feedBtAt > 120_000) {
      lastClockSync = Date.now();
      clockOffsetMs()
        .then((o) => set({ offsetMs: o }))
        .catch(() => undefined);
    }
    pollLiveClock();
    const now = chainNow(st.offsetMs);
    const c = st.liveClock;
    const p = st.pending;
    if (c && st.phase === 'mining') {
      // mining closed on the round we are in: show the dig while ORE draws it
      // (a practice round left over from before the wallet connected settles at once)
      if (p && p.roundId === st.roundId && (c.roundId > p.roundId || c.phase === 'intermission' || !p.onChain)) {
        set({ phase: 'settling', settleStartAt: Date.now(), now });
        play('rumble');
        haptic.heavy();
        void settle(p.roundId);
        return;
      }
      // a new round: picks stay, so a player can line up the next one during the break
      if (!p && c.roundId !== st.roundId) set({ roundId: c.roundId, pot: emptyPot(c.roundId) });
    }
    if (st.phase === 'mining' && !p) void retryUnsettled();
    if (!livePotBusy && Date.now() - st.potAt > LIVE_POT_POLL_MS * idleFactor()) {
      set({ potAt: Date.now() });
      livePotBusy = true;
      void get().refreshPot().finally(() => { livePotBusy = false; });
    }
    if (st.run && st.phase === 'mining' && !p && !st.wallet.busy && c && st.run.lastRound !== c.roundId && deployOpen(st, 0)) {
      void runRound();
    }
    if (st.phase === 'mining' && c?.phase === 'mining') {
      const left = c.endsAt - now;
      const prevLeft = c.endsAt - st.now;
      if (left < 5000 && left > 0 && Math.ceil(left / 1000) !== Math.ceil(prevLeft / 1000)) {
        play('tick');
        if (p) haptic.tap();
      }
    }
    set({ now });
  }

  return {
    loaded: false,
    liveClock: null,
    liveClockError: null,
    liveNotice: false,
    resumeLive,
    save: freshSave(),
    wallet: { owner: null, player: null, skr: 0, sol: 0, sessionSol: 0, pool: 0, orePool: 0, ore: 0, shop: null, unclaimed: NO_UNCLAIMED, busy: null },
    offsetMs: 0,
    now: Date.now(),
    roundId: roundOf(Date.now()),
    phase: 'mining',
    settleStartAt: 0,
    revealStartAt: 0,
    revealMotherlode: false,
    winning: null,
    pending: null,
    pot: emptyPot(roundOf(Date.now())),
    potAt: 0,
    run: null,
    autopilot: null,
    dockTab: 'lite',
    liteMode: 'all',
    liteSmart: DEFAULT_SMART,
    dockOpen: false,
    selected: [],
    lastResult: null,
    resultAt: 0,
    toasts: [],
    claimedAt: 0,
    levelUp: null,
    emote: 0,
    gearReveal: null,
    walletPicker: null,

    boot: async () => {
      const save = rollDay({ ...freshSave(), ...(await loadJson(SAVE_KEY, freshSave())) });
      setMuted(save.muted);
      const owner = await loadJson<{ owner: string | null }>('gali-owner', { owner: null });
      set({ save, loaded: true });
      // a bare JSON-RPC read (light.ts): practice mode never has to load the chain code
      clockOffsetMs()
        .then((o) => set({ offsetMs: o, roundId: roundOf(chainNow(o)) }))
        .catch(() => undefined);
      if (oreLive && !chainReady) {
        loadBoard()
          .then((board) => board.fetchOreMotherlode())
          .then((orePool) => setWallet({ orePool }))
          .catch(() => undefined);
      }
      if (chainReady) {
        Promise.all([loadChain(), loadBoard()])
          .then(([chain, board]) => Promise.all([chain.fetchMotherlodePool(), board.fetchOreMotherlode().catch(() => 0)]))
          .then(([pool, orePool]) => setWallet({ pool, orePool }))
          .catch(() => undefined);
      }
      if (owner.owner && onChainMode && (!oreLive || save.liveAccepted)) {
        setWallet({ owner: owner.owner });
        get().refreshWallet();
      }
    },

    toast: (text, tone = 'info') => {
      const id = toastId++;
      set((st) => ({ toasts: [...st.toasts.slice(-2), { id, text, tone }] }));
      setTimeout(() => set((st) => ({ toasts: st.toasts.filter((t) => t.id !== id) })), PHONE_APP && tone === 'bad' ? 7000 : 3200);
    },

    tick: () => {
      const st = get();
      if (oreLive && !st.wallet.owner) return;
      if (isLive(st)) return liveTick();
      // re-sync with the chain clock now and then (device clocks drift; so can the chain's)
      if (chainReady && Date.now() - lastClockSync > 30_000) {
        lastClockSync = Date.now();
        clockOffsetMs()
          .then((o) => set({ offsetMs: o }))
          .catch(() => undefined);
      }
      const now = chainNow(st.offsetMs);
      const rid = roundOf(now);
      if (st.phase === 'mining' && rid > st.roundId) {
        if (st.pending && st.pending.roundId === st.roundId) {
          set({ phase: 'settling', settleStartAt: Date.now(), selected: [], now });
          play('rumble');
          haptic.heavy();
          void settle(st.roundId);
          return;
        }
        set({ roundId: rid, selected: [], pending: null, now });
        return;
      }
      if (st.phase === 'mining' && !st.pending) void retryUnsettled();
      if (Date.now() - st.potAt > 3000) {
        set({ potAt: Date.now() });
        void get().refreshPot();
      }
      if (st.run && st.phase === 'mining' && !st.pending && !st.wallet.busy && st.run.lastRound !== rid && roundEnd(rid) - now > LOCK_MS + 8000) {
        void runRound();
      }
      if (st.phase === 'mining') {
        const left = roundEnd(st.roundId) - now;
        const prevLeft = roundEnd(st.roundId) - st.now;
        if (left < 5000 && left > 0 && Math.ceil(left / 1000) !== Math.ceil(prevLeft / 1000)) {
          play('tick');
          if (st.pending) haptic.tap();
        }
      }
      set({ now });
    },

    toggleBlock: (i) => {
      const st = get();
      if (st.phase !== 'mining' || st.pending || st.run || st.dockTab === 'ai') return;
      haptic.tap();
      // tapping a spot by hand means "I pick": LITE goes to Pick, the PRO preset to manual
      if (st.dockTab === 'lite') {
        if (st.liteMode !== 'pick') set({ liteMode: 'pick', selected: st.liteMode === 'smart' ? st.selected : [] });
      } else {
        const cur = st.save.presets[st.save.preset];
        if (cur && cur.blocks !== 'manual') get().editPreset({ blocks: 'manual' });
      }
      const sel = get().selected;
      if (sel.includes(i)) {
        play('deselect');
        set({ selected: sel.filter((x) => x !== i) });
      } else {
        play('select');
        set({ selected: [...sel, i] });
      }
    },
    selectRandom: (n) => {
      if (get().phase !== 'mining' || get().pending) return;
      const pool = [...Array(BLOCKS).keys()].sort(() => Math.random() - 0.5);
      play('select');
      haptic.tap();
      set({ selected: pool.slice(0, n) });
    },
    selectAll: () => {
      if (get().phase !== 'mining' || get().pending) return;
      play('select');
      set({ selected: [...Array(BLOCKS).keys()] });
    },
    clearSelection: () => set({ selected: [] }),

    shakePick: () => {
      const st = get();
      if (st.phase !== 'mining' || st.pending || st.run || st.wallet.busy || st.dockTab === 'ai') return;
      if (st.dockTab === 'lite') {
        // LITE stays LITE: shaking switches it to Smart and rolls new spots
        set({ liteMode: 'smart', selected: randomPick(st.liteSmart) });
      } else {
        const cur = st.save.presets[st.save.preset];
        const n = cur && (SMART_COUNTS as readonly number[]).includes(cur.smartN) ? cur.smartN : DEFAULT_SMART;
        set({ selected: randomPick(n) });
        if (cur) get().editPreset({ blocks: 'smart', smartN: n });
      }
      const n = get().selected.length;
      play('select');
      haptic.thud();
      updateSave((s) => ({ ...s, questProgress: { ...s.questProgress, shake: 1 } }));
      get().toast(`Shake! Smart picked ${n} spots`, 'good');
    },

    bonkMole: () => {
      play('bonk');
      haptic.thud();
      updateSave((s) => ({
        ...s,
        moles: s.moles + 1,
        xp: s.xp + 3,
        bonusXp: s.bonusXp + 3,
        questProgress: { ...s.questProgress, mole3: (s.questProgress.mole3 ?? 0) + 1 },
      }));
      addBonusXp(3);
      addPending(3);
      get().toast('Bonk! +3 XP', 'good');
    },

    mergeProgress: ({ xp, points }) => {
      const s = get().save;
      if (get().wallet.player || (xp <= s.xp && points <= s.points)) return;
      updateSave((sv) => ({ ...sv, xp: Math.max(sv.xp, xp), points: Math.max(sv.points, points) }));
    },

    track: (k, n = 1) => {
      const quest = TRACK_QUEST[k];
      const cur = get().save;
      const visit = k.startsWith('visit-');
      // a visit only matters once
      if (visit && (cur.counts?.[k] ?? 0) > 0) return;
      updateSave((s) => ({
        ...s,
        counts: { ...(s.counts ?? {}), [k]: (s.counts?.[k] ?? 0) + n },
        questProgress: quest ? { ...s.questProgress, [quest]: (s.questProgress[quest] ?? 0) + n } : s.questProgress,
      }));
      if (quest) {
        const q = QUESTS.find((x) => x.id === quest);
        const after = get().save.questProgress[quest] ?? 0;
        if (q && after >= q.target && after - n < q.target) get().toast(`Quest ready: ${q.label}. Claim it in QUEST`, 'gold');
      }
    },

    gainXp: (n, from) => {
      const add = Math.max(0, Math.min(100, Math.floor(n)));
      if (add) {
        updateSave((s) => ({ ...s, xp: s.xp + add, bonusXp: s.bonusXp + add }));
        announceXp(add);
        if (from === 'cave') addCaveXp(add);
        else addBonusXp(add);
        addPending(add);
      }
    },

    doEmote: () => {
      play('claim');
      set({ emote: Date.now() });
    },

    claimQuest: (id) => {
      const q = QUESTS.find((x) => x.id === id);
      const s = rollDay(get().save);
      if (!q || s.questClaimed.includes(id) || (s.questProgress[id] ?? 0) < q.target) return;
      play('claim');
      haptic.win();
      updateSave((sv) => ({ ...sv, xp: sv.xp + q.rewardXp, bonusXp: sv.bonusXp + q.rewardXp, questClaimed: [...sv.questClaimed, id] }));
      // the server counts quest XP too (it used to stay on this device only)
      addBonusXp(q.rewardXp);
      addPending(q.rewardXp);
      get().toast(`Quest done: +${q.rewardXp} XP`, 'good');
    },

    equip: (key) => {
      const nft = NFT_GEAR.find((x) => x.key === key);
      const g = nft ?? GEAR.find((x) => x.key === key);
      if (!g) return;
      const mask = (get().wallet.player?.gearMask ?? 0) | FREE_GEAR_MASK;
      if (nft ? !holds(key, get().wallet.owner) : !(mask & (1 << g.id))) return;
      play('select');
      updateSave((s) => {
        if (g.kind === 'pickaxe') return { ...s, pickaxe: key };
        if (g.kind === 'helmet') return { ...s, helmet: key };
        if (g.kind === 'outfit') return { ...s, outfit: key };
        return { ...s, pet: s.pet === key ? null : key };
      });
    },

    buyGear: async (key, pay = 'skr') => {
      if (!FEATURE_GALI_PROGRAM) return; // the Gali program is off: never send its instructions
      const g = GEAR.find((x) => x.key === key);
      const st = get();
      if (!g) return;
      const unit = pay.toUpperCase();
      if (!st.wallet.owner) return st.toast(`Connect a wallet to buy gear with ${unit}`, 'bad');
      if (!st.wallet.player) return st.toast('Play one round first to create your miner', 'bad');
      const shop = st.wallet.shop;
      const price = pay === 'ore' ? orePrice(g, shop) : g.priceSkr;
      if (price === null) return st.toast('ORE prices are not set yet', 'bad');
      const balance = pay === 'ore' ? st.wallet.ore : st.wallet.skr;
      if (balance < price) return st.toast(`You need ${fmtToken(price)} ${unit}`, 'bad');
      try {
        setWallet({ busy: `Buying ${g.name} for ${fmtToken(price)} ${unit}…` });
        const chain = await loadChain();
        if (pay === 'ore' && shop) await chain.buyGearOre(g.id, shop.oreMint);
        else await chain.buyGear(g.id);
        await get().refreshWallet();
        play('mint');
        haptic.win();
        set({ gearReveal: key });
        get().equip(key);
      } catch (e) {
        if (!txCard('Buy', e)) get().toast(errMsg(e), 'bad');
      } finally {
        setWallet({ busy: null });
      }
    },

    stake: async (amount) => {
      if (!FEATURE_GALI_PROGRAM) return; // the Gali program is off: never send its instructions
      const st = get();
      if (!st.wallet.player) return st.toast('Play one round first to create your miner', 'bad');
      if (amount <= 0 || amount > st.wallet.skr) return st.toast('Not enough SKR', 'bad');
      try {
        setWallet({ busy: `Staking ${amount} SKR…` });
        await (await loadChain()).stakeSkr(amount);
        await get().refreshWallet();
        play('claim');
        haptic.win();
        get().toast(`Staked ${amount} SKR`, 'gold');
        updateSave((s) => s);
      } catch (e) {
        if (!txCard('Stake', e)) get().toast(errMsg(e), 'bad');
      } finally {
        setWallet({ busy: null });
      }
    },

    unstake: async (amount) => {
      if (!FEATURE_GALI_PROGRAM) return; // the Gali program is off: never send its instructions
      const st = get();
      if (amount <= 0 || amount > staked()) return st.toast('Nothing to unstake', 'bad');
      try {
        setWallet({ busy: `Unstaking ${amount} SKR…` });
        await (await loadChain()).unstakeSkr(amount);
        await get().refreshWallet();
        get().toast(`Unstaked ${amount} SKR`, 'good');
      } catch (e) {
        if (!txCard('Unstake', e)) get().toast(errMsg(e), 'bad');
      } finally {
        setWallet({ busy: null });
      }
    },

    connect: async (webWallet?: string) => {
      if (!onChainMode) return get().toast('Wallets are not available on this build', 'info');
      // real SOL on ORE's board: the player says yes to that once, before the wallet opens
      if (oreLive && !get().save.liveAccepted) return set({ liveNotice: typeof webWallet === 'string' ? webWallet : true, walletPicker: null });
      set({ walletPicker: null });
      try {
        setWallet({ busy: 'Connecting wallet…' });
        const chain = await loadChain();
        const owner = await chain.connectWallet(typeof webWallet === 'string' ? webWallet : undefined);
        saveJson('gali-owner', { owner: owner.toBase58() }, 0);
        if (chainReady) session = await chain.loadSession(owner);
        set({ liveClock: null, liveClockError: null });
        clockBusy = false;
        clockAt = 0; // read ORE's board at once, not on the next 10 s poll
        setWallet({ owner: owner.toBase58() });
        await get().refreshWallet();
        get().toast(`Connected ${short(owner.toBase58())}`, 'good');
      } catch (e) {
        if (isPickWalletError(e)) set({ walletPicker: e.wallets });
        else if (!txCard('Sign in', e, true)) get().toast(errMsg(e), 'bad');
      } finally {
        setWallet({ busy: null });
      }
    },

    sweepSession: async () => {
      const st = get();
      if (!st.wallet.owner || !session) return;
      const s = session;
      try {
        setWallet({ busy: 'Returning session SOL…' });
        const [chain, owner] = await Promise.all([loadChain(), ownerKey()]);
        if (!owner) return;
        const back = await chain.sweepSession(owner, s);
        await get().refreshWallet();
        st.toast(`${back.toFixed(4)} SOL back in your wallet`, 'good');
      } catch (e) {
        if (!txCard('Return SOL', e)) get().toast(errMsg(e), 'bad');
      } finally {
        setWallet({ busy: null });
      }
    },

    claimRewards: async (what) => {
      const st = get();
      if (oreLive && !st.wallet.owner) return st.toast('Connect a wallet for live rewards', 'info');
      const fmtSkr = (v: number) => Math.floor(v).toLocaleString();
      if (!isOnChain(st)) {
        const { practiceUnclaimedSol: sol = 0, practiceUnclaimedSkr: unrefined = 0, practiceRefinedSkr: refined = 0 } = st.save;
        if (what === 'sol') {
          if (sol <= 0) return st.toast('No SOL to claim yet', 'info');
          updateSave((s) => ({ ...s, practiceSol: s.practiceSol + sol, practiceUnclaimedSol: 0 }));
          play('win');
          return st.toast(`Claimed ${sol.toFixed(4)} SOL (practice)`, 'good');
        }
        if (unrefined + refined <= 0) return st.toast('No SKR to claim yet', 'info');
        const fee = unrefined * REFINING_FEE;
        updateSave((s) => ({ ...s, practiceSkr: s.practiceSkr + unrefined - fee + refined, practiceUnclaimedSkr: 0, practiceRefinedSkr: 0 }));
        play('win');
        return st.toast(`Claimed ${fmtSkr(unrefined - fee + refined)} SKR · ${fmtSkr(fee)} refining fee (practice)`, 'good');
      }
      const u = st.wallet.unclaimed;
      const unit = what === 'sol' ? 'SOL' : isLive(st) ? 'ORE' : 'SKR';
      if (what === 'sol' ? u.sol <= 0 : u.unrefined + u.refined <= 0) return st.toast(`No ${unit} to claim yet`, 'info');
      try {
        // only the wallet can move rewards out, so this one always asks for a signature
        setWallet({ busy: `Approve: claim your ${unit}` });
        const [board, displayed] = await Promise.all([loadBoard(), ownerKey()]);
        if (!displayed) throw new Error('wallet disconnected');
        await (what === 'sol' ? board.claimBoardSol(displayed) : board.claimBoardOre(displayed));
        // the claim is confirmed: free the button and zero what was claimed now, then re-read balances behind the scenes
        // (a slow balance read used to keep the button on "Approve" for a minute, so it looked stuck)
        const cu = get().wallet.unclaimed;
        setWallet({ busy: null, unclaimed: what === 'sol' ? { ...cu, sol: 0 } : { ...cu, unrefined: 0, refined: 0 } });
        play('win');
        haptic.win();
        set({ claimedAt: Date.now() });
        get().toast(`${unit} claim confirmed. See transaction for exact amount`, 'good');
        void get().refreshWallet();
      } catch (e) {
        if (!txCard(`Claim ${unit}`, e)) get().toast(`Claim failed: ${errMsg(e)}`, 'bad');
      } finally {
        setWallet({ busy: null });
      }
    },

    closeWalletPicker: () => set({ walletPicker: null }),

    acceptLive: () => {
      const w = get().liveNotice;
      updateSave((s) => ({ ...s, liveAccepted: true }));
      set({ liveNotice: false });
      void get().connect(typeof w === 'string' ? w : undefined);
    },
    declineLive: () => set({ liveNotice: false }),
    startWith: (how) => {
      updateSave((s) => ({ ...s, onboarded: true, liveAccepted: true }));
      void get().connect(how);
    },

    disconnect: async () => {
      // if the chain code can't load (offline), nothing it connected needs undoing; still clear local state
      const chain = await loadChain().catch(() => null);
      await chain?.disconnectWallet();
      saveJson('gali-owner', { owner: null }, 0);
      session = null;
      set({ run: null, liveClock: null, pending: null, phase: 'mining', roundId: roundOf(chainNow(get().offsetMs)), wallet: { owner: null, player: null, skr: 0, sol: 0, sessionSol: 0, pool: 0, orePool: 0, ore: 0, shop: null, unclaimed: NO_UNCLAIMED, busy: null } });
    },

    refreshWallet: async () => {
      const expectedOwner = get().wallet.owner;
      if (!expectedOwner) return;
      setWallet({ readError: 'Refreshing balances; last-known values may be stale' });
      if (isLive(get()) && !chainReady) {
        try {
          const [chain, board, owner] = await Promise.all([loadChain(), loadBoard(), ownerKey()]);
          if (!owner) return;
          // SOL is the spend gate: publish it independently before optional ORE/reward reads.
          const sol = await chain.withTimeout(chain.fetchSolBalance(owner));
          if (get().wallet.owner !== owner.toBase58()) return;
          setWallet({ sol });
          const w = await chain.withTimeout(board.fetchLiveWallet(owner, sol));
          if (get().wallet.owner !== owner.toBase58()) return;
          setWallet({ ...w, player: null, skr: 0, sessionSol: 0, pool: 0, shop: null, readError: undefined });
          try {
            const a = await chain.withTimeout(board.readAutopilot(owner));
            if (get().wallet.owner === owner.toBase58()) {
              set({ autopilot: a ? { balance: a.balance, perSpot: a.perSpot, runnable: a.runnable, ai: a.ai } : null });
              if (a) resumeAutopilot(a);
            }
          } catch {
            /* keep what we last knew */
          }
        } catch {
          if (get().wallet.owner === expectedOwner) setWallet({ readError: 'Balances unavailable; last-known values may be stale' });
        }
        return;
      }
      try {
        const [chain, board, owner] = await Promise.all([loadChain(), loadBoard(), ownerKey()]);
        if (!owner) return;
        session = session ?? (await chain.loadSession(owner));
        const [player, skr, sol, sessionSol, pool, orePool, unclaimed] = await Promise.all([
          chain.fetchPlayer(owner),
          chain.fetchSkrBalance(owner),
          chain.fetchSolBalance(owner),
          chain.fetchSolBalance(session.publicKey),
          chain.fetchMotherlodePool(),
          board.fetchOreMotherlode(),
          board.fetchClaimable(owner),
        ]);
        const shop = await chain.fetchShopConfig();
        const ore = shop ? await chain.fetchOreBalance(owner, shop.oreMint) : 0;
        if (get().wallet.owner !== owner.toBase58()) return; // disconnected or switched while loading
        setWallet({ player, skr, sol, sessionSol, pool, orePool, unclaimed, ore, shop, readError: undefined });
      } catch {
        if (get().wallet.owner === expectedOwner) setWallet({ readError: 'Balances unavailable; last-known values may be stale' });
      }
    },

    airdrop: async () => {
      if (!get().wallet.owner) return;
      try {
        setWallet({ busy: 'Requesting devnet SOL…' });
        const [chain, owner] = await Promise.all([loadChain(), ownerKey()]);
        if (!owner) return;
        await chain.requestDevnetSol(owner);
        await get().refreshWallet();
        get().toast('+1 devnet SOL', 'good');
      } catch (e) {
        get().toast(`Airdrop failed: ${errMsg(e)}`, 'bad');
      } finally {
        setWallet({ busy: null });
      }
    },

    setDockTab: (t) => set({ dockTab: t }),
    setDockOpen: (open) => set({ dockOpen: open }),
    // picking a count (or the same count again) rolls a fresh random set
    setLiteSmart: (n) => {
      if (get().run) return;
      set({ liteMode: 'smart', liteSmart: n, selected: randomPick(n) });
    },
    setLiteMode: (m) => {
      const st = get();
      if (st.run || m === st.liteMode) return;
      if (m === 'smart') return get().setLiteSmart(st.liteSmart);
      set({ liteMode: m, selected: [] });
    },

    startRun: async (r) => {
      const st = get();
      if (oreLive && !st.wallet.owner) return st.toast('Connect a wallet to deploy on ORE', 'info');
      if (st.run) return;
      if (st.wallet.owner && !onChainMode) return st.toast('Mining is not available on this build', 'bad');
      let run = r;
      if (isLive(st) && r.total > 1) {
        // live autopilot: ORE's own automation. One wallet approval funds it; ORE picks the spots each round
        // and Gali's server deploys every round, app open or closed (the device helps while it is open).
        if (st.autopilot) return st.toast('Autopilot is already on. Stop it first', 'info');
        const squares = r.blocks === 'all' ? [...Array(BLOCKS).keys()] : r.blocks === 'smart' ? (st.selected.length === r.smartN ? [...st.selected] : randomPick(r.smartN)) : idxOf(r.manualMask);
        const n = squares.length;
        const per = r.perSpot ?? 0;
        if (!n || per < MIN_SOL_PER_BLOCK) return st.toast(`Pick spots and at least ${MIN_SOL_PER_BLOCK} SOL per spot`, 'bad');
        // each round also pays its executor 0.00001 SOL, the network fee
        const deposit = (per * n + 0.00001) * r.total;
        // setup costs: ORE account rent (~0.0022), the device key's fee float (0.002), network fees; +0.0055 once if the player has no ORE miner account yet
        // plus Gali's platform fee on the funded rounds, paid in the same approval
        const need = deposit + (per * n * r.total * Number(PLATFORM_FEE_BPS)) / 10_000 + 0.0065;
        if (st.wallet.sol < need) return st.toast(`Autopilot needs about ${need.toFixed(4)} SOL (${deposit.toFixed(4)} for the rounds + ~0.0065 setup). You have ${st.wallet.sol.toFixed(4)}`, 'bad');
        try {
          const [board, owner] = await Promise.all([loadBoard(), ownerKey()]);
          if (!owner) throw new Error('wallet disconnected');
          setWallet({ busy: `Approve autopilot in your wallet: ${deposit.toFixed(4)} SOL for ${r.total} rounds` });
          await board.startAutopilot(per, squares, r.blocks === 'smart', r.total, owner);
          setWallet({ busy: null });
          get().track('autopilot');
          run = { ...r, automated: true };
          void get().refreshWallet();
        } catch (e) {
          setWallet({ busy: null });
          if (txCard('Autopilot', e)) return;
          return get().toast(errMsg(e), 'bad');
        }
      } else if (isLive(st)) run = { ...r, total: 1 };
      set({ run: { ...run, left: run.total, lastRound: -1 } });
      play('select');
      const open = deployOpen(st, 2000);
      get().toast(run.total > 1 ? `Autopilot on: ${run.total} rounds` : open ? 'Deploying this round' : 'Deploying when the next round opens', 'good');
      if (st.phase === 'mining' && !st.pending && open) await runRound();
    },

    prewarmDeploy: () => {
      const st = get();
      if (!isLive(st) || !st.wallet.owner || st.run || Date.now() - lastPrewarm < 10_000) return;
      lastPrewarm = Date.now();
      void Promise.all([loadBoard(), ownerKey(), loadOreTx()])
        .then(([b, o]) => o && b.prewarmDeploy(o))
        .catch(() => undefined);
    },

    stopRun: () => {
      const run = get().run;
      if (!run) return;
      set({ run: null });
      get().toast(run.automated ? 'Autopilot paused. Funds stay in ORE until you stop autopilot in the wallet panel' : 'Autopilot stopped', 'info');
    },

    startAiMining: async (depositSol, maxPerSpotSol) => {
      const st = get();
      if (st.wallet.busy) return false;
      if (st.autopilot) {
        st.toast('Autopilot is already on. Stop it first', 'info');
        return false;
      }
      try {
        const [board, owner] = await Promise.all([loadBoard(), ownerKey()]);
        if (!owner) throw new Error('wallet disconnected');
        setWallet({ busy: 'Approve in your wallet to fund your bot' });
        await board.startAiMining(depositSol, maxPerSpotSol, owner);
        set({ autopilot: { balance: depositSol, perSpot: maxPerSpotSol, runnable: false, ai: true } });
        get().toast('Your bot is on. It plays near the end of each round, the way you set it under HOW YOUR BOT PLAYS', 'good');
        return true;
      } catch (e) {
        if (!txCard('Start bot', e)) get().toast(errMsg(e), 'bad');
        return false;
      } finally {
        setWallet({ busy: null });
        void get().refreshWallet();
      }
    },

    payAiPass: async () => {
      const st = get();
      if (st.wallet.busy) return null;
      try {
        const [board, owner] = await Promise.all([loadBoard(), ownerKey()]);
        if (!owner) throw new Error('wallet disconnected');
        setWallet({ busy: 'Approve in your wallet: 0.1 SOL for 7 days of the bot' });
        return await board.buyAiPass(owner);
      } catch (e) {
        if (!txCard('Bot pass', e)) get().toast(errMsg(e), 'bad');
        return null;
      } finally {
        setWallet({ busy: null });
        void get().refreshWallet();
      }
    },

    topUpAutopilot: async (sol) => {
      const st = get();
      if (st.wallet.busy || !st.autopilot) return false;
      try {
        const [board, owner] = await Promise.all([loadBoard(), ownerKey()]);
        if (!owner) throw new Error('wallet disconnected');
        setWallet({ busy: 'Approve in your wallet to top up' });
        const rounds = await board.topUpAutopilot(sol, owner);
        get().toast(rounds ? `Topped up: ${rounds} more rounds` : `Topped up ${sol} SOL. Your bot keeps running`, 'good');
        return true;
      } catch (e) {
        if (!txCard('Top up', e)) get().toast(errMsg(e), 'bad');
        return false;
      } finally {
        setWallet({ busy: null });
        void get().refreshWallet();
      }
    },

    stopAutopilot: async () => {
      const st = get();
      if (st.wallet.busy) return;
      try {
        const [board, owner] = await Promise.all([loadBoard(), ownerKey()]);
        if (!owner) throw new Error('wallet disconnected');
        set({ run: null });
        setWallet({ busy: 'Approve in your wallet to close autopilot and take your SOL back' });
        await board.stopAutopilot(owner);
        set({ autopilot: null });
        get().toast('Autopilot closed. Your balance is back in your wallet', 'good');
      } catch (e) {
        if (!txCard('Stop', e)) get().toast(errMsg(e), 'bad');
      } finally {
        setWallet({ busy: null });
        void get().refreshWallet();
      }
    },

    startTvAutopilot: async (perSpot, rounds, tv) => {
      const st = get();
      if (!oreLive) { st.toast('TV autopilot plays ORE on mainnet only', 'bad'); return null; }
      if (!st.wallet.owner) { st.toast('Connect a wallet first', 'info'); return null; }
      if (st.wallet.busy) return null;
      if (st.autopilot) { st.toast('Autopilot is already on. Stop it first', 'info'); return null; }
      if (perSpot < MIN_SOL_PER_BLOCK) { st.toast(`At least ${MIN_SOL_PER_BLOCK} SOL per spot`, 'bad'); return null; }
      // the same sums as startRun (rounds, Gali's platform fee, setup), plus the TV's fee float (0.002)
      const deposit = (perSpot * BLOCKS + 0.00001) * rounds;
      const need = deposit + (perSpot * BLOCKS * rounds * Number(PLATFORM_FEE_BPS)) / 10_000 + 0.0085;
      if (st.wallet.sol < need) {
        st.toast(`TV autopilot needs about ${need.toFixed(4)} SOL (${deposit.toFixed(4)} for the rounds + ~0.0085 setup). You have ${st.wallet.sol.toFixed(4)}`, 'bad');
        return null;
      }
      try {
        const [board, owner] = await Promise.all([loadBoard(), ownerKey()]);
        if (!owner) throw new Error('wallet disconnected');
        setWallet({ busy: `Approve TV autopilot in your wallet: ${deposit.toFixed(4)} SOL for ${rounds} rounds` });
        await board.startAutopilot(perSpot, [...Array(BLOCKS).keys()], false, rounds, owner, tv);
        get().track('autopilot');
        return owner;
      } catch (e) {
        if (!txCard('TV autopilot', e)) get().toast(errMsg(e), 'bad');
        return null;
      } finally {
        setWallet({ busy: null });
        void get().refreshWallet();
      }
    },

    refreshPot: async () => {
      const st = get();
      if (oreLive && !st.wallet.owner) return;
      const now = chainNow(st.offsetMs);
      const rid = roundOf(now);
      if (st.phase !== 'mining') return; // keep the played round's board during the reveal
      if (isLive(st)) {
        const lrid = st.liveClock?.roundId;
        if (lrid === undefined) return;
        const p = await loadBoard()
          .then((board) => board.fetchBoardRound(lrid))
          .catch(() => null);
        if (get().roundId !== lrid || get().phase !== 'mining') return;
        set({ pot: p ? { roundId: lrid, perBlock: p.perSquare, total: p.total, miners: p.miners } : emptyPot(lrid) });
        return;
      }
      if (chainReady && st.wallet.owner) {
        const p = await loadBoard()
          .then((board) => board.fetchBoardRound(rid))
          .catch(() => null);
        set({ pot: p ? { roundId: rid, perBlock: p.perSquare, total: p.total, miners: p.miners } : emptyPot(rid) });
        return;
      }
      const frac = 1 - (roundEnd(rid) - now) / (ROUND_SECS * 1000);
      let pot = simPot(rid, frac);
      const pend = st.pending;
      if (pend && pend.roundId === rid) pot = addToPot(pot, pend.mask, pend.perBlock);
      set({ pot });
    },

    choosePreset: (i) => updateSave((s) => ({ ...s, preset: i })),
    editPreset: (p) =>
      updateSave((s) => {
        const presets = (s.presets?.length === 4 ? s.presets : defaultPresets()).map((x, i) => (i === s.preset ? { ...x, ...p } : x));
        return { ...s, presets };
      }),
    refillPractice: () => {
      updateSave((s) => ({ ...s, practiceSol: PRACTICE_SOL }));
      get().toast(`Practice wallet refilled to ${PRACTICE_SOL} SOL`, 'good');
    },
    session: () => session,

    setMute: (m) => {
      setMuted(m);
      updateSave((s) => ({ ...s, muted: m }));
    },
    setMusicOff: (off) => updateSave((s) => ({ ...s, musicOff: off })),
    setHoldTipOff: (off) => updateSave((s) => ({ ...s, holdTipOff: off })),
    setAutoPopBig: (on) => updateSave((s) => ({ ...s, autoPopBig: on })),
    markSeason: (id) => updateSave((s) => ({ ...s, seasonSeen: id })),
    finishOnboarding: () => updateSave((s) => ({ ...s, onboarded: true })),
    dismissLevel: () => set({ levelUp: null }),
    dismissGear: () => set({ gearReveal: null }),
  };
});

/** helpers for UI */
/**
 * The XP the game shows. With a wallet: the server's count (game/verifiedXp.ts), plus what was earned since it was
 * last read, so the top bar, the Quest tab, the ranks and the certificate mint all agree. Without one, or until the
 * server answers: this device's own count.
 */
export const useLevelXp = () => {
  const local = useGame((s) => (s.wallet.player ? s.wallet.player.xp + s.save.bonusXp : s.save.xp));
  const owner = useGame((s) => s.wallet.owner);
  const v = useVerified();
  return owner && v.wallet === owner && v.xp !== null ? v.xp + v.pending : local;
};
/** useLevelXp outside React. */
export function levelXpNow(): number {
  const g = useGame.getState();
  const v = useVerified.getState();
  const local = g.wallet.player ? g.wallet.player.xp + g.save.bonusXp : g.save.xp;
  return g.wallet.owner && v.wallet === g.wallet.owner && v.xp !== null ? v.xp + v.pending : local;
}
// the server's XP follows the connected wallet
useGame.subscribe((s, prev) => {
  if (s.wallet.owner !== prev.wallet.owner) void loadVerified(s.wallet.owner);
});
export const usePoints = () => useGame((s) => (s.wallet.player ? s.wallet.player.points : s.save.points));
/** An item's price in whole ORE at the config's rate, or null before the rates are known. */
export function orePrice(g: Gear, shop: ShopConfig | null): number | null {
  const usd = shop?.gearUsd[g.id];
  if (!shop || usd === undefined || !(shop.oreUsd > 0)) return null;
  return usd / shop.oreUsd;
}
/** Token amounts for buttons and toasts: whole numbers stay whole, small ORE keeps 3 significant digits. */
export const fmtToken = (v: number) => (v >= 100 ? Math.ceil(v).toLocaleString() : Number(v.toPrecision(3)).toString());

export const useOwnedMask = () => useGame((s) => (s.wallet.player?.gearMask ?? 0) | FREE_GEAR_MASK);

/** ORE the gold claim mines this round. ORE mints it, so the figure is the same on chain and in practice. */
export const useRoundReward = () => ROUND_REWARD_ORE;
