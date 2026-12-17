/**
 * Christmas in the worlds, painted in code in the game's own pixel style: falling snow in a few parallax layers,
 * a big decorated tree with twinkling lights and a star, wrapped gifts, candy canes, a wreath, strings of coloured
 * lights on the buildings, snow on the roofs and the trees, and a light dusting of snow on the ground.
 *
 * Nothing here decides when it is Christmas: the lobby and the island ask game/xmas.ts (isXmas) and only then call
 * in. Every painted thing is drawn once into a small canvas and cached; a frame only moves snow and blinks bulbs,
 * and allocates nothing.
 */
import { ctx2d, makeCanvas, rect, sprite, type Ctx } from './art';
import { GRASS, HALL, LT, PAVILIONS, PLAZA, ROAD, SAND } from '../game/lobbyMap';

type Light = { x: number; y: number; r: number; c: string; k: number };
type G = CanvasRenderingContext2D | Ctx;

/** bulb colours, lit and resting */
const BULB = ['#ff4a4a', '#ffd24a', '#4ad8ff', '#7cff6b', '#ff7ad8', '#fff6dc'];
const BULB_DIM = ['#8a2a2a', '#8a7228', '#2a6a86', '#3f7f3a', '#8a3f74', '#9a9384'];
const SNOW = '#f4fbff';
const SNOW_SHADE = '#cfe0f0';

/** a tiny fixed noise, so every phone paints the same snow */
const noise = (x: number, y: number) => {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/* ------------------------------------------------------------------ falling snow */

/** far, middle and near flakes: share of the flakes, size in art px, fall speed (art px a second), sway, parallax, alpha */
const LAYERS = [
  { share: 0.45, size: 1, fall: 9, sway: 2, par: 0.75, a: 0.5 },
  { share: 0.35, size: 1, fall: 15, sway: 3, par: 1.0, a: 0.85 },
  { share: 0.2, size: 2, fall: 24, sway: 4, par: 1.25, a: 1 },
];
/** flakes live in a big wrapped box of art px, folded onto the screen when drawn */
const SPACE = 4096;
const wrap = (v: number, n: number) => ((v % n) + n) % n;

/**
 * Falling snow over a world, in screen pixels. A fixed pool of flakes (no allocation after the constructor);
 * how many are drawn follows the size of the screen and the device's quality, capped at the pool.
 */
export class Snow {
  private readonly max: number;
  private readonly x: Float32Array;
  private readonly y: Float32Array;
  private readonly ph: Float32Array;
  private readonly from: number[] = [];
  private readonly to: number[] = [];
  private t = 0;

  constructor(max = 220) {
    this.max = max;
    this.x = new Float32Array(max);
    this.y = new Float32Array(max);
    this.ph = new Float32Array(max);
    for (let i = 0; i < max; i++) {
      this.x[i] = Math.random() * SPACE;
      this.y[i] = Math.random() * SPACE;
      this.ph[i] = Math.random() * 6.283;
    }
    let at = 0;
    LAYERS.forEach((l, k) => {
      this.from.push(at);
      at = k === LAYERS.length - 1 ? max : at + Math.round(max * l.share);
      this.to.push(at);
    });
  }

  /** `wind` is the sky's (0.25 calm to about 1.4 stormy) */
  update(dt: number, wind: number) {
    this.t += dt;
    for (let k = 0; k < LAYERS.length; k++) {
      const L = LAYERS[k];
      const dy = L.fall * dt;
      const dx = (wind - 0.3) * 6 * L.par * dt;
      for (let i = this.from[k]; i < this.to[k]; i++) {
        this.y[i] = wrap(this.y[i] + dy, SPACE);
        this.x[i] = wrap(this.x[i] + dx, SPACE);
      }
    }
  }

  /**
   * Draw over a W x H canvas (device px). `px` is device px per art px; (offX, offY) is where the world's origin
   * sits on screen (device px), so near flakes slide a little faster than the ground and far ones slower.
   * `quality` 0 (a struggling phone) thins the snow out; `night` dims it a little.
   */
  draw(c: Ctx, W: number, H: number, px: number, offX: number, offY: number, quality: number, night: number) {
    const p = Math.max(1, px);
    const wa = W / p;
    const ha = H / p;
    if (wa < 1 || ha < 1) return;
    // about one flake per 900 art px of screen; a small or slow screen gets fewer
    let frac = Math.min(1, (wa * ha) / 900 / this.max);
    if (!quality) frac *= 0.45;
    if (W * H < 500_000) frac *= 0.8;
    const ox = offX / p;
    const oy = offY / p;
    const t = this.t;
    c.fillStyle = SNOW;
    for (let k = 0; k < LAYERS.length; k++) {
      const L = LAYERS[k];
      const n = this.from[k] + Math.round((this.to[k] - this.from[k]) * frac);
      c.globalAlpha = L.a * (1 - night * 0.25);
      const s = Math.max(1, Math.round(L.size * p));
      const u = Math.max(1, Math.round(p));
      for (let i = this.from[k]; i < n; i++) {
        const X = Math.round(wrap(this.x[i] + ox * L.par + Math.sin(t * 0.9 + this.ph[i]) * L.sway, wa) * p);
        const Y = Math.round(wrap(this.y[i] + oy * L.par, ha) * p);
        if (L.size > 1) {
          // a near flake: a little plus
          c.fillRect(X - u, Y, s + u, u);
          c.fillRect(X, Y - u, u, s + u);
        } else c.fillRect(X, Y, s, s);
      }
    }
    c.globalAlpha = 1;
  }
}

/* ------------------------------------------------------------------ snow on sprites */

const snowyCache = new Map<string, HTMLCanvasElement | null>();
/**
 * An atlas sprite with snow on it: every pixel whose top is open sky gets a white cap, and the pixel under that a
 * paler one, broken up a little so it reads as settled snow, not an outline. Cached per sprite.
 */
export function snowySprite(name: string): HTMLCanvasElement | null {
  if (snowyCache.has(name)) return snowyCache.get(name)!;
  const src = sprite(name);
  if (!src) return null;
  const w = src.width;
  const h = src.height;
  const cv = makeCanvas(w, h);
  const g = ctx2d(cv);
  g.drawImage(src, 0, 0);
  let data: ImageData;
  try {
    data = g.getImageData(0, 0, w, h);
  } catch {
    snowyCache.set(name, src);
    return src;
  }
  const a = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : data.data[(y * w + x) * 4 + 3]);
  g.fillStyle = SNOW;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (a(x, y) < 128 || a(x, y - 1) >= 128) continue;
      // the very bottom rows are the trunk or the base: leave them bare
      if (y > h - 4) continue;
      if (noise(x * 7 + w, y * 13 + h) < 0.82) g.fillRect(x, y, 1, 1);
      if (a(x, y + 1) >= 128 && noise(x * 3 + 1, y * 5 + 2) < 0.45) {
        g.fillStyle = SNOW_SHADE;
        g.fillRect(x, y + 1, 1, 1);
        g.fillStyle = SNOW;
      }
    }
  snowyCache.set(name, cv);
  return cv;
}

