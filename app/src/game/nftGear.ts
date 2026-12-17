/**
 * Gear the game lets you wear because the wallet holds its Gali Gear NFT (Christmas 2026: the Santa Hat, G587).
 *
 * nft.ts fills this from the wallet's NFT inventory (read at start and when the BAG opens). The last answer is kept
 * per wallet on the device, so the hat is on from the first frame after a restart; a later read that no longer finds
 * the NFT (sold, sent away) takes it off again.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import type { InvItem } from './nft';

/** In-game gear key -> Gear 555 item id of the NFT that unlocks it. */
export const NFT_GEAR_ITEM: Record<string, string> = { 'hat-santa': 'G587' };

interface HeldState {
  wallet: string | null;
  /** Gear 555 item ids the wallet holds */
  held: string[];
  /** `held` came from a real read (now or cached), not a guess */
  checked: boolean;
}
export const useNftGear = create<HeldState>(() => ({ wallet: null, held: [], checked: false }));

const KEY = 'gali-gear-held';
const itemOf = (it: InvItem) => {
  const v = it.attributes.find((a) => a.trait_type === 'Item')?.value;
  return typeof v === 'string' ? v : null;
};

/** The inventory answer for a wallet. */
export function setHeldGear(wallet: string, items: InvItem[]) {
  const held = items.filter((i) => i.kind === 'gear').map(itemOf).filter((x): x is string => Boolean(x));
  useNftGear.setState({ wallet, held, checked: true });
  void AsyncStorage.setItem(`${KEY}:${wallet}`, JSON.stringify(held)).catch(() => {});
}

/** Just minted: count it as held before the chain read catches up. */
export function heldNow(wallet: string, item: string) {
  const s = useNftGear.getState();
  const held = s.wallet === wallet ? s.held : [];
  if (!held.includes(item)) setHeld(wallet, [...held, item]);
}
function setHeld(wallet: string, held: string[]) {
  useNftGear.setState({ wallet, held, checked: true });
  void AsyncStorage.setItem(`${KEY}:${wallet}`, JSON.stringify(held)).catch(() => {});
}

/** The cached answer for a wallet, before the first read. */
export async function loadHeldGear(wallet: string | null) {
  if (!wallet) return useNftGear.setState({ wallet: null, held: [], checked: true });
  if (useNftGear.getState().wallet === wallet && useNftGear.getState().checked) return;
  useNftGear.setState({ wallet, held: [], checked: false });
  try {
    const raw = await AsyncStorage.getItem(`${KEY}:${wallet}`);
    if (raw && useNftGear.getState().wallet === wallet && !useNftGear.getState().checked) useNftGear.setState({ held: JSON.parse(raw) as string[], checked: true });
  } catch {
    /* no cache: wait for the read */
  }
}

/** May this wallet wear this gear key? Shop gear always passes here (its own rules apply elsewhere). */
export function mayWear(key: string | null | undefined, wallet: string | null | undefined): boolean {
  const item = key ? NFT_GEAR_ITEM[key] : undefined;
  if (!item) return true;
  if (!wallet) return false;
  const s = useNftGear.getState();
  // not read yet for this wallet: trust the save, so the hat does not flicker off at start
  if (s.wallet !== wallet || !s.checked) return true;
  return s.held.includes(item);
}

/** Owns it for sure (for the BAG list and equipping). */
export function holds(key: string, wallet: string | null | undefined): boolean {
  const item = NFT_GEAR_ITEM[key];
  const s = useNftGear.getState();
  return Boolean(item && wallet && s.wallet === wallet && s.checked && s.held.includes(item));
}

// local preview only (localhost): window.__nftGear.setState({ wallet, held: ['G587'], checked: true })
if (typeof window !== 'undefined' && typeof window.location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)) {
  (window as unknown as { __nftGear: typeof useNftGear }).__nftGear = useNftGear;
}
