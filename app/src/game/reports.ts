/**
 * Reporting and hiding other players. A report goes to the team, signed in as the reporter's wallet (supabase/functions/dm,
 * action `report`). Hiding is kept on this device: that player's chat lines stop showing here. A player with a wallet plays
 * under an id that starts with the wallet's first 8 characters (game/peerId.ts), so a hide survives their next visit.
 */
import { create } from 'zustand';
import { BIND } from './peerId';
import { loadJson, saveJson } from './storage';

export type ReportPlace = 'chat' | 'dm' | 'lobby' | 'island' | 'other';
export type ReportReason = 'abuse' | 'scam' | 'cheat' | 'name' | 'other';
export interface ReportTarget {
  place: ReportPlace;
  /** empty: the reporter types who it is about */
  name: string;
  wallet?: string | null;
  /** the sender's id, to hide their lines */
  id?: string;
  /** the chat line it is about */
  mid?: string;
}

const KEY = 'gali-hidden-players-v1';
const keyOf = (id: string) => (id.length === BIND + 4 ? id.slice(0, BIND) : id);

interface ReportState {
  target: ReportTarget | null;
  hidden: string[];
}
export const useReport = create<ReportState>(() => ({ target: null, hidden: [] }));
void loadJson<{ ids: string[] }>(KEY, { ids: [] }).then((v) => {
  const ids = Array.isArray(v.ids) ? v.ids.filter((x) => typeof x === 'string') : [];
  if (ids.length) useReport.setState((s) => ({ hidden: [...new Set([...ids, ...s.hidden])].slice(-500) }));
});

export const openReport = (target: ReportTarget) => useReport.setState({ target });
export const closeReport = () => useReport.setState({ target: null });
export const isHidden = (id: string, hidden = useReport.getState().hidden) => hidden.length > 0 && hidden.includes(keyOf(id));
export function hidePlayer(id: string, on = true) {
  const k = keyOf(id);
  const hidden = useReport.getState().hidden.filter((x) => x !== k);
  if (on) hidden.push(k);
  useReport.setState({ hidden: hidden.slice(-500) });
  saveJson(KEY, { ids: hidden.slice(-500) });
}
export function showEveryone() {
  useReport.setState({ hidden: [] });
  saveJson(KEY, { ids: [] });
}