/** Draw an atlas sprite with snow on it, anchored like art.draw. Falls back to nothing if the sprite is missing. */
export function drawSnowy(c: Ctx, name: string, x: number, y: number, s: number) {
  const cv = snowySprite(name);
  const r = rect(name);
  if (!cv || !r) return;
  c.drawImage(cv, 0, 0, cv.width, cv.height, Math.round(x - r[4] * s), Math.round(y - r[5] * s), Math.round(cv.width * s), Math.round(cv.height * s));
}

/* ------------------------------------------------------------------ the big tree */

export const TREE_W = 50;
export const TREE_H = 82;
/** the tiers of branches, top to bottom: first row, last row, half width at the bottom */
const TIERS: [number, number, number][] = [
  [10, 26, 10],
  [19, 40, 15],
  [31, 54, 19],
  [43, 70, 24],
];
const TREE_CX = 25;
let treeBody: HTMLCanvasElement | null = null;
/** where the bulbs hang, in tree px, and the colour each starts on */
const treeBulbs: { x: number; y: number; c: number }[] = [];

const tierAt = (x: number, y: number): number => {
  for (let k = 0; k < TIERS.length; k++) {
    const [t, b, hw] = TIERS[k];
    if (y < t || y > b) continue;
    const half = 1 + (hw - 1) * ((y - t) / (b - t));
    // a ragged bottom edge: little points of branches
    const dx = Math.abs(x + 0.5 - TREE_CX);
    if (y >= b - 1 && (Math.floor(x / 3) + k) % 2 === 0 && dx < half - 1) continue;
    if (dx <= half) return k;
  }
  return -1;
};

