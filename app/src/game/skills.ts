/**
 * Fight Club skills: what this player owns, which three are equipped, and their NUGS (the in-game coin).
 *
 * NUGS are worked out by the server from XP (1 for every 10 XP, plus bonuses, minus what was spent), so buying a
 * skill never lowers XP or the level. The six starter skills are free for everyone; the others are bought with NUGS
 * through the play function (supabase/sql/nugs-skills.sql). The loadout is kept on this device.
 */
import { create } from 'zustand';
import { isSkill, type SkillId } from './brawl2/sim';
import { FREE_SKILLS, SKILL_INFO } from './brawl2/specials';
import { needPass, onPlayPass, playAsk, playCall, playWallet } from './play';
import { loadJson, saveJson } from './storage';
import type { SkillPass } from './ticket';

const KEY = 'gali-skills-v1';
/** the last NUGS the server gave each wallet, shown at once while the fresh number loads */
const NUGS_KEY = (w: string) => `gali-nugs-v1:${w}`;
/** SKILL alone, SKILL + side, SKILL + down */
export const SLOT_NAMES = ['SKILL', 'SKILL + SIDE', 'SKILL + DOWN'] as const;
const DEFAULT: (SkillId | null)[] = ['moon', 'rush', 'quake'];

interface SkillsState {
  nugs: number | null;
  /** players from before NUGS came in: the NUGS their XP gave them (shown once, ui/NugsWelcome.tsx) */
  tester: number | null;
  /** the server's signed list of the paid skills owned, sent with the loadout to online fights */
  pass: SkillPass | null;
  owned: SkillId[];
  loadout: (SkillId | null)[];
  loaded: boolean;
  /** read NUGS and owned skills from the server (needs the sign-in pass) */
  refresh: () => Promise<void>;
  buy: (k: SkillId) => Promise<string | null>;
  equip: (slot: number, k: SkillId | null) => void;
  has: (k: SkillId) => boolean;
}

export const useSkills = create<SkillsState>((set, get) => ({
  nugs: null,
  tester: null,
  pass: null,
  owned: [],
  loadout: DEFAULT,
  loaded: false,
  refresh: async () => {
    const w = playWallet();
    const r = await playCall<{ ok: boolean; nugs: number; tester?: number | null; owned: string[]; pass?: { exp: number; sig: string } | null }>('skills', {});
    if (!r?.ok || w !== playWallet()) return;
    set({ nugs: r.nugs, tester: r.tester ?? null, owned: r.owned.filter(isSkill), loaded: true, pass: r.pass ? { owned: r.owned, exp: r.pass.exp, sig: r.pass.sig } : null });
    if (w) saveJson(NUGS_KEY(w), { n: r.nugs }, 0);
  },
  buy: async (k) => {
    const no = await needPass();
    if (no) return no;
    const r = await playAsk<{ nugs: number }>('buyskill', { skill: k });
    if (!r.ok) return r.error;
    set((s) => ({ nugs: r.nugs ?? s.nugs, owned: s.owned.includes(k) ? s.owned : [...s.owned, k] }));
    void get().refresh(); // a fresh pass that includes it
    return null;
  },
  equip: (slot, k) => {
    const lo = [...get().loadout];
    // a skill sits in one slot only: moving it empties where it was
    if (k) for (let i = 0; i < lo.length; i++) if (lo[i] === k) lo[i] = null;
    lo[slot] = k;
    set({ loadout: lo });
    saveJson(KEY, { loadout: lo }, 0);
  },
  has: (k) => SKILL_INFO[k].price === 0 || get().owned.includes(k),
}));

/** The loadout to fight with: only skills this player has (a bought skill not yet confirmed reads as empty). */
export function fightLoadout(): (SkillId | null)[] {
  const s = useSkills.getState();
  return s.loadout.map((k) => (k && s.has(k) ? k : null));
}

void loadJson<{ loadout: (SkillId | null)[] }>(KEY, { loadout: DEFAULT }).then(({ loadout }) => {
  const lo = [0, 1, 2].map((i) => (isSkill(loadout?.[i]) ? loadout[i] : null));
  useSkills.setState({ loadout: lo });
});
// NUGS as soon as the sign-in pass is there (not a minute later): the last known number first, then the server's
let passFor: string | null = null;
onPlayPass((w) => {
  if (w !== passFor) useSkills.setState({ nugs: null, tester: null, owned: [], pass: null, loaded: false });
  passFor = w;
  if (!w) return;
  void loadJson<{ n?: number }>(NUGS_KEY(w), {}).then(({ n }) => {
    if (typeof n === 'number' && playWallet() === w && useSkills.getState().nugs === null) useSkills.setState({ nugs: n });
  });
  void useSkills.getState().refresh();
});
export { FREE_SKILLS };
