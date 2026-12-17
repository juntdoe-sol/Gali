/**
 * Christmas 2026: snowball fights in the town (the lobby only, never on ORE Island or in the Fight Club).
 *
 * Fun only: a snowball does no damage and wins nothing. It flies in a small arc, bursts into snow where it lands,
 * and a miner it hits wears a little pile of snow on their head for a few seconds. The thrower's canvas picks the
 * target and tells the room (game/snowball.ts); every canvas then plays the same throw.
 *
 * What the lobby canvas (engine/lobby.ts) shares here: the timings, where a snowball is along its arc, and the art.
 * No game imports: this runs inside the canvas web view. Ends with the Christmas switch (XMAS_END).
 */
import type { Ctx } from './art';

/** one throw a second at most */
export const SNOW_CD_MS = 1000;
/** how far a snowball reaches (map px): about 9 tiles */
export const SNOW_RANGE = 150;
/** how long the snow stays on a head */
export const SNOW_PILE_MS = 3500;

/** A snowball in the air (map px, wall ms). `target` is who it hits: 'me', another miner's id, or null for the ground. */
export interface Snowball {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  at: number;
  dur: number;
  target: string | null;
  done: boolean;
}

/** Flight time for a throw this far: quick, so a moving miner is still where it lands. */
export const snowFlightMs = (d: number) => Math.round(Math.min(620, 240 + d * 2.2));

/** Where a snowball is: ground position and height above it (map px). `to` is where it lands now (a moving target). */
export function snowballAt(s: Snowball, wall: number, to: { x: number; y: number }) {
  const k = Math.max(0, Math.min(1, (wall - s.at) / s.dur));
  const d = Math.hypot(to.x - s.x0, to.y - s.y0);
  const h0 = 14;
  const h1 = s.target ? 16 : 0;
  const peak = 8 + d * 0.12;
  return { x: s.x0 + (to.x - s.x0) * k, y: s.y0 + (to.y - s.y0) * k, h: h0 + (h1 - h0) * k + peak * 4 * k * (1 - k), k };
}

const BALL = ['.www.', 'wwwws', 'wwwsc', 'wwscc', '.ccc.'];
const SNOW: Record<string, string> = { w: '#ffffff', c: '#a9d4f5', s: '#dceefe', d: '#86b6e0' };
const EDGE = '#3a4a78';

/** Pixel art from rows of letters, with a 1-pixel dark edge so snow reads on the snowy plaza. */
function pix(c: Ctx, rows: string[], X: number, Y: number, px: number) {
  const on = (x: number, y: number) => y >= 0 && y < rows.length && x >= 0 && x < rows[y].length && rows[y][x] !== '.';
  c.fillStyle = EDGE;
  for (let y = -1; y <= rows.length; y++)
    for (let x = -1; x <= (rows[0]?.length ?? 0); x++)
      if (!on(x, y) && (on(x - 1, y) || on(x + 1, y) || on(x, y - 1) || on(x, y + 1)))
        c.fillRect(Math.round(X + x * px), Math.round(Y + y * px), Math.ceil(px), Math.ceil(px));
  for (let y = 0; y < rows.length; y++)
    for (let x = 0; x < rows[y].length; x++) {
      const ch = rows[y][x];
      if (ch === '.') continue;
      c.fillStyle = SNOW[ch];
      c.fillRect(Math.round(X + x * px), Math.round(Y + y * px), Math.ceil(px), Math.ceil(px));
    }
}

/** The snowball and its shadow on the ground. X, Y: the ground point on screen; h: height in map px. */
export function drawSnowball(c: Ctx, X: number, Y: number, h: number, z: number) {
  c.fillStyle = 'rgba(20,30,60,0.22)';
  c.beginPath();
  c.ellipse(X, Y, 2.2 * z, 0.9 * z, 0, 0, Math.PI * 2);
  c.fill();
  pix(c, BALL, X - 2.5 * z, Y - (h + 2.5) * z, z);
}

const PILE = ['....ww....', '..wwwwws..', '.wwwwwwss.', 'wwwwwwwssc', 'dcccccccdd'];
const PILE_W = 10;
/** The snow on a miner's head. X: the miner's centre; Y: the top of the head on screen; age: ms since the hit. */
export function drawSnowPile(c: Ctx, X: number, Y: number, z: number, age: number) {
  if (age < 0 || age >= SNOW_PILE_MS) return;
  // lands with a squash, sits, then melts away (shrinks into the hair)
  const inK = Math.min(1, age / 140);
  const out = Math.max(0, (age - (SNOW_PILE_MS - 600)) / 600);
  const rows = out > 0.66 ? PILE.slice(3) : out > 0.33 ? PILE.slice(1) : PILE;
  const sq = inK < 1 ? 1.25 - 0.25 * inK : 1;
  const px = z * sq;
  pix(c, rows, X - (PILE_W / 2) * px, Y - rows.length * z, px);
}