function paintTree(): HTMLCanvasElement {
  const cv = makeCanvas(TREE_W, TREE_H);
  const g = ctx2d(cv);
  const P = (x: number, y: number, w: number, h: number, col: string) => {
    g.fillStyle = col;
    g.fillRect(x, y, w, h);
  };
  // the tub it stands in, and the trunk
  P(TREE_CX - 3, 68, 6, 6, '#6b4226');
  P(TREE_CX + 1, 68, 2, 6, '#4a2c18');
  P(TREE_CX - 8, 73, 16, 8, '#c0392b');
  P(TREE_CX - 8, 73, 16, 2, '#ffd24a');
  P(TREE_CX - 8, 75, 16, 1, '#b8860b');
  P(TREE_CX + 4, 75, 4, 6, '#93291f');
  P(TREE_CX - 7, 81, 14, 1, '#6e1c15');
  P(TREE_CX - 6, 76, 1, 4, '#e0574a');
  // the branches, pixel by pixel: lit from the top left, a shadow under each tier, snow on every upward edge
  const shade = ['#2f8f4e', '#2a7f45', '#21703c', '#1a5c31'];
  for (let y = 0; y < TREE_H; y++)
    for (let x = 0; x < TREE_W; x++) {
      const k = tierAt(x, y);
      if (k < 0) continue;
      const up1 = tierAt(x, y - 1);
      const up2 = tierAt(x, y - 2);
      const rel = (x + 0.5 - TREE_CX) / (TIERS[k][2] + 1);
      let col = rel < -0.35 ? '#3fa35c' : rel < 0.15 ? shade[0] : rel < 0.55 ? shade[1] : shade[3];
      if (noise(x, y) < 0.18) col = rel < 0 ? '#4bb366' : shade[2];
      if ((up1 >= 0 && up1 !== k) || (up2 >= 0 && up2 !== k && up2 < k)) col = '#12432a'; // under the tier above
      if (up1 < 0) col = noise(x * 3, y) < 0.85 ? SNOW : SNOW_SHADE; // snow on top
      else if (up2 < 0 && noise(x, y * 7) < 0.5) col = SNOW_SHADE;
      P(x, y, 1, 1, col);
    }
  // a gold garland looping down each tier
  for (let k = 1; k < TIERS.length; k++) {
    const [t, b] = TIERS[k];
    for (let x = 0; x < TREE_W; x++) {
      const y = Math.round(t + (b - t) * 0.55 + (x - TREE_CX) * 0.32 + Math.sin(x * 0.5) * 0.8);
      if (tierAt(x, y) !== k || tierAt(x, y - 1) < 0) continue;
      P(x, y, 1, 1, x % 2 ? '#ffd24a' : '#fff1a0');
    }
  }
  // baubles: red, gold, blue and white, each with a shine
  const BALL = ['#e8383d', '#ffc83a', '#3a8cff', '#f4f4f4', '#b05cff'];
  const taken: [number, number][] = [];
  for (let i = 0; i < 400 && taken.length < 16; i++) {
    const x = Math.floor(noise(i, 3) * TREE_W);
    const y = 14 + Math.floor(noise(i, 9) * 54);
    const k = tierAt(x, y);
    if (k < 0 || tierAt(x + 1, y) !== k || tierAt(x, y + 1) !== k || tierAt(x + 1, y + 1) !== k || tierAt(x, y - 2) < 0) continue;
    if (taken.some(([bx, by]) => Math.abs(bx - x) < 5 && Math.abs(by - y) < 5)) continue;
    P(x, y, 2, 2, BALL[taken.length % BALL.length]);
    P(x, y, 1, 1, '#ffffff');
    P(x + 1, y + 1, 1, 1, 'rgba(0,0,0,0.3)');
    taken.push([x, y]);
  }
  // bulbs: scattered over the tree, clear of the baubles; drawn live so they twinkle
  treeBulbs.length = 0;
  for (let i = 0; i < 600 && treeBulbs.length < 26; i++) {
    const x = Math.floor(noise(i + 777, 5) * TREE_W);
    const y = 12 + Math.floor(noise(i + 777, 11) * 58);
    if (tierAt(x, y) < 0 || tierAt(x, y - 1) < 0) continue;
    if (taken.some(([bx, by]) => Math.abs(bx - x) < 3 && Math.abs(by - y) < 3)) continue;
    taken.push([x, y]);
    treeBulbs.push({ x, y, c: treeBulbs.length % BULB.length });
  }
  // the star on top
  const STAR = ['.....o.....', '....oyo....', '....oyo....', 'oooooWooooo', '.oyyyWyyyo.', '..oyWWWyo..', '...oyWyo...', '..oyyoyyo..', '.oyo...oyo.', '.o.......o.'];
  STAR.forEach((row, ry) =>
    [...row].forEach((ch, rx) => {
      if (ch === '.') return;
      P(TREE_CX - 5 + rx, ry, 1, 1, ch === 'W' ? '#fffbe0' : ch === 'y' ? '#ffd24a' : '#c98a12');
    }),
  );
  return cv;
}

