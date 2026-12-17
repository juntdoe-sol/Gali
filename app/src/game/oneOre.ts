/**
 * "Own at least 1 ORE" campaign (from the browser launch, 17 Dec 2026 UTC). Badge only, no reward.
 *
 * A player shows the OWN 1 ORE badge while their ORE miner account holds at least 1 unrefined, unclaimed ORE.
 * Claiming drops it. The server reads every Gali player's miner once a minute (gali-ore function) and serves the
 * list with the switch through gali_one_ore(); the game reads that every 3 minutes, never each player's account.
 * The player's own progress comes from their own miner read (wallet.unclaimed.unrefined), so it is live.
 *
 * Switch: `game_switches` row `one_ore`. On a localhost dev build `?oneore=1` forces it on for testing.
 */
import { create } from 'zustand';
import cfg from '../chain/chat.json';

const WORLD = process.env.EXPO_PUBLIC_WORLD_URL || (cfg.url ? `${cfg.url.replace(/^http/, 'ws')}/realtime/v1` : '');
const KEY = process.env.EXPO_PUBLIC_WORLD_KEY || cfg.anonKey || '';
const restBase = () => (WORLD ? WORLD.replace(/^ws/, 'http').replace(/\/realtime\/v1\/?$/, '') : '');

/** The badge's words. */
export const ONE_ORE_BADGE = 'OWN 1 ORE';
const EVERY_MS = 3 * 60_000;
/** Peer and chat ids carry the first 8 characters of the wallet (game/peerId.ts). */
const BIND = 8;

let forced = false;
if (typeof window !== 'undefined' && typeof window.location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)) {
  forced = new URLSearchParams(window.location.search).get('oneore') === '1';
}


interface OneOre {
  on: boolean;
  wallets: Set<string>;
  heads: Set<string>;
  /** localhost test only: stands in for my own unrefined ORE */
  testMe?: number;
}
export const useOneOre = create<OneOre>(() => ({ on: forced, wallets: new Set(), heads: new Set() }));
// localhost only: window.__oneOre(['wallet', ...], myOre) adds badge wallets and my own unrefined ORE for a visual check
if (forced)
  (window as unknown as { __oneOre: (w: string[], me?: number) => void }).__oneOre = (w, me) =>
    useOneOre.setState({ wallets: new Set(w), heads: new Set(w.map((x) => x.slice(0, BIND))), testMe: me });

let timer: ReturnType<typeof setInterval> | null = null;
async function load() {
  const base = restBase();
  if (!base) return;
  try {
    const r = await fetch(`${base}/rest/v1/rpc/gali_one_ore`, {
      method: 'POST',
      headers: { apikey: KEY, authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
      body: '{}',
    });
    if (!r.ok) return;
    const j = (await r.json()) as { on?: boolean; wallets?: unknown };
    const list = Array.isArray(j.wallets) ? j.wallets.filter((w): w is string => typeof w === 'string') : [];
    if (forced && !list.length) return useOneOre.setState({ on: true });
    useOneOre.setState({ on: forced || j.on === true, wallets: new Set(list), heads: new Set(list.map((w) => w.slice(0, BIND))) });
  } catch {
    /* offline: keep the last answer */
  }
}
/** Start reading the campaign (once per app). */
export function startOneOre() {
  if (timer) return;
  void load();
  timer = setInterval(() => void load(), EVERY_MS);
}

/** Whether this wallet shows the badge right now. */
export function hasOneOre(s: OneOre, wallet: string | null | undefined): boolean {
  return Boolean(s.on && wallet && s.wallets.has(wallet));
}
/** Whether my own name shows the badge (localhost tests can stand in a value). */
export function meHasOneOre(s: OneOre, wallet: string | null | undefined): boolean {
  return s.testMe !== undefined ? s.on && s.testMe >= 1 : hasOneOre(s, wallet);
}
/** The same for a lobby/chat id, which starts with the wallet's first 8 characters. */
export function idHasOneOre(s: OneOre, id: string | null | undefined): boolean {
  return Boolean(s.on && id && id.length === BIND + 4 && s.heads.has(id.slice(0, BIND)));
}
export const useHasOneOre = (wallet: string | null | undefined) => useOneOre((s) => hasOneOre(s, wallet));
