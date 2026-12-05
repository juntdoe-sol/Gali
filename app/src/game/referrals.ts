/**
 * Invite friends (supabase/sql/referrals.sql; play function actions refs and reflink).
 *
 * A player's code is the first 8 characters of their wallet; the link is play.gali.lol/?ref=CODE. Opening the
 * link keeps the code on this device until the new player signs in, then links them to the inviter (new miners only).
 * Their first mining round gives both 1,000 points and 100 NUGS; after that the inviter gets 10% of the points of
 * every round the friend mines.
 */
import { Platform } from 'react-native';
import { create } from 'zustand';
import { onPlayPass, playAsk, playCall, playWallet } from './play';
import { useSkills } from './skills';
import { loadJson, saveJson } from './storage';

export const INVITE_BONUS = 1000; // points each
export const INVITE_NUGS = 100; // NUGS each (was 1,000 until 2026-12-05; cut so fake invites cannot farm NUGS)
export const INVITE_CUT = 10; // percent
const KEY = 'gali-ref-code-v1';
const CODE = /^[1-9A-HJ-NP-Za-km-z]{8}$/;

export interface Friend { name: string; mining: boolean; pts: number }
interface RefState {
  code: string | null;
  friends: Friend[];
  invitedBy: string | null;
  canEnter: boolean;
  loaded: boolean;
  refresh: () => Promise<void>;
  /** use a friend's code: null when linked, else the message to show */
  enter: (code: string) => Promise<string | null>;
}

export const inviteLink = (code: string) => `https://play.gali.lol/?ref=${code}`;

export const useRefs = create<RefState>((set, get) => ({
  code: null,
  friends: [],
  invitedBy: null,
  canEnter: false,
  loaded: false,
  refresh: async () => {
    const w = playWallet();
    const r = await playCall<{ ok: boolean; code: string; friends: Friend[]; invitedBy: string | null; canEnter: boolean }>('refs', {});
    if (!r?.ok || w !== playWallet()) return;
    set({ code: r.code, friends: r.friends ?? [], invitedBy: r.invitedBy, canEnter: r.canEnter, loaded: true });
  },
  enter: async (raw) => {
    const code = raw.trim().replace(/^.*[?&]ref=/, '').slice(0, 8);
    if (!CODE.test(code)) return 'An invite code is 8 letters and numbers.';
    const r = await playAsk<{ ok: true }>('reflink', { code });
    if (!r.ok) return r.error;
    saveJson(KEY, { code: null }, 0);
    await get().refresh();
    return null;
  },
}));

// a link with ?ref=CODE: keep the code until this player signs in, and tidy the address bar
if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location) {
  try {
    const u = new URL(window.location.href);
    const code = u.searchParams.get('ref');
    if (code && CODE.test(code)) {
      saveJson(KEY, { code }, 0);
      u.searchParams.delete('ref');
      window.history.replaceState(null, '', u.pathname + (u.search ? u.search : '') + u.hash);
    }
  } catch {
    /* a strange address: no invite */
  }
}

let passFor: string | null = null;
onPlayPass((w) => {
  if (w !== passFor) useRefs.setState({ code: null, friends: [], invitedBy: null, canEnter: false, loaded: false });
  passFor = w;
  if (!w) return;
  void (async () => {
    const { code } = await loadJson<{ code: string | null }>(KEY, { code: null });
    if (code && code !== w.slice(0, 8)) {
      const r = await playAsk<{ ok: true }>('reflink', { code });
      // linked, or a code that can never work for this wallet: either way, done with it
      if (r.ok || /already|own code|new miners|No Gali miner/.test(r.error)) saveJson(KEY, { code: null }, 0);
      if (r.ok) void useSkills.getState().refresh();
    }
    await useRefs.getState().refresh();
  })();
});