/**
 * The big Christmas tree, its tub's base centre at (X, Y), `z` screen px per art px. The bulbs twinkle and the star
 * glints; at night they light the ground through `lights` (screen px times `dpr`). `alpha` fades it when someone
 * walks behind it.
 */
export function drawXmasTree(c: Ctx, X: number, Y: number, z: number, now: number, lights: Light[] | null, dpr: number, alpha = 1) {
  treeBody ??= paintTree();
  const x0 = Math.round((X - TREE_CX * z) * dpr) / dpr;
  const y0 = Math.round((Y - TREE_H * z) * dpr) / dpr;
  if (alpha !== 1) c.globalAlpha = alpha;
  c.drawImage(treeBody, 0, 0, TREE_W, TREE_H, x0, y0, TREE_W * z, TREE_H * z);
  // bulbs: each blinks on its own beat and steps through the colours
  const step = Math.floor(now / 900);
  const q = Math.max(1, z);
  for (let i = 0; i < treeBulbs.length; i++) {
    const b = treeBulbs[i];
    const on = Math.sin(now / 260 + i * 2.17) > -0.35;
    const ci = (b.c + step) % BULB.length;
    if (on) {
      c.fillStyle = BULB[ci];
      c.globalAlpha = 0.35 * alpha;
      c.fillRect(x0 + (b.x - 1) * z, y0 + (b.y - 1) * z, 3 * q, 3 * q);
      c.globalAlpha = alpha;
    } else c.fillStyle = BULB_DIM[ci];
    c.fillRect(x0 + b.x * z, y0 + b.y * z, q, q);
  }
  // the star's glint: four little rays that grow and shrink
  const gl = (Math.sin(now / 350) + 1) / 2;
  const r = Math.round(1 + gl * 3);
  const sx = x0 + TREE_CX * z;
  const sy = y0 + 4 * z;
  c.fillStyle = '#fffbe0';
  c.globalAlpha = (0.5 + gl * 0.5) * alpha;
  c.fillRect(sx - (6 + r) * z, sy, r * z, q);
  c.fillRect(sx + 7 * z, sy, r * z, q);
  c.fillRect(sx, sy - (4 + r) * z, q, r * z);
  c.globalAlpha = 1;
  if (lights) {
    lights.push({ x: sx * dpr, y: sy * dpr, r: 40 * z * dpr, c: '#ffe08a', k: 0.8 + gl * 0.2 });
    lights.push({ x: (x0 + TREE_CX * z) * dpr, y: (y0 + 52 * z) * dpr, r: 70 * z * dpr, c: BULB[step % 3], k: 0.85 });
  }
}

/** how far the tree's branches reach either side of its trunk, and how tall it is (art px), for fading it */
export const TREE_REACH = 24;

/* ------------------------------------------------------------------ gifts, candy canes, a wreath */

