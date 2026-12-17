/**
 * Christmas 2026 candy canes: the server's count (play function `candies` / `gift`). Read once when a signed-in
 * wallet enters the lobby with Christmas on, and again only after a smash. Never polled.
 */
import { create } from 'zustand';
import { onPlayPass, playCall, playWallet, setPlayPass } from './play';
import { CANDY_NEED, CANDY_PER_DAY, GIFT_BACK_MS } from './xmasGifts';

interface CandyState {
  wallet: string | null;
  /** null until the server answered */
  candies: number | null;
  today: number;
  /** gift id -> when it comes back for this player (ms) */
  back: Record<string, number>;
}
export const useCandies = create<CandyState>(() => ({ wallet: null, candies: null, today: 0, back: {} }));

type Answer = { ok: boolean; why?: string | null; candies: number; today: number; back: Record<string, number>; error?: string };
const take = (w: string, r: Answer) => useCandies.setState({ wallet: w, candies: Number(r.candies) || 0, today: Number(r.today) || 0, back: r.back ?? {} });

let loadedFor: string | null = null;
/** One read per signed-in wallet. */
export async function loadCandies() {
  const w = playWallet();
  if (!w || loadedFor === w) return;
  loadedFor = w;
  const r = await playCall<Answer>('candies', {});
  if (r?.ok) take(w, r);
  else loadedFor = null;
}
onPlayPass((w) => {
  if (w !== useCandies.getState().wallet) useCandies.setState({ wallet: null, candies: null, today: 0, back: {} });
  loadedFor = null;
});

/** Smash result as the player should hear it. */
export type SmashNote = { text: string; good: boolean } | null;
/** Tell the server this wallet smashed a gift. Returns what to show. */
export async function smashGift(id: string): Promise<SmashNote> {
  const w = playWallet();
  if (!w) return { text: 'Connect your wallet and sign in to collect candy canes.', good: false };
  const r = await playCall<Answer>('gift', { gift: id });
  if (!r) return { text: 'No connection. That candy did not count.', good: false };
  take(w, r);
  // keep this gift away for the hour whatever the answer, so it does not pop straight back
  if (!r.ok) useCandies.setState((s) => ({ back: { ...s.back, [id]: Math.max(s.back[id] ?? 0, Date.now() + GIFT_BACK_MS) } }));
  if (r.ok) return { text: r.candies >= CANDY_NEED ? `+1 candy cane! ${CANDY_NEED}/${CANDY_NEED}: claim your Santa Hat in the BAG.` : `+1 candy cane (${r.candies}/${CANDY_NEED})`, good: true };
  if (r.why === 'full') return { text: `You have all ${CANDY_NEED} candy canes. Claim your Santa Hat in the BAG.`, good: false };
  if (r.why === 'daily') return { text: `That's ${CANDY_PER_DAY} candy canes today. More after 00:00 UTC.`, good: false };
  if (r.why === 'wait') return null;
  if (r.why === 'off') return { text: 'The Christmas gifts are closed.', good: false };
  return null;
}

// local preview only (localhost): window.__candies.setState({ wallet, candies: 3, today: 3, back: {} }), and
// window.__candyPass(wallet) for a stand-in sign-in (pair it with a stubbed fetch; the real server refuses it)
if (typeof window !== 'undefined' && typeof window.location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)) {
  (window as unknown as { __candies: typeof useCandies }).__candies = useCandies;
  (window as unknown as { __candyPass: (w: string) => void }).__candyPass = (w) => setPlayPass('local-test', w);
}
