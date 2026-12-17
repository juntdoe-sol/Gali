/**
 * Christmas 2026 gifts in the town (the lobby only, never on ORE Island). Smash one for a candy cane; 10 candies
 * unlock the Santa Hat claim. The server counts (play function `gift` / `candies`, table gift_smashes): each gift
 * comes back for a player 1 hour after they smash it, and a player earns at most 5 candies a UTC day.
 *
 * No imports: the lobby canvas (a separate web view bundle) reads this file too.
 * Later collab gifts (a partner's item) get their own ids and `reward`; the server's gift_rule() decides what each gives.
 */
export interface GiftSpot {
  id: string;
  /** lobby tile */
  x: number;
  y: number;
  /** which wrapping paper (engine/xmasArt.ts GIFTS) */
  paper: number;
  reward: 'candy';
}

/** Round the plaza tree, across the plaza, and along the streets. Keep the ids in step with gift_rule() in SQL. */
export const XMAS_GIFTS: GiftSpot[] = [
  { id: 'g1', x: 47, y: 29, paper: 0, reward: 'candy' },
  { id: 'g2', x: 53, y: 33, paper: 2, reward: 'candy' },
  { id: 'g3', x: 41, y: 33, paper: 1, reward: 'candy' },
  { id: 'g4', x: 31, y: 25, paper: 3, reward: 'candy' },
  { id: 'g5', x: 29, y: 32, paper: 4, reward: 'candy' },
  { id: 'g6', x: 19, y: 31, paper: 5, reward: 'candy' },
  { id: 'g7', x: 53, y: 26, paper: 1, reward: 'candy' },
  { id: 'g8', x: 40, y: 43, paper: 0, reward: 'candy' },
];

/** a smashed gift comes back for that player after an hour */
export const GIFT_BACK_MS = 3600_000;
export const CANDY_NEED = 10;
export const CANDY_PER_DAY = 5;