/** box colour, its shade, ribbon colour, width, height */
const GIFTS: [string, string, string, number, number][] = [
  ['#d8383a', '#a02428', '#ffd24a', 11, 9],
  ['#2f9a4e', '#1f6b35', '#f4f4f4', 9, 8],
  ['#3a7cff', '#2556b8', '#e8e8f0', 12, 10],
  ['#ffc83a', '#c9921e', '#d8383a', 8, 7],
  ['#a35cff', '#7038c0', '#ffd24a', 10, 8],
  ['#f4f4f4', '#c8ccd8', '#e8383d', 9, 9],
];
const giftCache: (HTMLCanvasElement | null)[] = [];
function paintGift(v: number): HTMLCanvasElement {
  const [box, dark, rib, w, h] = GIFTS[v % GIFTS.length];
  const cv = makeCanvas(w + 2, h + 4);
  const g = ctx2d(cv);
  const P = (x: number, y: number, ww: number, hh: number, col: string) => {
    g.fillStyle = col;
    g.fillRect(x, y, ww, hh);
  };
  const y0 = 4;
  P(1, y0, w, h, box);
  P(w - 1, y0, 2, h, dark); // the shaded side
  P(1, y0, w, 2, box);
  P(1, y0 + 2, w + 1, 1, dark); // under the lid
  P(0, y0, w + 2, 2, box);
  P(0, y0, w + 2, 1, '#ffffff55');
  const mx = Math.floor(w / 2);
  P(mx, y0, 2, h, rib);
  P(1, y0 + Math.floor(h / 2) + 1, w, 1, rib);
  // the bow
  P(mx - 2, y0 - 2, 2, 2, rib);
  P(mx + 2, y0 - 2, 2, 2, rib);
  P(mx, y0 - 1, 2, 1, rib);
  P(mx - 1, y0 - 3, 1, 1, rib);
  P(mx + 3, y0 - 3, 1, 1, rib);
  return cv;
}
/** A wrapped gift standing at (X, Y), its base centre. `v` picks the paper. */
export function drawGift(c: Ctx, v: number, X: number, Y: number, z: number) {
  const i = v % GIFTS.length;
  const cv = (giftCache[i] ??= paintGift(i));
  c.drawImage(cv, 0, 0, cv.width, cv.height, Math.round(X - (cv.width / 2) * z), Math.round(Y - cv.height * z), cv.width * z, cv.height * z);
}

const CANE = ['.xxxx.', 'xx..xx', 'x....x', 'x....x', '.....x', '.....x', '.....x', '.....x', '.....x', '.....x', '.....x', '.....x', '.....x', '.....x', '.....x', '.....x'];
let caneCv: HTMLCanvasElement | null = null;
function paintCane(): HTMLCanvasElement {
  const cv = makeCanvas(CANE[0].length + 1, CANE.length + 1);
  const g = ctx2d(cv);
  CANE.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      if (ch === '.') return;
      g.fillStyle = Math.floor((y + (x < 3 ? 0 : x)) / 2) % 2 ? '#f4f4f4' : '#e2232b';
      g.fillRect(x, y, 1, 1);
      if (x === 5) {
        g.fillStyle = 'rgba(0,0,0,0.25)';
        g.fillRect(x + 1, y, 1, 1);
      }
    }),
  );
  g.fillStyle = 'rgba(0,0,0,0.3)';
  g.fillRect(3, CANE.length, 4, 1);
  return cv;
}
/** A big candy cane stuck in the ground at (X, Y). `flip` turns the hook the other way. */
export function drawCandyCane(c: Ctx, X: number, Y: number, z: number, flip = false) {
  caneCv ??= paintCane();
  const w = caneCv.width;
  const h = caneCv.height;
  const x = Math.round(X - (w - 2) * z);
  const y = Math.round(Y - h * z);
  if (flip) {
    c.save();
    c.translate(Math.round(X - 2 * z) + (w - 2) * z, y);
    c.scale(-1, 1);
    c.drawImage(caneCv, 0, 0, w, h, 0, 0, w * z, h * z);
    c.restore();
  } else c.drawImage(caneCv, 0, 0, w, h, x, y, w * z, h * z);
}

/** A holly wreath with berries and a red bow, centre (cx, cy), painted straight into a canvas (art px). */
export function paintWreath(g: G, cx: number, cy: number) {
  for (let y = -7; y <= 7; y++)
    for (let x = -7; x <= 7; x++) {
      const d = Math.hypot(x, y);
      if (d < 3.3 || d > 6.8) continue;
      const n = noise(x + 40, y + 40);
      g.fillStyle = d > 6 || y > 3 ? '#1a5c31' : n < 0.3 ? '#3fa35c' : '#2a7f45';
      g.fillRect(cx + x, cy + y, 1, 1);
    }
  g.fillStyle = '#e8383d';
  for (const [x, y] of [[-4, -4], [4, -3], [-6, 1], [5, 3], [0, -6], [-3, 5]] as const) g.fillRect(cx + x, cy + y, 1, 1);
  // the bow
  g.fillStyle = '#d8283a';
  g.fillRect(cx - 3, cy + 5, 2, 2);
  g.fillRect(cx + 1, cy + 5, 2, 2);
  g.fillRect(cx - 1, cy + 6, 2, 1);
  g.fillRect(cx - 2, cy + 7, 1, 2);
  g.fillRect(cx + 1, cy + 7, 1, 2);
}

/* ------------------------------------------------------------------ strings of lights */

