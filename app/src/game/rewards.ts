/**
 * Daily / weekly / monthly NUGS rewards (play function `rewards` / `reward`, sql:
 * supabase/migrations/20261214090000_gali_rewards.sql). The server keeps the streak and allows one claim per UTC
 * day, week (Monday start) and month; house bots get nothing. Read once per signed-in wallet, and after a claim.
 *   daily   7-day streak 20/25/30/40/50/60/150 NUGS, then loops; a missed UTC day starts again at day 1
 *   weekly  300 NUGS once 5 dailies were claimed this UTC week
 *   monthly 1,500 NUGS once 20 dailies were claimed this UTC month
 */
import { create } from 'zustand';
import { needPass, onPlayPass, playAsk, playCall, playWallet } from './play';
import { useSkills } from './skills';

/** Keep in step with gali_reward_day_nugs in the migration. */
export const DAY_NUGS = [20, 25, 30, 40, 50, 60, 150];

type Goal = { have: number; need: number; nugs: number; claimed: boolean; ends: string };
export interface RewardsState {
  today: string;
  bot: boolean;
  day: { step: number; claimed: boolean; nugs: number };
  week: Goal;
  month: Goal;
  nugs: number;
}
interface Store {
  wallet: string | null;
  st: RewardsState | null;
  /** popup open (auto once a UTC day, or from the Quest tab) */
  open: boolean;
  busy: 'day' | 'week' | 'month' | null;
  error: string | null;
  /** the last claim, for the "+N NUGS" line */
  got: number | null;
}
export const useRewards = create<Store>(() => ({ wallet: null, st: null, open: false, busy: null, error: null, got: null }));

/** Anything to claim right now. */
export const claimable = (s: RewardsState | null) =>
  Boolean(s && !s.bot && (!s.day.claimed || (!s.week.claimed && s.week.have >= s.week.need) || (!s.month.claimed && s.month.have >= s.month.need)));

let loadedFor: string | null = null;
export async function loadRewards(force = false) {
  const w = playWallet();
  if (!w || (!force && loadedFor === w)) return;
  loadedFor = w;
  const r = await playCall<RewardsState & { ok: boolean }>('rewards', {});
  if (r?.ok && playWallet() === w) useRewards.setState({ wallet: w, st: r });
  else if (!r?.ok) loadedFor = null;
}
onPlayPass((w) => {
  if (w !== useRewards.getState().wallet) useRewards.setState({ wallet: null, st: null, open: false, busy: null, error: null, got: null });
  loadedFor = null;
  if (w) void loadRewards();
});

/** Open the popup from the Quest tab: signs in first when needed. */
export async function openRewards() {
  useRewards.setState({ open: true, error: null, got: null });
  const why = await needPass();
  if (why) return useRewards.setState({ error: why });
  await loadRewards(true);
}
export const closeRewards = () => useRewards.setState({ open: false, error: null, got: null });

export async function claimReward(kind: 'day' | 'week' | 'month') {
  if (useRewards.getState().busy) return;
  useRewards.setState({ busy: kind, error: null, got: null });
  const r = await playAsk<RewardsState & { added: number }>('reward', { kind });
  if ('error' in r && !r.ok) return useRewards.setState({ busy: null, error: r.error });
  const ok = r as RewardsState & { added: number };
  useRewards.setState({ busy: null, st: ok, got: ok.added });
  useSkills.setState({ nugs: ok.nugs });
}

// local preview only (localhost): window.__rewards.setState({ ... }); sign in with window.__candyPass(wallet) and a
// stubbed fetch (the real server refuses the stand-in pass)
if (typeof window !== 'undefined' && typeof window.location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)) {
  (window as unknown as { __rewards: typeof useRewards }).__rewards = useRewards;
}
