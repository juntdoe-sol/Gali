/**
 * The Fightclub at Christmas (game/xmas.ts): each street stage gets snow on the roofs, ropes, rails and platforms,
 * icicles, coloured string lights, a decorated tree or two in the back and gift boxes at the edges, plus falling snow.
 *
 * Purely paint: the floor plans, hitboxes, fighters and HUD are untouched. The decorations are painted once onto the
 * stage's cached picture (paintFightScene), the lights twinkle and the snow falls live (animateXmasFight), drawn
 * behind the fighters. Outside Christmas, paintFightScene is just paintStreetScene and animateXmasFight does nothing.
 */
import { ctx2d, textWidth, type Ctx } from './art';
import type { Stage } from '../game/brawl2/sim';
import { isXmas } from '../game/xmas';
import { WH, WW, WX0, WY0, type Scene } from './fightclubArt';
import { paintStreetScene } from './fightclubStreetStages';

type Px = (x: number, y: number, w: number, h: number, col: string) => void;
interface Bulb {
  x: number;
  y: number;
  c: number;
  ph: number;
}
interface Deco {
  bulbs: Bulb[];
  /** tree tops: the stars glint */
  stars: [number, number][];
}

const SNOW = '#f4f8ff';
const SNOW_HI = '#ffffff';
const SNOW_LO = '#bccfe8';
const ICE = '#cfe8ff';
const BULB_ON = ['#ff4a4a', '#46e07a', '#ffd24a', '#4ab4ff', '#ff7ad8'];
const BULB_OFF = ['#5a1a1e', '#1a4a2a', '#5a4a1a', '#1a3a5a', '#5a2a4a'];

const decos = new WeakMap<Scene, Deco>();

/**
 * The cache key for a stage's picture: the switch can flip on a moment after start (game/xmas.ts reads it from the
 * server), so the plain and the festive pictures are cached apart and the stage follows it at draw time.
 */
export const fightSceneKey = (stage: Stage) => (isXmas() ? `${stage.id}:xmas` : stage.id);

/** The stage's picture, dressed for Christmas while the patch is on. */
export function paintFightScene(stage: Stage): Scene {
  const scene = paintStreetScene(stage);
  if (isXmas()) decorate(scene, stage);
  return scene;
}

/* ---------------- painting helpers ---------------- */