/**
 * A string of lights hung between two points (art px), sagging in the middle. The wire is painted once (into the
 * ground for a roof edge, or into its own little canvas for one strung through the air); the bulbs blink live.
 */
export class LightString {
  readonly bulbs: Float32Array;
  readonly x0: number;
  readonly y0: number;
  readonly w: number;
  readonly h: number;
  private wire: HTMLCanvasElement | null = null;
  constructor(
    readonly pts: [number, number][],
    readonly sag: number,
    readonly gap = 7,
    private readonly seed = 0,
  ) {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    this.x0 = Math.min(...xs) - 2;
    this.y0 = Math.min(...ys) - 2;
    this.w = Math.max(...xs) - this.x0 + 4;
    this.h = Math.max(...ys) + sag - this.y0 + 6;
    const out: number[] = [];
    for (let s = 0; s < pts.length - 1; s++) {
      const [ax, ay] = pts[s];
      const [bx, by] = pts[s + 1];
      const len = Math.hypot(bx - ax, by - ay);
      for (let d = gap / 2; d < len; d += gap) {
        const t = d / len;
        out.push(Math.round(ax + (bx - ax) * t), Math.round(ay + (by - ay) * t + Math.sin(t * Math.PI) * sag) + 1);
      }
    }
    this.bulbs = new Float32Array(out);
  }

  /** the wire, a pixel line per span, into `g` at art px (minus `ox`, `oy`) */
  paintWire(g: G, ox = 0, oy = 0) {
    g.fillStyle = '#2a2a30';
    for (let s = 0; s < this.pts.length - 1; s++) {
      const [ax, ay] = this.pts[s];
      const [bx, by] = this.pts[s + 1];
      const n = Math.max(1, Math.ceil(Math.abs(bx - ax)), Math.ceil(Math.abs(by - ay)));
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        g.fillRect(Math.round(ax + (bx - ax) * t) - ox, Math.round(ay + (by - ay) * t + Math.sin(t * Math.PI) * this.sag) - oy, 1, 1);
      }
    }
    // a little dark cap over each bulb
    for (let i = 0; i < this.bulbs.length; i += 2) g.fillRect(this.bulbs[i] - ox, this.bulbs[i + 1] - oy, 2, 1);
  }

  /** the wire as its own canvas, for a string through the air */
  private wireCanvas(): HTMLCanvasElement {
    if (this.wire) return this.wire;
    const cv = makeCanvas(this.w, this.h);
    this.paintWire(ctx2d(cv), this.x0, this.y0);
    this.wire = cv;
    return cv;
  }

  /**
   * Draw the bulbs (and, with `withWire`, the wire) where art px (wx, wy) lands at sx(wx), sy(wy): `ox`, `oy` the
   * world origin on screen and `z` screen px per art px. Every few bulbs lights the ground at night.
   */
  draw(c: Ctx, ox: number, oy: number, z: number, now: number, lights: Light[] | null, dpr: number, withWire: boolean) {
    if (withWire) {
      const cv = this.wireCanvas();
      c.drawImage(cv, 0, 0, cv.width, cv.height, ox + this.x0 * z, oy + this.y0 * z, cv.width * z, cv.height * z);
    }
    const step = Math.floor(now / 520);
    const q = Math.max(1, z);
    const b = this.bulbs;
    for (let i = 0, k = 0; i < b.length; i += 2, k++) {
      const ci = (k + this.seed) % BULB.length;
      // a slow chase: one in three rests at a time
      const on = (k + step) % 3 !== 0;
      const X = ox + b[i] * z;
      const Y = oy + (b[i + 1] + 1) * z;
      if (on) {
        c.fillStyle = BULB[ci];
        c.globalAlpha = 0.3;
        c.fillRect(X - z, Y - z * 0.5, 4 * q, 3 * q);
        c.globalAlpha = 1;
      } else c.fillStyle = BULB_DIM[ci];
      c.fillRect(X, Y, 2 * q, 2 * q);
      if (on && lights && k % 4 === 0) lights.push({ x: (X + z) * dpr, y: (Y + z) * dpr, r: 16 * z * dpr, c: BULB[ci], k: 0.8 });
    }
  }
}

/* ------------------------------------------------------------------ the lobby's Christmas */

