/**
 * Skills used out in the world, as other miners see them. When you use a skill in the lobby or on ORE Island
 * (game/skillWorld.ts) the room hears `skfx` with your id and the skill; each listener's canvas then plays the
 * flourish on your miner. No imports: the lobby and world transports use this without pulling in the game.
 */
export type SkillFxScope = 'lobby' | 'island';
type Listener = (id: string, skill: string) => void;
const listeners: Record<SkillFxScope, Set<Listener>> = { lobby: new Set(), island: new Set() };
const lastFrom = new Map<string, number>();

/** A canvas wants to hear other miners' skills in this room. Returns the way to stop. */
export function onRemoteSkill(scope: SkillFxScope, f: Listener): () => void {
  listeners[scope].add(f);
  return () => listeners[scope].delete(f);
}

/** The transport heard `skfx`: pass it on, one per miner every second at most (a skill waits 7 s anyway). */
export function remoteSkill(scope: SkillFxScope, payload: unknown) {
  const p = payload as { id?: unknown; k?: unknown } | null;
  if (!p || typeof p.id !== 'string' || p.id.length > 32 || typeof p.k !== 'string' || !/^[a-z]{3,12}$/.test(p.k)) return;
  const now = Date.now();
  const key = `${scope}:${p.id}`;
  if (now - (lastFrom.get(key) ?? 0) < 1000) return;
  lastFrom.set(key, now);
  if (lastFrom.size > 300) lastFrom.clear();
  for (const f of listeners[scope]) f(p.id, p.k);
}
