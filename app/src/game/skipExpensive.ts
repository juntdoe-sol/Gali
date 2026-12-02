/**
 * "Skip expensive rounds": with it on, the autopilot server (supabase/functions/autopilot) sits out rounds where
 * mining 1 ORE is likely to cost more than buying 1 ORE. The switch is saved per wallet through the play function
 * (actions prefs / setprefs); the cost comes from gali_round_cost (supabase/sql/skip-expensive.sql), the same one
 * the server uses.
 */
import { create } from 'zustand';
import { onPlayPass, playAsk, playWallet } from './play';
import { publicKey, restBase } from './world';

export type RoundCost = { ratio: number | null; expensive: boolean; fresh: boolean; costSol: number | null; oreSol: number | null };

type State = {
  on: boolean;
  /** the wallet `on` was loaded for */
  wallet: string | null;
  busy: boolean;
  error: string | null;
  cost: RoundCost | null;
  costAt: number;
  set: (on: boolean) => Promise<void>;
  loadCost: (motherlodeOre: number) => Promise<void>;
};

export const useSkipExpensive = create<State>((set, get) => ({
  on: false,
  wallet: null,
  busy: false,
  error: null,
  cost: null,
  costAt: 0,
  set: async (on) => {
    if (get().busy) return;
    set({ busy: true, error: null, on });
    const r = await playAsk<{ skipExpensive: boolean }>('setprefs', { skipExpensive: on });
    if (r.ok) set({ busy: false, on: r.skipExpensive, wallet: playWallet() });
    else set({ busy: false, on: !on, error: r.error });
  },
  loadCost: async (motherlodeOre) => {
    if (Date.now() - get().costAt < 30_000) return;
    set({ costAt: Date.now() });
    const base = restBase();
    if (!base) return;
    try {
      const r = await fetch(`${base}/rest/v1/rpc/gali_round_cost`, {
        method: 'POST',
        headers: { apikey: publicKey(), authorization: `Bearer ${publicKey()}`, 'content-type': 'application/json' },
        body: JSON.stringify({ p_motherlode: Math.max(0, motherlodeOre || 0) }),
      });
      if (!r.ok) return;
      const j = (await r.json()) as { ratio?: number | null; expensive?: boolean; fresh?: boolean; cost_sol?: number | null; ore_sol?: number | null } | null;
      if (!j) return;
      set({ cost: { ratio: j.ratio ?? null, expensive: Boolean(j.expensive), fresh: Boolean(j.fresh), costSol: j.cost_sol ?? null, oreSol: j.ore_sol ?? null } });
    } catch {
      /* keep the last answer */
    }
  },
}));

// load the saved switch whenever a wallet signs in; clear it on sign out
onPlayPass((wallet) => {
  if (!wallet) return void useSkipExpensive.setState({ on: false, wallet: null });
  void playAsk<{ skipExpensive: boolean }>('prefs', {}).then((r) => {
    if (r.ok && playWallet() === wallet) useSkipExpensive.setState({ on: r.skipExpensive, wallet });
  });
});

/** The line under the switch, from the cost ratio (cost of mining 1 ORE / its price). */
export function costLine(c: RoundCost | null): string {
  if (!c || c.ratio === null || !c.fresh) return 'Checking the cost of mining against the ORE price…';
  const pct = Math.round(Math.abs(1 - c.ratio) * 100);
  if (c.ratio > 1.05) return `Right now buying ORE is about ${pct}% cheaper, so autopilot would skip.`;
  if (c.ratio < 0.95) return `Right now mining is about ${pct}% cheaper than buying.`;
  return 'Right now they cost about the same.';
}