/** where the big tree stands in the lobby: on the grass at the plaza's east edge (art px, its tub's base) */
export const LOBBY_TREE: [number, number] = [50 * LT + 8, 31 * LT + 6];
/** gifts round the tree: offset from its foot (art px) and which paper */
export const LOBBY_GIFTS: [number, number, number][] = [
  [-17, 1, 0],
  [-9, 4, 2],
  [10, 3, 1],
  [19, 0, 3],
  [1, 5, 4],
  [-25, 3, 5],
];
/** two big candy canes either side of the way onto the pier (art px, foot) */
export const LOBBY_CANES: [number, number, boolean][] = [
  [56 * LT + 8, 25 * LT + 12, false],
  [56 * LT + 8, 29 * LT + 14, true],
];

const hallX0 = 45 * LT;
const hallY0 = 2 * LT;
const hallW = 15 * LT;
/** strings along the roof edges: the market hall's eave and each pavilion's scalloped awning */
export const LOBBY_ROOF_STRINGS: LightString[] = [
  new LightString(
    Array.from({ length: 6 }, (_, k) => [hallX0 - 4 + Math.round(((hallW + 8) * k) / 5), hallY0 + 43] as [number, number]),
    4,
    8,
    0,
  ),
  ...PAVILIONS.map((pv, i) => {
    const x0 = pv.x * LT - 6;
    const x1 = pv.x * LT + pv.w * LT + 6;
    const y = pv.y * LT - 6 + 23;
    return new LightString([[x0, y], [(x0 + x1) / 2, y], [x1, y]], 2, 6, i * 2 + 1);
  }),
];
/** strings through the air between the plaza's lamp heads (north pair and south pair) */
export const LOBBY_AIR_STRINGS: LightString[] = [
  new LightString([[28 * LT + 8, 24 * LT - 10], [44 * LT + 8, 24 * LT - 10]], 16, 8, 2),
  new LightString([[28 * LT + 8, 33 * LT - 10], [44 * LT + 8, 33 * LT - 10]], 16, 8, 4),
];

/**
 * The lobby's still Christmas, painted into its ground canvas once: a dusting of snow on the grass and the sand,
 * a little on the paving, snow along the roofs of the market hall and the three pavilions (with icicles), the wires
 * of the roof lights, and a wreath over the hall's door. `at` reads the terrain of a tile.
 */
export function paintLobbyXmas(g: G, at: (tx: number, ty: number) => number, cols: number, rows: number) {
  const P = (x: number, y: number, w: number, h: number, col: string) => {
    g.fillStyle = col;
    g.fillRect(x, y, w, h);
  };
  // the dusting: flecks and little drifts, thicker on grass, a few on paths and paving
  for (let ty = 0; ty < rows; ty++)
    for (let tx = 0; tx < cols; tx++) {
      const t = at(tx, ty);
      const k = t === GRASS ? 5 : t === SAND ? 4 : t === ROAD ? 2 : t === PLAZA ? 2 : 0;
      if (!k) continue;
      const x = tx * LT;
      const y = ty * LT;
      for (let i = 0; i < k; i++) {
        const fx = Math.floor(noise(tx * 5 + i, ty * 3 + 101) * 15);
        const fy = Math.floor(noise(tx * 7 + 33, ty * 9 + i) * 15);
        const big = noise(tx + i * 17, ty + 55) < 0.25;
        P(x + fx, y + fy, big ? 3 : 1, 1, i % 3 ? SNOW : SNOW_SHADE);
        if (big) P(x + fx + 1, y + fy - 1, 1, 1, SNOW);
      }
      // a drift on the edge of the grass, where it meets a path
      if (t === GRASS && at(tx, ty + 1) !== GRASS && at(tx, ty + 1) !== HALL) {
        for (let xx = 0; xx < LT; xx++) if (noise(tx * 16 + xx, ty) < 0.55) P(x + xx, y + LT - 2, 1, 2, noise(xx, ty * 3 + tx) < 0.3 ? SNOW_SHADE : SNOW);
      }
    }
  // snow on the market hall's roof: thick along the ridge, settled along each row of tiles, icicles from the eave
  for (let x = 0; x < hallW; x++) {
    const d = 3 + Math.round(noise(x, 1) * 2 + Math.sin(x * 0.21) * 1.2);
    P(hallX0 + x, hallY0, 1, d, SNOW);
    P(hallX0 + x, hallY0 + d, 1, 1, SNOW_SHADE);
    for (let r = 1; r < 7; r++) if (noise(x, r + 7) < 0.55) P(hallX0 + x, hallY0 + r * 6 - 1, 1, 1, r % 2 ? SNOW : SNOW_SHADE);
  }
  for (let x = -4; x < hallW + 4; x++) {
    P(hallX0 + x, hallY0 + 37, 1, 2, SNOW);
    if (noise(x, 99) < 0.22) P(hallX0 + x, hallY0 + 43, 1, 1 + Math.floor(noise(x, 98) * 3), '#dff4ff');
  }
  // the finial gets a cap
  P(hallX0 + hallW / 2 - 4, hallY0 - 5, 8, 1, SNOW);
  // snow on each pavilion's roof: a cap along the hip, flecks down the stripes, a lip on the scallops
  for (const pv of PAVILIONS) {
    const x0 = pv.x * LT;
    const w = pv.w * LT;
    const rt = pv.y * LT - 6;
    for (let r = 0; r < 24; r++) {
      const inset = Math.max(0, 10 - Math.floor(r * 0.7));
      const rx = x0 - 6 + inset;
      const rw = w + 12 - inset * 2;
      for (let x = 0; x < rw; x++) {
        const cap = r < 3 + Math.round(noise(x, pv.x) * 2);
        const edge = (x === 0 || x === rw - 1) && r < 22;
        if (cap || edge || (r < 20 && noise(rx + x, rt + r) < 0.05)) P(rx + x, rt + r, 1, 1, cap && r > 2 ? SNOW_SHADE : SNOW);
      }
    }
    for (let x = 0; x < w + 12; x++) if (noise(x, pv.y) < 0.2) P(x0 - 6 + x, rt + 27, 1, 1 + Math.floor(noise(x, pv.y + 3) * 2), '#dff4ff');
    // the pennant pole gets a dab
    P(x0 + w / 2 - 2, rt - 6, 4, 1, SNOW);
  }
  for (const s of LOBBY_ROOF_STRINGS) s.paintWire(g);
  // a wreath on the hall's gable, over its door
  paintWreath(g, 51 * LT + 24, hallY0 + 30);
}

