/**
 * The Christmas 2026 patch: one switch for the festive look (snow and decorations in the lobby and on ORE Island,
 * the Christmas music, the snowy Fight Club stage).
 *
 * The team turns it on and off from the server, without a new APK: the `game_switches` row `xmas` (on = true/false),
 * read once when the game starts (never polled) and kept on the device for the next start. It is never on after
 * 6 Jan 2027 23:59 UTC, whatever the switch says. No row, or no answer: off.
 *
 * The Santa Hat claim has its own window on the server (the `nft` function) and does not follow this switch.
 *
 * Local preview (localhost only): add ?xmas=0 or ?xmas=1 to the URL to force it off or on. A local test APK can be
 * built with EXPO_PUBLIC_XMAS_FORCE=1 to see it on without the server switch.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import cfg from '../chain/chat.json';

// the Supabase project, worked out like game/world.ts does (not imported: the canvas web views load this file too)
const WORLD = process.env.EXPO_PUBLIC_WORLD_URL || (cfg.url ? `${cfg.url.replace(/^http/, 'ws')}/realtime/v1` : '');
const KEY = process.env.EXPO_PUBLIC_WORLD_KEY || cfg.anonKey || '';
const restBase = () => (WORLD ? WORLD.replace(/^ws/, 'http').replace(/\/realtime\/v1\/?$/, '') : '');
const publicKey = () => KEY;

/** Christmas ends at the end of 6 Jan 2027, UTC. */
export const XMAS_END = Date.parse('2027-01-07T00:00:00Z');

// a test build can force it on: EXPO_PUBLIC_XMAS_FORCE=1 (never set in eas.json)
let forced: boolean | null = process.env.EXPO_PUBLIC_XMAS_FORCE === '1' ? true : null;
if (typeof window !== 'undefined' && typeof window.location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)) {
  const q = new URLSearchParams(window.location.search).get('xmas');
  if (q === '0' || q === '1') forced = q === '1';
}

let started = false;
/** The server switch: null until known (cache or server). Subscribe to redraw when it lands. */
export const useXmasSwitch = create<{ on: boolean | null }>(() => ({ on: null }));

/**
 * True while the Christmas look is on. The first call starts the one read of the switch in this bundle (the game
 * and each canvas web view each read it once); until it lands the answer is off.
 */
export const isXmas = (now = Date.now()): boolean => {
  if (forced !== null) return forced;
  if (!started) void loadXmasSwitch();
  return useXmasSwitch.getState().on === true && now < XMAS_END;
};

const CACHE = 'gali-xmas-switch';
/** Read the switch once per app start: the cached answer first, then the server's. */
export async function loadXmasSwitch() {
  if (started) return;
  started = true;
  try {
    const c = await AsyncStorage.getItem(CACHE);
    if (c !== null && useXmasSwitch.getState().on === null) useXmasSwitch.setState({ on: c === '1' });
  } catch {
    /* no cache */
  }
  if (Date.now() >= XMAS_END) return useXmasSwitch.setState({ on: false });
  const base = restBase();
  if (!base) return;
  try {
    const r = await fetch(`${base}/rest/v1/game_switches?select=on&key=eq.xmas&limit=1`, { headers: { apikey: publicKey(), authorization: `Bearer ${publicKey()}` } });
    if (!r.ok) return;
    const rows = (await r.json()) as { on: boolean }[];
    const on = rows[0]?.on === true;
    useXmasSwitch.setState({ on });
    void AsyncStorage.setItem(CACHE, on ? '1' : '0').catch(() => {});
  } catch {
    /* offline: keep the cached answer */
  }
}
