// When the clan pool plays, and what a round is worth. Pure, so the Node tests check it.

/** ORE's 1% of every spot, 10% of the rest on the 24 that miss, and Gali's 1%. */
export const COST_RATE = 0.01 + 0.99 * 0.1 * (24 / 25) + 0.01;
/** ORE keeps 10% when mined ORE is claimed. */
const KEEP = 0.9;
/** The motherlode hits about 1 round in 500. */
const LODE_ODDS = 500;

export const soloSpots = (mask: number) => Array.from({ length: 25 }, (_, i) => i).filter((i) => mask & (1 << i));

export interface Odds { /** chance this round that the pool takes the whole 1 ORE */ solo: number; /** SOL value of the ORE expected */ value: number; /** SOL expected to be lost */ cost: number; play: boolean }
/**
 * `board` is lamports already on each spot, `per` the lamports the pool puts on each solo spot, `oreSol` 1 ORE in SOL,
 * `motherlode` the jackpot in ORE. Plays only when the ORE is worth at least what it costs.
 */
export function odds(board: bigint[], mask: number, per: bigint, oreSol: number, motherlode: number): Odds {
  const spots = soloSpots(mask);
  let solo = 0;
  for (const i of spots) solo += Number(per) / Number(board[i] + per) / 25;
  const value = solo * (1 + Math.max(0, motherlode) / LODE_ODDS) * KEEP * oreSol;
  const cost = (Number(per) * spots.length * COST_RATE) / 1e9;
  return { solo, value, cost, play: spots.length === 10 && per > 0n && oreSol > 0 && Number.isFinite(value) && value >= cost };
}

/** Lamports on each of the 10 solo spots and Gali's 1%: `bps` of the pool, at least 0.01 SOL. Null when it is too small to play. */
export function sizeOf(have: bigint, bps: number, spare: bigint): { per: bigint; stake: bigint; fee: bigint } | null {
  const want = (have * BigInt(bps)) / 10_000n;
  const perRound = want > 10_000_000n ? want : 10_000_000n;
  const can = ((have - spare) * 100n) / 101n;
  const per = (perRound < can ? perRound : can) / 10n;
  const stake = per * 10n;
  if (stake < 10_000_000n) return null; // 0.01 SOL: below this the network fees cost more than Gali's 1%
  return { per, stake, fee: stake / 100n };
}
