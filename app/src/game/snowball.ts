/**
 * Christmas 2026: snowball throws over the lobby room (engine/snowball.ts draws them). Lobby only: the island and the
 * Fight Club never hear them. Fun only: no damage, no rewards.
 *
 * A throw is one small broadcast on the room the lobby already uses for walking and emotes (`sb`), with no polling
 * and no server function: { id, a: [x0, y0, x1, y1], h?: target id }. Nothing a stranger sends is trusted: numbers are
 * clamped to the map, ids are length-checked, and each sender is heard once every 700 ms at most.
 * Off with the Christmas switch (XMAS_END).
 */
import { LH, LW } from './lobbyMap';
import { isXmas } from './xmas';

export interface HeardSnowball {
  from: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** who it hits: a miner's id, or null for the ground */
  target: string | null;
}
type Listener = (s: HeardSnowball) => void;
const listeners = new Set<Listener>();
const lastFrom = new Map<string, number>();
const ID = /^[A-Za-z0-9_-]{1,32}$/;

/** The lobby screen wants to hear other miners' snowballs. Returns the way to stop. */
export function onSnowball(f: Listener): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** The lobby room heard `sb`: check it, then pass it on. */
export function heardSnowball(payload: unknown) {
  if (!isXmas()) return;
  const p = payload as { id?: unknown; a?: unknown; h?: unknown } | null;
  if (!p || typeof p.id !== 'string' || !ID.test(p.id) || !Array.isArray(p.a) || p.a.length !== 4) return;
  if (!p.a.every((v) => typeof v === 'number' && Number.isFinite(v))) return;
  const target = typeof p.h === 'string' && ID.test(p.h) ? p.h : null;
  const now = Date.now();
  if (now - (lastFrom.get(p.id) ?? 0) < 700) return;
  lastFrom.set(p.id, now);
  if (lastFrom.size > 300) lastFrom.clear();
  const [x0, y0, x1, y1] = p.a as number[];
  const cx = (v: number) => Math.max(0, Math.min(LW, v));
  const cy = (v: number) => Math.max(0, Math.min(LH, v));
  const s = { from: p.id, x0: cx(x0), y0: cy(y0), x1: cx(x1), y1: cy(y1), target };
  for (const f of listeners) f(s);
}

/** The payload for our own throw. */
export const snowballPayload = (me: string, a: [number, number, number, number], target: string | null) =>
  target ? { id: me, a: a.map(Math.round), h: target } : { id: me, a: a.map(Math.round) };