const hash = (a: number, b = 0) => {
  let h = (a * 374761393 + b * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

function painter(scene: Scene) {
  const g = ctx2d(scene.cv);
  const px: Px = (x, y, w, h, col) => {
    g.fillStyle = col;
    g.fillRect(Math.round(x - WX0), Math.round(y - WY0), Math.round(w), Math.round(h));
  };
  return { g, px };
}

/** A snow cap lying on a surface whose top is at y, from x0 to x1: bumpy, rounded at the ends, icicles under it. */
function snowCap(px: Px, x0: number, x1: number, y: number, depth = 2, under = -1, seed = 0) {
  const w = x1 - x0;
  for (let x = Math.round(x0); x < x1; x++) {
    const edge = Math.min(x - x0, x1 - 1 - x);
    let h = depth + (hash(x, seed) < 0.3 ? 1 : 0) - (hash(x + 7, seed) < 0.15 ? 1 : 0);
    if (edge < 2) h = Math.min(h, edge + 1);
    if (h <= 0) continue;
    px(x, y - h, 1, h, SNOW);
    px(x, y - h, 1, 1, SNOW_HI);
    if (h > 1) px(x, y - 1, 1, 1, SNOW_LO);
  }
  // icicles hang from the underside
  if (under >= 0 && w > 8) {
    for (let x = Math.round(x0) + 2; x < x1 - 2; x += 3) {
      const r = hash(x, seed + 99);
      if (r < 0.45) continue;
      const len = 1 + Math.floor(r * 4);
      px(x, under, 1, len, ICE);
      px(x, under, 1, 1, SNOW_HI);
    }
  }
}

/** Little clumps of snow along a thin rope or rail at y. */
function clumps(px: Px, x0: number, x1: number, y: number, seed = 0) {
  for (let x = x0; x < x1; ) {
    const w = 2 + Math.floor(hash(x, seed) * 4);
    px(x, y - 1, w, 1, SNOW);
    if (w > 3) px(x + 1, y - 2, w - 2, 1, SNOW_HI);
    x += w + 2 + Math.floor(hash(x, seed + 1) * 7);
  }
}

/** A drift on a floor whose surface is at y: a white band with soft mounds. */
function drift(px: Px, x0: number, x1: number, y: number, h = 3, seed = 0) {
  for (let x = Math.round(x0); x < x1; x++) {
    const mound = Math.round((Math.sin(x / 9 + seed) + Math.sin(x / 4.3 + seed * 2)) * 1.1 + 1);
    const t = h + Math.max(0, mound);
    px(x, y - t + h, 1, t, SNOW);
    px(x, y - t + h, 1, 1, SNOW_HI);
    px(x, y + h - 1, 1, 1, SNOW_LO);
  }
}

/** A string of lights sagging from (x0, y0) to (x1, y1). Bulbs are painted unlit here and lit live. */
function lights(px: Px, d: Deco, x0: number, y0: number, x1: number, y1: number, sag: number, gap = 6) {
  const n = Math.max(2, Math.round(Math.abs(x1 - x0)));
  let k = 0;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t + Math.sin(t * Math.PI) * sag;
    px(x, y, 1, 1, '#1c2a1c');
    if (i % gap === Math.floor(gap / 2)) {
      const c = k++ % BULB_ON.length;
      px(x, y + 1, 1, 2, BULB_OFF[c]);
      d.bulbs.push({ x: Math.round(x), y: Math.round(y + 1), c, ph: Math.floor(hash(Math.round(x), Math.round(y)) * 7) });
    }
  }
}

/** A decorated pine standing on y = base: snowy tiers, baubles, a light garland and a gold star. */
function tree(px: Px, d: Deco, x: number, base: number, h: number, seed: number) {
  // the stand: a red tub with a gold band
  px(x - 7, base - 4, 15, 4, '#8a1a24');
  px(x - 7, base - 4, 15, 1, '#c8323e');
  px(x - 7, base - 2, 15, 1, '#ffc93c');
  px(x - 2, base - 8, 5, 4, '#5a3a22');
  const top = base - h;
  const fol = h - 8;
  const tiers = 4;
  const th = fol / tiers;
  const halfAt: number[] = [];
  for (let r = 0; r < fol; r++) {
    const t = Math.min(tiers - 1, Math.floor(r / th));
    const local = r - t * th;
    const half = Math.round(1 + t * 1.8 + (local / th) * (3.5 + t * 2.6));
    halfAt.push(half);
    const y = top + r;
    px(x - half, y, half * 2 + 1, 1, '#1d5a34');
    px(x - half, y, Math.max(1, Math.round(half * 0.6)), 1, '#2a7a44');
    px(x - half, y, 1, 1, '#3e9a58');
    px(x + half - 1, y, 2, 1, '#143e26');
    // snow on the upper slopes of each tier, a white fringe at its bottom edge
    if (local < th * 0.55) {
      px(x - half, y, 1, 1, SNOW);
      if (hash(r, seed) < 0.6) px(x + half, y, 1, 1, SNOW_LO);
    }
    if (local >= th - 1 || r === fol - 1) {
      for (let k = -half; k <= half; k++) if (hash(k + 50, r + seed) < 0.45 || Math.abs(k) >= half - 1) px(x + k, y, 1, 1, Math.abs(k) >= half - 1 ? SNOW_HI : SNOW);
    }
  }
  // baubles
  const balls = Math.round(h / 5);
  for (let i = 0; i < balls; i++) {
    const r = Math.floor(4 + hash(i, seed + 3) * (fol - 7));
    const half = halfAt[r] ?? 2;
    if (half < 3) continue;
    const bx = Math.round(x - half + 2 + hash(i, seed + 4) * (half * 2 - 4));
    const col = ['#e8283a', '#ffc93c', '#3a8aff', '#f4f0ff'][i % 4];
    px(bx, top + r, 2, 2, col);
    px(bx, top + r, 1, 1, '#ffffff');
  }
  // a garland of lights winding down
  for (let t = 1; t < tiers; t++) {
    const r0 = Math.round(t * th - th * 0.75);
    const r1 = Math.round(t * th + th * 0.1);
    const dir = t % 2 ? 1 : -1;
    const n = 4 + t;
    for (let i = 0; i <= n; i++) {
      const r = Math.round(r0 + ((r1 - r0) * i) / n);
      const half = halfAt[Math.min(fol - 1, r)] ?? 2;
      const bx = Math.round(x + dir * (-half + 1 + ((half * 2 - 2) * i) / n));
      const c = (i + t) % BULB_ON.length;
      px(bx, top + r, 1, 1, BULB_OFF[c]);
      d.bulbs.push({ x: bx, y: top + r, c, ph: (i * 3 + t) % 7 });
    }
  }
  // the star
  const sy = top - 3;
  px(x - 1, sy - 1, 3, 3, '#ffc93c');
  px(x, sy - 3, 1, 7, '#ffc93c');
  px(x - 3, sy, 7, 1, '#ffc93c');
  px(x, sy, 1, 1, '#fff6c8');
  d.stars.push([x, sy]);
}

/** A wrapped present with a ribbon and a bow, standing on y = base. */
function gift(px: Px, x: number, base: number, w: number, h: number, box: string, dark: string, ribbon: string, snow = true) {
  const y = base - h;
  px(x, y, w, h, box);
  px(x + w - 2, y, 2, h, dark);
  px(x, y + h - 1, w, 1, dark);
  px(x, y, w, 1, 'rgba(255,255,255,0.35)');
  const rx = x + Math.floor(w / 2) - 1;
  px(rx, y, 2, h, ribbon);
  px(x, y + Math.floor(h / 2) - 1, w, 2, ribbon);
  // the bow
  px(rx - 3, y - 2, 3, 2, ribbon);
  px(rx + 2, y - 2, 3, 2, ribbon);
  px(rx, y - 1, 2, 1, ribbon);
  if (snow) for (let k = 0; k < w; k++) if (hash(k, x) < 0.5 && (k < rx - x - 3 || k > rx - x + 4)) px(x + k, y - 1, 1, 1, SNOW);
}

const GIFTS: [string, string, string][] = [
  ['#c8202e', '#8a1420', '#ffd24a'],
  ['#1f8a4a', '#145a30', '#f4f0ff'],
  ['#2a5ad8', '#1a3a8a', '#ff4a4a'],
  ['#ffc93c', '#b8861a', '#c8202e'],
  ['#f4f0ff', '#b8b4c8', '#1f8a4a'],
];

/** A cluster of 2-3 presents from x, growing right (dir 1) or left (dir -1). */
function gifts(px: Px, x: number, base: number, dir: 1 | -1, seed: number) {
  const sizes: [number, number][] = [[12, 9], [8, 11], [10, 6]];
  let cx = x;
  for (let i = 0; i < 3; i++) {
    const [w, h] = sizes[(i + seed) % 3];
    const [a, b, r] = GIFTS[(i + seed * 2) % GIFTS.length];
    gift(px, dir > 0 ? cx : cx - w, base, w, h, a, b, r);
    cx += dir * (w + 1);
  }
}

/** A wreath hung on a wall, centred at (x, y). */
function wreath(px: Px, x: number, y: number, r: number) {
  for (let a = 0; a < 40; a++) {
    const t = (a / 40) * Math.PI * 2;
    const wx = x + Math.cos(t) * r;
    const wy = y + Math.sin(t) * r;
    px(wx - 1, wy - 1, 3, 3, a % 3 ? '#1d5a34' : '#2a7a44');
    if (a % 5 === 0) px(wx, wy, 1, 1, '#e8283a');
  }
  px(x - 3, y + r - 2, 2, 3, '#e8283a');
  px(x + 2, y + r - 2, 2, 3, '#e8283a');
  px(x - 1, y + r - 1, 3, 2, '#c8202e');
  px(x - 2, y + r + 1, 1, 4, '#c8202e');
  px(x + 2, y + r + 1, 1, 4, '#c8202e');
}

/** Phone lights of the crowd hidden behind a new prop stop flashing through it. */
function hideCrowd(scene: Scene, x0: number, x1: number, y0: number, y1: number) {
  scene.crowd = scene.crowd.filter(([x, y]) => x < x0 || x > x1 || y < y0 || y > y1);
}

/** Snow on top of every building edge of a colour (the rooftop's skylines): found by reading the painted picture. */
function snowOnColour(scene: Scene, px: Px, rgb: [number, number, number], col: string) {
  const g = ctx2d(scene.cv);
  const img = g.getImageData(0, 0, WW, WH).data;
  const is = (x: number, y: number) => {
    const i = (y * WW + x) * 4;
    return img[i] === rgb[0] && img[i + 1] === rgb[1] && img[i + 2] === rgb[2];
  };
  for (let x = 0; x < WW; x++) {
    for (let y = 1; y < WH - 2; y++) {
      if (is(x, y) && !is(x, y - 1)) {
        px(x + WX0, y + WY0, 1, hash(x, 5) < 0.3 ? 2 : 1, col);
        break;
      }
    }
  }
}

/* ---------------- the three stages ---------------- */

function decorate(scene: Scene, stage: Stage) {
  const { px } = painter(scene);
  const d: Deco = { bulbs: [], stars: [] };
  if (stage.id === 'grotto') rooftop(scene, px, d);
  else if (stage.id === 'refinery') chopShop(scene, px, d);
  else cage(scene, px, d);
  decos.set(scene, d);
}

function cage(scene: Scene, px: Px, d: Deco) {
  // the roof truss and the windows' sills, snow piled in the panes
  snowCap(px, WX0, WX0 + WW, -104, 2, -98, 1);
  for (const wx of [-80, 20, 400, 500]) {
    snowCap(px, wx - 3, wx + 53, 4, 2, 4, wx);
    for (let x = wx; x < wx + 50; x++) {
      const pane = (x - wx) % 10;
      const hgt = Math.max(0, 2 - Math.abs(pane - 5) / 2.5) + 1;
      px(x, 2 - hgt, 1, hgt, 'rgba(244,248,255,0.85)');
    }
  }
  // the neon sign box
  const sw = textWidth('FIGHTCLUB') * 3 + 24;
  snowCap(px, 240 - sw / 2, 240 + sw / 2, -50, 2, -50 + 46, 2);
  // lights along the truss and over the cage
  for (let x = WX0; x < WX0 + WW; x += 68) lights(px, d, x, -97, x + 68, -97, 10);
  for (let x = 60; x < 420; x += 60) lights(px, d, x + 1, 71, x + 61, 71, 9, 5);
  // snow on the cage rail and post tops
  snowCap(px, 60, 423, 68, 2, -1, 3);
  for (let x = 60; x <= 420; x += 60) snowCap(px, x - 1, x + 4, 64, 2);
  // trees in the back corners, behind the ring, presents round them
  hideCrowd(scene, 64, 104, 108, 200);
  hideCrowd(scene, 376, 416, 108, 200);
  tree(px, d, 84, 194, 78, 1);
  tree(px, d, 396, 194, 78, 2);
  // barricades and the floor
  for (const [x0, x1] of [[-100, 100], [380, 580]]) snowCap(px, x0, x1, 170, 2, 182, x0);
  drift(px, WX0, 110, 183, 3, 1);
  drift(px, 370, WX0 + WW, 183, 3, 2);
  gifts(px, 58, 198, -1, 0);
  gifts(px, 96, 198, 1, 1);
  gifts(px, 372, 198, 1, 2);
  gifts(px, 418, 198, 1, 3);
  gifts(px, -60, 198, 1, 4);
  gifts(px, 520, 198, 1, 0);
  // the ring: post tops, snow on the ropes, a little drifted onto the mat's corners
  const main = { x0: 110, x1: 370, y: 196 };
  for (const x of [main.x0 + 2, main.x1 - 6]) snowCap(px, x - 1, x + 5, main.y - 24, 2);
  for (const [k, ry] of [main.y - 20, main.y - 13, main.y - 6].entries()) clumps(px, main.x0 + 8, main.x1 - 8, ry, k);
  snowCap(px, main.x0, main.x0 + 26, main.y, 1, -1, 7);
  snowCap(px, main.x1 - 26, main.x1, main.y, 1, -1, 8);
  // the scaffold planks
  for (const p of [{ x0: 140, x1: 214, y: 150 }, { x0: 266, x1: 340, y: 150 }]) snowCap(px, p.x0, p.x1, p.y, 2, p.y + 5, p.x0);
  // wreaths on the two inner windows
  wreath(px, 45, -36, 10);
  wreath(px, 425, -36, 10);
}

function rooftop(scene: Scene, px: Px, d: Deco) {
  // snow on the far and the near skylines (read off the picture), then the billboard
  snowOnColour(scene, px, [0x1c, 0x16, 0x28], '#7a7a96');
  snowOnColour(scene, px, [0x12, 0x0e, 0x1a], '#a8b0c8');
  snowCap(px, -80, 30, -10, 2, 30, 4);
  // the neighbouring roofs, with a tree and presents each
  hideCrowd(scene, 36, 76, 70, 150);
  hideCrowd(scene, 404, 444, 70, 150);
  tree(px, d, 56, 147, 66, 3);
  tree(px, d, 424, 147, 66, 4);
  for (const [x0, x1] of [[-100, 70], [410, 580]]) snowCap(px, x0, x1, 147, 3, 150, x0);
  gifts(px, 46, 147, -1, 1);
  gifts(px, 436, 147, 1, 3);
  // our roof: snow on the slab, icicles off its edge, lights along the parapet
  const main = { x0: 126, x1: 354, y: 200 };
  snowCap(px, main.x0, main.x1, main.y, 2, main.y + 7, 5);
  for (let x = main.x0; x < main.x1; x += 38) lights(px, d, x + 1, main.y + 8, x + 38, main.y + 8, 5, 5);
  for (const wx of [146, 196, 270, 320]) for (let wy = main.y + 24; wy < 400; wy += 34) snowCap(px, wx - 1, wx + 15, wy + 17, 1);
  // the water tank: lid, hoops
  const tk = { x0: 200, x1: 280, y: 132 };
  snowCap(px, tk.x0, tk.x1, tk.y, 3, tk.y + 3, 6);
  for (const hy of [tk.y + 10, tk.y + 24, tk.y + 38]) {
    clumps(px, tk.x0 + 3, tk.x1 - 3, hy, hy);
    lights(px, d, tk.x0 + 3, hy + 2, tk.x1 - 3, hy + 2, 2, 7);
  }
  // the catwalks and their railings
  for (const p of [{ x0: 92, x1: 150, y: 166 }, { x0: 330, x1: 388, y: 166 }]) {
    snowCap(px, p.x0, p.x1 + 1, p.y - 8, 1);
    snowCap(px, p.x0, p.x1, p.y, 2, p.y + 4, p.x0);
  }
}

function chopShop(scene: Scene, px: Px, d: Deco) {
  // garlands of lights under the roof, between the fluorescent strips
  for (let x = WX0; x < WX0 + WW; x += 60) lights(px, d, x, -103, x + 60, -103, 12);
  // snow blown in: on the pegboard, the banner, the tyres, the lowrider, the tool chests
  snowCap(px, -90, 30, -60, 2, -60 + 70, 9);
  snowCap(px, 48, 118, -66, 1);
  wreath(px, 334, -24, 11);
  snowCap(px, 470, 523, 88, 2);
  const car = { x: 130, y: 40 };
  snowCap(px, car.x + 40, car.x + 160, car.y - 14, 3, -1, 2);
  snowCap(px, car.x + 10, car.x + 40, car.y, 2);
  snowCap(px, car.x + 160, car.x + 210, car.y, 2);
  for (const x of [-60, 20, 420, 500]) snowCap(px, x, x + 36, 150, 2, 152, x);
  // the trees and presents on the shop floor, between the crowd and the runway
  hideCrowd(scene, 54, 96, 108, 200);
  hideCrowd(scene, 384, 426, 108, 200);
  drift(px, WX0, 96, 186, 3, 3);
  drift(px, 384, WX0 + WW, 186, 3, 4);
  tree(px, d, 74, 194, 76, 5);
  tree(px, d, 406, 194, 76, 6);
  gifts(px, 56, 197, -1, 2);
  gifts(px, 424, 197, 1, 4);
  gifts(px, -40, 197, 1, 1);
  gifts(px, 530, 197, 1, 3);
  // the runway, the shelving tops and the hoist
  const main = { x0: 96, x1: 384, y: 204 };
  snowCap(px, main.x0, main.x1, main.y, 2, main.y + 10, 7);
  for (const p of [{ x0: 120, x1: 182, y: 158 }, { x0: 298, x1: 360, y: 158 }]) snowCap(px, p.x0, p.x1, p.y, 2, p.y + 4, p.x0);
  snowCap(px, 209, 271, 140, 2, 146, 8);
  for (let x = 120; x < 182; x += 31) lights(px, d, x, 163, x + 31, 163, 3, 5);
  for (let x = 298; x < 360; x += 31) lights(px, d, x, 163, x + 31, 163, 3, 5);
}

/* ---------------- live: twinkling lights, glinting stars, falling snow ---------------- */

const FLAKES = 220;

/** Draw the Christmas motion over the stage picture (call right after it, before the fighters). */
export function animateXmasFight(c: Ctx, scene: Scene, now: number, sx: (x: number) => number, sy: (y: number) => number, Z: number) {
  const d = decos.get(scene);
  if (!d) return;
  const W = c.canvas.width;
  const H = c.canvas.height;
  // lights: chase in steps, a soft glow round the lit ones
  const step = Math.floor(now / 420);
  for (const b of d.bulbs) {
    if ((step + b.ph) % 5 === 0) continue;
    const X = sx(b.x);
    const Y = sy(b.y);
    if (X < -10 || Y < -10 || X > W + 10 || Y > H + 10) continue;
    c.globalAlpha = 0.22;
    c.fillStyle = BULB_ON[b.c];
    c.fillRect(X - Z, Y - Z, 3 * Z, 4 * Z);
    c.globalAlpha = 1;
    c.fillRect(X, Y, Z, 2 * Z);
  }
  // the stars on the trees glint now and then
  for (const [x, y] of d.stars) {
    const t = ((now / 1600 + x * 0.013) % 1) * 4;
    if (t > 1) continue;
    const a = Math.sin(t * Math.PI);
    c.globalAlpha = 0.85 * a;
    c.fillStyle = '#fff6c8';
    const r = Math.round(2 + 3 * a);
    c.fillRect(sx(x), sy(y - r), Z, (r * 2 + 1) * Z);
    c.fillRect(sx(x - r), sy(y), (r * 2 + 1) * Z, Z);
    c.globalAlpha = 1;
  }
  // falling snow over the whole picture: big near flakes fall faster than small far ones
  const s = now / 1000;
  for (let i = 0; i < FLAKES; i++) {
    const near = i % 3 === 0;
    const speed = near ? 22 + hash(i, 1) * 10 : 9 + hash(i, 1) * 8;
    const y = WY0 + ((hash(i, 2) * WH + s * speed) % WH);
    const x = WX0 + ((hash(i, 3) * WW + Math.sin(s * (0.6 + hash(i, 4)) + i) * 6 + s * 3) % WW);
    const X = Math.round(sx(x));
    const Y = Math.round(sy(y));
    if (X < -4 || Y < -4 || X > W || Y > H) continue;
    const size = near ? 2 : 1;
    c.globalAlpha = near ? 0.9 : 0.55;
    c.fillStyle = '#ffffff';
    c.fillRect(X, Y, size * Z, size * Z);
  }
  c.globalAlpha = 1;
}