let lobbyLayer: HTMLCanvasElement | null = null;
/** paintLobbyXmas into its own see-through canvas the size of the lobby, made once and drawn over the ground */
export function lobbyXmasLayer(at: (tx: number, ty: number) => number, cols: number, rows: number): HTMLCanvasElement {
  if (lobbyLayer) return lobbyLayer;
  const cv = makeCanvas(cols * LT, rows * LT);
  paintLobbyXmas(ctx2d(cv), at, cols, rows);
  lobbyLayer = cv;
  return cv;
}

/* ------------------------------------------------------------------ ORE Island's Christmas */

/**
 * A smaller tree on the island, in the bottom-right corner of the ORE helipad (the only open ground near the landing
 * that has no palm, umbrella, parked ride or path behind it), with gifts at its foot (map px). Drawn at ISLE_TREE_K
 * of the miners' scale.
 */
export const ISLE_TREE: [number, number] = [598, 286];
export const ISLE_TREE_K = 0.75;
export const ISLE_GIFTS: [number, number, number][] = [
  [-14, 2, 0],
  [-6, 5, 3],
  [9, 4, 2],
  [16, 1, 1],
];

let isleGround: HTMLCanvasElement | null = null;
/**
 * The island's ground with a dusting of snow on the open land (not on the claims, so every spot reads as it always
 * does). Made once from the atlas's ground and the island's grid.
 */
export function snowyIsleGround(grid: string, cols: number, block: number): HTMLCanvasElement | null {
  if (isleGround) return isleGround;
  const src = sprite('ground');
  if (!src) return null;
  const cv = makeCanvas(src.width, src.height);
  const g = ctx2d(cv);
  g.drawImage(src, 0, 0);
  const rows = Math.floor(grid.length / cols);
  for (let cy = 0; cy < rows; cy++)
    for (let cx = 0; cx < cols; cx++) {
      if (grid[cy * cols + cx] !== '.') continue;
      // about one block in three gets a fleck
      const n = noise(cx * 11 + 5, cy * 7 + 3);
      if (n > 0.38) continue;
      const x = cx * block + Math.floor(noise(cx, cy + 9) * block);
      const y = cy * block + Math.floor(noise(cx + 9, cy) * block);
      g.fillStyle = n < 0.1 ? SNOW_SHADE : SNOW;
      g.fillRect(x, y, n < 0.06 ? 2 : 1, 1);
    }
  isleGround = cv;
  return cv;
}
