/**
 * Gali's renderer: one canvas, one loop, everything on the island.
 *
 * The app tells the engine what is true (a Snapshot: the round, your picks, the
 * SOL on each claim, who else is here). The engine decides how it looks and
 * moves: water, weather, the day, miners walking and swinging, the reveal, and
 * the dive into a claim. It runs at the display's refresh rate and steps its
 * effects down on its own if a phone can't keep up.
 */
import { canvasDpr, reducedMotion } from './screen';
import { capFps, pacer } from './pace';
import { wheelZoom } from './screen';
import { BannerPlane } from './plane';
import { ACTORS, ISLE, blit, draw, drawCanvas, has, makeCanvas, ctx2d, sprite, text, textCentered, textWidth, loadAtlas, type Ctx } from './art';
import { drawDancer, drawMiner, drawPet, frameAt, HIT_FRAME, IMPACT, lampOf, moleNames, petFlies, petLight, POSES, stepBody, type Body } from './actors';
import { Camera } from './camera';
import { buildScene, drawScene, newVisit, paintUnderground, SCENE_CX, SH, type Scene, type Visit } from './closeup';
import { landedSince, rumbleAmp, shouldCelebrate } from './juice';
import { CLAIMS, MAP_H, MAP_W, REGIONS, claimAt, claimForTap, isLand, shipAt, toLand } from './island';
import { Particles } from './particles';
import { findPath } from './path';
import { Sky } from './sky';
import { drawPumpkin, flicker, PUMPKIN_LIGHT } from './hollow';
import { IS_HOLLOW } from '../game/season';
import { isXmas } from '../game/xmas';
import { drawGift, drawSnowy, drawXmasTree, ISLE_GIFTS, ISLE_TREE, ISLE_TREE_K, Snow, snowyIsleGround, TREE_REACH } from './xmasArt';
import type { EngineEvent, Look, PeerView, Pose, Snapshot } from './types';
import { Water } from './water';
import { drawBillboard } from './marketArt';
import { drawRide, RIDE_LIFT } from './rideArt';
import { drawFlight, drawProp, SMASH_COLORS, THROW_MS, type Flight, type PropKind } from './carry';
import { drawHp, drawKo, drawShield, FightFx, hitFlash, jumpLift, koAge, pickTarget, swingTilt } from './brawlfx';
import type { BrawlSnap, RideKindView } from './types';

const BLOCKS = 25;
const SWING_MS = POSES.swing.n * POSES.swing.ms;
const HOME = ISLE.home as [number, number];
/** where a miner lands on arrival: the middle of the ORE helipad, a step south of the logo's centre */
const PAD = (ISLE as unknown as { pad?: { x: number; y: number; size: number } }).pad;
const LANDING: [number, number] = PAD ? [PAD.x, PAD.y + 12] : HOME;
/** the University of ORE: where Hardhat Chad stands, the tip of his cigarette, the hall's door */
/** Pots, crates and barrels on the island (scripts/island_ext.py): smash them, or grab and throw them. */
interface IsleProp {
  kind: PropKind;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  broke: number;
  hitAt: number;
  dir: number;
  held: boolean;
  away: boolean;
}
const PROP_HP: Record<PropKind, number> = { pot: 1, crate: 2, barrel: 2 };
const PROP_HEAL: Record<PropKind, number> = { pot: 10, crate: 15, barrel: 15 };
/** how long a broken one stays rubble before it grows back (ms), as in the lobby */
const PROP_BACK_MS = 18000;
const islandProps = (): IsleProp[] =>
  ((ISLE as unknown as { smash?: { k: PropKind; x: number; y: number }[] }).smash ?? []).map((q) => ({ kind: q.k, x: q.x, y: q.y, hp: PROP_HP[q.k], maxHp: PROP_HP[q.k], broke: 0, hitAt: 0, dir: 1, held: false, away: false }));

/** the lobby's big digital signboard, on the beach by the pad (scripts/island_ext.py BILLBOARD): its feet */
const BILLBOARD = (ISLE as unknown as { billboard?: [number, number] }).billboard;
const UNI = (ISLE as unknown as { uni?: { chad: [number, number]; board: [number, number]; door: [number, number] } }).uni;
/** Hardhat Chad wears the miners' own body: the default yellow hardhat and blue overalls (shades, smoke and logo on top) */
const CHAD_LOOK: Look = { hat: 'hat-yellow', fit: '#2f5fd0', pick: '#c9c9c9', handle: '#9b6b43', pet: null, glow: 'none' };
/** Hardhat Chad's fight: his moves, and what he shouts when you start it */
type ChadMove = 'jab' | 'combo' | 'headbutt' | 'spin' | 'slam' | 'smoke' | 'flick' | 'suplex' | 'toss' | 'proptoss';
// the wrestling ones (suplex, toss, a pot to the head) come round as often as the strikes
const CHAD_MOVES: ChadMove[] = ['jab', 'combo', 'headbutt', 'suplex', 'spin', 'slam', 'toss', 'smoke', 'proptoss', 'jab', 'flick'];
const CHAD_TAUNTS = ['OI!', 'CLASS IS IN SESSION', 'WRONG MINER, KID', 'LESSON ONE: RESPECT'];
/** his blows, scaled so a fight runs through a good many moves (about 15 seconds from full HP) */
const CHAD_DMG = 0.65;
/** he faces the path, to his left */
const CHAD_FACING = -1;
/** the tip of his cigarette, in the miner frame (20x26, feet at 10,25; scripts/actors_miner.py) */
const CHAD_EMBER: [number, number] = [16, 12];
/** a miner-frame pixel (facing right) to map px from the feet, for Chad */
const chadPx = (fx: number, fy: number, bob: number): [number, number] => {
  const dx = fx - 10;
  return [(CHAD_FACING < 0 ? -dx - 1 : dx) * ACT, (fy - 25 + bob) * ACT];
};
/**
 * Miners, pets and everything on them are drawn at this fraction of the map's scale, the way the lobby draws
 * its world at twice the miners' scale: so a tree stands taller than a miner and a building towers over one.
 * The camera follows at twice the lobby's zoom to make up for it (camera.ts followZ).
 */
const ACT = 0.5;
/** walking speed, map px a second: about the lobby's pace for a miner this size */
const WALK_SPEED = 38;
const KEY_SPEED = 40;
/** riding: a cart rolls at 1.9x walking, a scooter 2.1x, as in the lobby (game/rideRules.ts RIDE_SPEED) */
const RIDE_K: Record<RideKindView, number> = { cart: 1.9, scoot: 2.1 };
const standOf = (i: number) => CLAIMS[i].stand as [number, number];
const [FIT_X, FIT_Y, FIT_W, FIT_H] = ISLE.fit as [number, number, number, number];
/** where the island's original frame sits inside the wider map */
const [OFF_X, OFF_Y] = ISLE.offset as [number, number];
const seeded = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
/** Compact SOL for a claim label: 0, .004, 0.12, 1.2, 12 */
const fmtAmt = (v: number) =>
  v <= 0 ? '0' : v < 0.001 ? '<.001' : v < 0.01 ? `.${Math.round(v * 1000).toString().padStart(3, '0')}` : v < 1 ? v.toFixed(2) : v < 10 ? v.toFixed(1) : Math.round(v).toString();

const DEFAULT_LOOK: Look = { hat: 'hat-yellow', fit: '#2f5fd0', pick: '#c9c9c9', handle: '#9b6b43', pet: null, glow: 'none' };
const SPARKS: Record<Look['glow'], string[]> = {
  none: ['#fff1c8'],
  rare: ['#fff1a8', '#ffd24a'],
  epic: ['#c8fff6', '#3de0c8', '#b86bff'],
  legendary: ['#ff4fd8', '#c7f284', '#ffffff'],
};

/** Islets out in open water beyond the beaches, clear of the sand (old-frame coordinates). */
const FAR_ISLETS: [string, number, number][] = (
  [
    ['islet-palm', 40, -44],
    ['islet-rock', 318, -34],
    ['islet-bare', 86, 258],
    ['islet-palm', 290, 280],
    ['islet-rock', -30, 110],
    ['islet-bare', 480, 15],
    ['islet-palm', -90, 225],
    ['islet-rock', 460, 265],
  ] as [string, number, number][]
)
  .map(([n, x, y]) => [n, x + OFF_X, y + OFF_Y] as [string, number, number])
  // the wider map grew over some of them (the campus is where one used to be)
  .filter(([, x, y]) => !isLand(x, y) && !isLand(x, y - 8));

type Mode = 'island' | 'enter' | 'closeup' | 'exit';

interface Me extends Body {
  target: number;
  hitCycle: number;
  swings: number;
  manualUntil: number;
}
interface PeerDisp {
  x: number;
  y: number;
  since: number;
  pose: Pose;
  lastSwing: number;
}

export class Engine {
  private c: Ctx;
  private dpr = 1;
  private W = 1; // css px
  private H = 1;
  private snap: Snapshot | null = null;
  private cam = new Camera();
  private sky = new Sky();
  private water: Water | null = null;
  private parts = new Particles();
  /** Christmas: the falling snow (made the first time it is needed) */
  private snow: Snow | null = null;
  private me: Me = { x: HOME[0], y: HOME[1], path: [], pose: 'idle', since: 0, facing: 1, target: -1, hitCycle: -1, swings: 0, manualUntil: 0 };
  private petPos = { x: HOME[0] - 12, y: HOME[1] + 2 };
  private peers = new Map<string, PeerDisp>();
  private hits = new Map<number, number>();
  /** when each claim's flag went in this round, for the planting animation */
  private planted = new Map<number, number>();
  private prevPending = 0;
  private celebrated = -1;
  /** feed + claim juice (cosmetic): last pot read, its round, floating labels, last claim stamp */
  private potPrev: number[] | null = null;
  private potRound = -1;
  private landed: { i: number; add: number; at: number }[] = [];
  private claimSeen = 0;
  private lastRumbleDust = 0;
  private lastStep = 0;
  private nextFish = 0;
  private punched = -1;
  private mole = { idx: -1, start: 0, nextAt: Date.now() + 5000, bonkedAt: -1 };
  private plane = new BannerPlane();
  private flocks = Array.from({ length: 5 }, (_, i) => ({ x: -60 + seeded(i * 3.1) * 480, y: -30 + seeded(i * 5.7) * 260, sp: 6 + seeded(i * 9.3) * 8, dir: seeded(i * 11.9) > 0.5 ? 1 : -1, n: 2 + Math.floor(seeded(i * 7.1) * 3) }));
  private props = (ISLE.props as { s: string; x: number; y: number; n: number; ms: number; sway: number }[]).slice();
  private mode: Mode = 'island';
  private modeAt = 0;
  private focus = -1;
  private scenes = new Map<number, Scene>();
  private visit: Visit | null = null;
  private layer: HTMLCanvasElement | null = null;
  private mask: HTMLCanvasElement | null = null;
  private patterns = new Map<HTMLCanvasElement, CanvasPattern>();
  private last = 0;
  private raf = 0;
  private lastMe = 0;
  /** standing at the University door: the lessons opened, and wait until you step off before it opens again */
  private atUni = false;
  /** your miner is standing by Hardhat Chad: he has a speech bubble up */
  private chadNear = false;
  private chadAt: [number, number] = [-99, -99];
  /** pots, crates and barrels: their state on this phone, what we hold, swings landing, throws in the air */
  private props2 = islandProps();
  /**
   * Hardhat Chad as a body: he stands at his spot, and if you hit him he fights back until you are knocked out (you
   * cannot walk away meanwhile), then walks back. Only on this phone: everyone else's Chad is calm unless they start it.
   */
  private chad: Body & {
    home: [number, number];
    angry: boolean;
    swingAt: number;
    struckDue: number;
    pathAt: number;
    calmAt: number;
    /** a move plays until then; the gap before the next; the last move (never twice running) */
    busyUntil: number;
    gap: number;
    last: ChadMove | null;
    lungeUntil: number;
    /** blows still to land: when, how hard, how far they reach, and what you see when they do */
    hits: { at: number; dmg: number; range: number; fx?: () => void }[];
  } = {
    x: UNI?.chad[0] ?? 0,
    y: UNI?.chad[1] ?? 0,
    path: [],
    pose: 'idle',
    since: 0,
    facing: CHAD_FACING,
    home: UNI ? [UNI.chad[0], UNI.chad[1]] : [0, 0],
    angry: false,
    swingAt: 0,
    struckDue: 0,
    pathAt: 0,
    calmAt: 0,
    busyUntil: 0,
    gap: 900,
    last: null,
    lungeUntil: 0,
    hits: [],
  };
  private held: number | null = null;
  private propDue: { i: number; at: number; dir: number }[] = [];
  private flights: Flight[] = [];
  private seenThrows = new Set<string>();
  private carryShown = '';
  private carryCheck = 0;
  private fpsAcc = { n: 0, t: 0 };
  quality = 1;
  private ready = false;
  private pointers = new Map<number, { x: number; y: number; x0: number; y0: number; t0: number }>();
  private pinch: { d: number; mx: number; my: number } | null = null;
  /** the last press came from a mouse (PC): taps on open ground don't walk */
  private mouseTap = false;
  private pressTimer: ReturnType<typeof setTimeout> | null = null;
  private moved = false;
  private longPressed = false;
  private lastTap = { t: 0, x: 0, y: 0, hit: -1 };
  /** A single tap on a spot waits this long for a second tap before it counts as a pick. */
  private tapTimer: ReturnType<typeof setTimeout> | null = null;
  /** WASD / arrow keys held down (web) */
  private keys = new Set<string>();
  /** the walking stick (touch screens): which finger holds it, and how far it is pushed (-1..1) */
  private stick: { id: number; dx: number; dy: number } | null = null;
  private keyWalk = false;
  private keyAim: [number, number] = [0, 0];
  private onIsland = false;
  private offKeys: (() => void) | null = null;
  /** Brawl: when the current swing ends, the last stand-up and hit we reacted to */
  private swingUntil = 0;
  private lastSwingWall = 0;
  private lastRs = -1;
  private lastHit = 0;
  private peerHits = new Map<string, number>();
  /** when our own jump started (wall ms) */
  private myJumpAt = 0;
  /** fight effects, the lunge of a swing, and what HP and swings we last saw */
  /** hits, slashes and SMASH!: at the miners' size, which is half the map's here */
  private fx = Object.assign(new FightFx(), { size: ACT });
  private lungeUntil = 0;
  private lungeDir = 0;
  /** pixels a second for the lunge: a swing's small step, or a skill's dash */
  private lungeSpeed = 60;
  private myHp = 100;
  private myKo = 0;
  private peerSeen = new Map<string, { hp: number; sw: number; ko: number }>();

  constructor(
    private canvas: HTMLCanvasElement,
    private emit: (e: EngineEvent) => void,
  ) {
    this.c = ctx2d(canvas);
    this.bindInput();
    this.bindKeys();
    (globalThis as unknown as { __galiEngine?: Engine }).__galiEngine = this;
  }

  boot: Record<string, number> = {};
  async start(atlasUrl: string) {
    const b0 = performance.now();
    this.boot.startAt = b0;
    await loadAtlas(atlasUrl);
    this.boot.atlas = performance.now() - b0;
    // the coast, read from the ground layer's alpha
    const g = sprite('ground');
    if (g) {
      const d = g.getContext('2d')!.getImageData(0, 0, g.width, g.height).data;
      const w0 = performance.now();
      this.water = new Water(d);
      this.boot.water = performance.now() - w0;
    }
    this.last = performance.now();
    const due = pacer('world');
    const loop = (t: number) => {
      this.raf = requestAnimationFrame(loop);
      // hidden behind the lobby on a phone: four frames a second keep it ready without slowing what you see
      if (this.snap?.covered && t - this.last < 250) return;
      if (!due(t)) return;
      this.frame(t);
    };
    this.raf = requestAnimationFrame(loop);
  }
  stop() {
    cancelAnimationFrame(this.raf);
    this.offKeys?.();
    this.cancelPress();
    this.cancelTap();
  }

  push(s: Snapshot) {
    this.snap = s;
    const on = Boolean(s.onIsland);
    if (on && !this.onIsland) this.land();
    if (!on) this.keys.clear();
    this.onIsland = on;
    if (s.brawl) this.brawlEvents(s.brawl);
    this.cam.setMode(s.mapView ? 'map' : 'follow');
  }

  /** Brawl: react to what changed (a hit taken, standing up after a knockdown, a hit landing on someone). */
  private brawlEvents(b: BrawlSnap) {
    const me = this.me;
    if (this.lastRs < 0) this.lastRs = b.me.rs;
    if (b.me.rs !== this.lastRs) {
      this.lastRs = b.me.rs;
      // stand up again on the helipad
      if (this.onIsland) this.land();
    }
    const wall = Date.now();
    const vis = this.mode === 'island' && this.onIsland;
    if (b.me.hit && b.me.hit !== this.lastHit) {
      this.lastHit = b.me.hit;
      // knocked back, away from the swing
      const dx = me.x - b.me.hx;
      const d = Math.abs(dx) || 1;
      for (let i = 0; i < 12; i++) {
        const nx = me.x + dx / d;
        if (!isLand(nx, me.y)) break;
        me.x = nx;
      }
      me.path = [];
      me.target = -1;
      me.manualUntil = performance.now() + 3000;
      if (vis) {
        this.parts.burst('star', me.x, me.y - 14, 8, 26, 22, ['#ffffff', '#ffd84a', '#ff8a70'], 0.5);
        this.fx.hit(me.x, me.y, Math.max(0, this.myHp - b.me.hp), wall, true);
        this.fx.shake(200, 2.2, wall);
        this.emit({ t: 'sfx', name: 'bonk' });
      }
    }
    if (b.me.ko && !this.myKo && vis) this.fx.ko(me.x, me.y, wall);
    this.myKo = b.me.ko;
    this.myHp = b.me.hp;
    // peers: this.peers holds their drawn positions; facing comes from the snapshot
    const facingOf = new Map((this.snap?.peers ?? []).map((p) => [p.id, p.facing]));
    for (const [id, v] of Object.entries(b.peers)) {
      const seen = this.peerSeen.get(id);
      const p = this.peers.get(id);
      if (seen && p && vis) {
        if (v.hit && v.hit !== (this.peerHits.get(id) ?? 0) && wall - v.hit < 800) {
          this.parts.burst('star', p.x, p.y - 14, 8, 26, 22, ['#ffffff', '#ffd84a', '#ff8a70'], 0.5);
          this.fx.hit(p.x, p.y, Math.max(0, seen.hp - v.hp), wall, false);
        }
        if (v.sw && v.sw !== seen.sw && wall - v.sw < 300) this.fx.slash(p.x, p.y, facingOf.get(id) ?? 1, v.sw, false);
        if (v.ko && !seen.ko) this.fx.ko(p.x, p.y, wall);
      }
      if (v.hit) this.peerHits.set(id, v.hit);
      this.peerSeen.set(id, { hp: v.hp, sw: v.sw, ko: v.ko });
    }
    if (this.peerHits.size > 200) this.peerHits.clear();
    if (this.peerSeen.size > 200) this.peerSeen.clear();
  }

  /** Jump (Space, or the JUMP button). A swing at you mid-air misses. */
  jump() {
    const wall = Date.now();
    const b = this.snap?.brawl;
    if (!this.onIsland || this.mode !== 'island' || wall - this.myJumpAt < 600 || (b && koAge(b.me, wall) >= 0)) return;
    this.myJumpAt = wall;
    this.parts.burst('dust', this.me.x, this.me.y, 5, 14, 8, ['#f2e6c8', '#d8c8a8'], 0.4);
    this.emit({ t: 'jump' });
  }

  /** Swing your pickaxe at whoever is in reach (F, or the FIGHT button). */
  /** The scooter or cart we are on, if any. */
  private myRideKind(): RideKindView | null {
    const id = this.snap?.myRide;
    if (id === null || id === undefined) return null;
    return this.snap?.rides?.find((r) => r.id === id)?.k ?? null;
  }
  /** E or the RIDE button: the app decides (it knows which ride is free and near). */
  ride() {
    if (!this.onIsland || this.mode !== 'island' || this.chad.angry || this.held !== null) return;
    this.emit({ t: 'ride' });
  }

  /** T or the GRAB button: pick up the pot, crate or barrel in reach, or throw the one you hold. */
  grab() {
    if (!this.onIsland || this.mode !== 'island' || this.myRideKind()) return;
    if (this.held !== null) return this.throwHeld();
    const i = this.grabTarget();
    if (i < 0) return;
    const q = this.props2[i];
    q.held = true;
    q.away = true;
    this.held = i;
    const dx = q.x - this.me.x;
    if (Math.abs(dx) > 1) this.me.facing = dx > 0 ? 1 : -1;
    this.parts.burst('dust', q.x, q.y, 4, 7, 4, ['#f2e6c8', '#d8c8a8'], 0.4);
    this.emit({ t: 'sfx', name: 'pop' });
  }
  /** The nearest whole pot, crate or barrel within `reach` (map px), or -1. */
  private grabTarget(reach = 14): number {
    const me = this.me;
    const now = Date.now();
    let best = -1;
    let bd = reach;
    this.props2.forEach((q, i) => {
      if (q.held || (q.broke > 0 && now < q.broke + PROP_BACK_MS)) return;
      const d = Math.hypot(q.x - me.x, (q.y - 1 - me.y) * 1.4);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  }
  /** Throw what we hold: at the nearest miner ahead within range, or a few steps the way we face. */
  private throwHeld() {
    const i = this.held;
    if (i === null) return;
    const q = this.props2[i];
    const me = this.me;
    const wall = Date.now();
    const b = this.snap?.brawl;
    let x1 = me.x + me.facing * 32;
    let y1 = me.y + 1;
    let bd = 48;
    for (const [id, p] of this.peers) {
      const v = b?.peers[id];
      if (!b?.on || !v?.on || koAge(v, wall) >= 0) continue;
      const dx = p.x - me.x;
      const dy = p.y - me.y;
      if (Math.sign(dx) !== me.facing || Math.abs(dy) > 17) continue;
      const d = Math.hypot(dx, dy);
      if (d < bd) {
        bd = d;
        x1 = p.x;
        y1 = p.y;
      }
    }
    this.held = null;
    q.held = false;
    q.broke = wall + THROW_MS;
    this.flights.push({ kind: q.kind, x0: me.x, y0: me.y, x1, y1, at: wall, mine: true, done: false });
    const now = performance.now();
    me.path = [];
    me.pose = 'swing';
    me.since = now;
    this.swingUntil = now + 360;
    this.emit({ t: 'throw', kind: q.kind, x0: me.x, y0: me.y, x1, y1 });
    this.emit({ t: 'sfx', name: 'whoosh' });
  }
  /** A swing lands on a pot, crate or barrel: it wobbles, and the last hit breaks it and heals you. */
  private propHit(i: number, dir: number) {
    const q = this.props2[i];
    const now = Date.now();
    if (q.held || (q.broke > 0 && now < q.broke + PROP_BACK_MS)) return;
    q.hitAt = now;
    q.dir = dir;
    q.hp--;
    this.fx.impact(q.x, q.y - 3, now, '#ffe9a0', 0.5);
    if (q.hp > 0) {
      this.parts.burst('chip', q.x, q.y - 2, 4, 11, 9, SMASH_COLORS[q.kind], 0.5);
      this.emit({ t: 'sfx', name: 'pop' });
      return;
    }
    q.broke = now;
    q.hp = q.maxHp;
    this.breakFx(q.kind, q.x, q.y, true);
  }
  private breakFx(kind: PropKind, x: number, y: number, mine: boolean) {
    const now = Date.now();
    this.parts.burst('chip', x, y - 3, 14, 23, 17, SMASH_COLORS[kind], 0.8);
    this.parts.burst('dust', x, y, 6, 11, 5, ['#f2e6c8', '#d8c8a8'], 0.6);
    if (kind === 'pot' && mine && Math.random() < 0.5) this.parts.burst('coin', x, y - 3, 3, 9, 15, ['#ffd24a', '#ffe27a'], 0.9);
    this.emit({ t: 'sfx', name: 'pop' });
    if (!mine) return;
    this.fx.say(x, y - 12, 'SMASH!', '#ffcf4a', now);
    this.emit({ t: 'smash' });
    this.emit({ t: 'heal', hp: PROP_HEAL[kind] });
  }
  /** We hit Chad (a swing or a thrown pot): he shows it, and if he was calm he is not any more. */
  private chadStruck() {
    const wall = Date.now();
    const c = this.chad;
    this.fx.hit(c.x, c.y, 10 + Math.floor(Math.random() * 6), wall, false);
    this.emit({ t: 'sfx', name: 'bonk' });
    if (c.angry) return;
    c.angry = true;
    c.swingAt = wall;
    c.busyUntil = wall + 500;
    this.fx.say(c.x, c.y - 30 * ACT, CHAD_TAUNTS[Math.floor(Math.random() * CHAD_TAUNTS.length)], '#ff6a5e', wall);
    if (this.chadNear) {
      this.chadNear = false;
      this.emit({ t: 'chad', near: false });
    }
  }
  /** One of Chad's moves: its name pops over him, it plays out, and its blows are booked to land. */
  private chadMove(m: ChadMove): void {
    const c = this.chad;
    const me = this.me;
    const wall = Date.now();
    const now = performance.now();
    const say = (t: string) => this.fx.say(c.x, c.y - 34 * ACT, t, '#ffcf4a', wall);
    const swing = (at: number, big = true, col = '#ffd84a') => {
      c.hits.push({ at: wall + at - 10, dmg: 0, range: 0, fx: () => this.fx.slash(c.x, c.y, c.facing, Date.now(), big, col) });
    };
    c.last = m;
    c.swingAt = wall;
    c.pose = 'swing';
    c.since = now;
    c.facing = me.x >= c.x ? 1 : -1;
    c.gap = 700 + Math.random() * 500;
    if (m === 'jab') {
      swing(0, false);
      c.hits.push({ at: wall + 210, dmg: 6 + Math.floor(Math.random() * 3), range: 13 });
      c.busyUntil = wall + 450;
    } else if (m === 'combo') {
      say('THREE-HIT COMBO');
      for (const k of [0, 1, 2]) {
        swing(k * 220, k === 2, k === 2 ? '#ff8a3d' : '#ffd84a');
        c.hits.push({ at: wall + 180 + k * 220, dmg: k === 2 ? 6 : 4, range: 14, fx: () => { c.pose = 'swing'; c.since = performance.now(); } });
      }
      c.busyUntil = wall + 820;
    } else if (m === 'headbutt') {
      say('HARDHAT HEADBUTT');
      c.lungeUntil = wall + 220;
      c.hits.push({ at: wall + 230, dmg: 10, range: 14, fx: () => { this.fx.impact(c.x + c.facing * 5, c.y - 8, Date.now(), '#ffd84a', 1.3); this.fx.shake(160, 1.6, Date.now()); } });
      c.busyUntil = wall + 600;
    } else if (m === 'spin') {
      say('PICKAXE SPIN');
      for (const k of [0, 1, 2, 3]) {
        c.hits.push({ at: wall + k * 130, dmg: 0, range: 0, fx: () => { c.facing = c.facing === 1 ? -1 : 1; this.fx.slash(c.x, c.y, c.facing, Date.now(), true, '#9fd6ee'); } });
      }
      c.hits.push({ at: wall + 420, dmg: 9, range: 17 });
      c.busyUntil = wall + 700;
    } else if (m === 'slam') {
      say('ORE QUAKE');
      c.pose = 'cheer';
      c.hits.push({
        at: wall + 420,
        dmg: 12,
        range: 20,
        fx: () => {
          const t = Date.now();
          c.pose = 'swing';
          c.since = performance.now();
          this.fx.shake(300, 2.4, t);
          this.fx.impact(c.x, c.y - 2, t, '#ffd84a', 1.8);
          this.parts.burst('dust', c.x, c.y, 16, 26, 10, ['#f2e6c8', '#d8c8a8', '#ffd84a'], 0.8);
          this.parts.burst('chip', c.x, c.y - 2, 10, 24, 18, ['#ffd84a', '#c9a24e', '#8a8a96'], 0.7);
        },
      });
      c.busyUntil = wall + 900;
    } else if (m === 'smoke') {
      say('SMOKE BREAK');
      c.pose = 'idle';
      for (let k = 0; k < 14; k++) this.parts.spawn('smoke', c.x + (Math.random() - 0.5) * 16, c.y - 4 - Math.random() * 8, { vx: (Math.random() - 0.5) * 10, vz: 3 + Math.random() * 4, life: 1.6, c: '#dcdad4' });
      c.hits.push({ at: wall + 380, dmg: 5, range: 18 });
      c.busyUntil = wall + 650;
    } else if (m === 'suplex' || m === 'toss') {
      // a wrestler's grab: up over his head, then down behind him (suplex) or flung ahead (toss)
      const lift = { x0: me.x, y0: me.y, x1: c.x + c.facing * 2, y1: c.y - 0.5, at: wall + 120, ms: 260, peak: 0 };
      const [lx, ly] = this.landing(m === 'suplex' ? -c.facing : c.facing, m === 'suplex' ? 13 : 28);
      const down = { x0: lift.x1, y0: lift.y1, x1: lx, y1: ly, at: wall + 380, ms: m === 'suplex' ? 360 : 460, peak: m === 'suplex' ? -6 : -16 };
      this.grip = [lift, down];
      say(m === 'suplex' ? 'HARDHAT SUPLEX' : 'BODY SLAM TOSS');
      c.pose = 'cheer';
      c.hits.push({ at: wall + 120, dmg: 0, range: 0, fx: () => this.fx.impact(me.x, me.y - 8, Date.now(), '#ffffff', 0.7) });
      c.hits.push({
        at: down.at + down.ms,
        dmg: m === 'suplex' ? 14 : 12,
        range: 99,
        fx: () => {
          const t = Date.now();
          c.pose = 'swing';
          c.since = performance.now();
          if (m === 'suplex') c.facing = c.facing === 1 ? -1 : 1;
          this.fx.shake(m === 'suplex' ? 380 : 260, m === 'suplex' ? 2.8 : 2, t);
          this.fx.impact(lx, ly - 2, t, '#ffd84a', 1.7);
          this.parts.burst('dust', lx, ly, 18, 26, 10, ['#f2e6c8', '#d8c8a8'], 0.8);
          this.emit({ t: 'sfx', name: 'bonk' });
        },
      });
      c.busyUntil = down.at + down.ms + 350;
    } else if (m === 'proptoss') {
      // the nearest pot, crate or barrel within a few steps: up over his head, then at you
      let pi = -1;
      let pd = 36;
      this.props2.forEach((q, i) => {
        if (q.held || (q.broke > 0 && wall < q.broke + PROP_BACK_MS)) return;
        const d = Math.hypot(q.x - c.x, q.y - c.y);
        if (d < pd) {
          pd = d;
          pi = i;
        }
      });
      if (pi < 0) return this.chadMove('combo');
      const q = this.props2[pi];
      q.away = true;
      q.broke = wall + 380 + THROW_MS;
      say(q.kind === 'barrel' ? 'BARREL TO THE FACE' : q.kind === 'crate' ? 'SPECIAL DELIVERY' : 'POTTERY CLASS');
      c.pose = 'cheer';
      this.chadHolds = { kind: q.kind, until: wall + 380 };
      const tx = me.x;
      const ty = me.y;
      c.hits.push({ at: wall + 380, dmg: 0, range: 0, fx: () => { c.pose = 'swing'; c.since = performance.now(); this.flights.push({ kind: q.kind, x0: c.x, y0: c.y, x1: tx, y1: ty, at: Date.now(), mine: false, done: false }); } });
      c.hits.push({ at: wall + 380 + THROW_MS, dmg: q.kind === 'pot' ? 8 : 10, range: 0, fx: () => { if (Math.hypot(me.x - tx, (me.y - ty) * 1.4) < 12) this.emit({ t: 'npcHit', dmg: Math.max(1, Math.round((q.kind === 'pot' ? 8 : 10) * CHAD_DMG)), x: tx, y: ty }); } });
      c.busyUntil = wall + 380 + THROW_MS + 200;
    } else {
      // the flick: an ember straight at you, from a distance
      say('CIG FLICK');
      const tx = me.x;
      const ty = me.y - 6 * ACT;
      for (let k = 0; k < 6; k++) this.parts.spawn('spark', c.x + c.facing * 3, c.y - 7, { vx: (tx - c.x) * 2.6, vy: (ty - c.y) * 2.6, life: 0.35, c: k % 2 ? '#ffb040' : '#ff6a1e' });
      c.hits.push({ at: wall + 360, dmg: 5, range: 50, fx: () => this.fx.impact(me.x, me.y - 6, Date.now(), '#ff8a2a', 0.8) });
      c.busyUntil = wall + 500;
    }
  }

  /**
   * Chad's own minute: calm, he stands at his spot (or walks back to it); angry, he closes in on you and swings
   * every 0.9 s until you are knocked out, then says his piece and walks home.
   */
  private chadTick(dt: number, now: number) {
    const c = this.chad;
    if (!UNI) return;
    const wall = Date.now();
    const me = this.me;
    if (c.struckDue && wall >= c.struckDue) {
      c.struckDue = 0;
      this.chadStruck();
    }
    if (c.angry) {
      const b = this.snap?.brawl;
      const down = b ? koAge(b.me, wall) >= 0 : true;
      if (down || !b?.on || !this.onIsland || this.mode !== 'island') {
        c.angry = false;
        c.calmAt = wall;
        c.hits = [];
        c.path = [];
        this.grip = [];
        this.chadHolds = null;
        if (down) this.fx.say(c.x, c.y - 30 * ACT, 'CLASS DISMISSED', '#ffd84a', wall);
      } else {
        const d = Math.hypot(me.x - c.x, (me.y - c.y) * 1.4);
        const busy = wall < c.busyUntil;
        // a headbutt carries him in
        if (wall < c.lungeUntil) {
          const nx = c.x + c.facing * 70 * dt;
          if (isLand(nx, c.y) && Math.abs(me.x - nx) > 5) c.x = nx;
        }
        if (!busy && d > 11) {
          // out of reach: the odd cigarette flick from range, otherwise walk in
          if (d < 45 && wall - c.swingAt > 2200 && Math.random() < dt * 1.2) this.chadMove('flick');
          else {
            if (wall - c.pathAt > 400 || !c.path.length) {
              c.pathAt = wall;
              c.path = findPath(c.x, c.y, me.x - Math.sign(me.x - c.x || 1) * 7, me.y);
            }
            stepBody(c, dt, 36, now);
          }
        } else if (!busy) {
          c.path = [];
          c.facing = me.x >= c.x ? 1 : -1;
          if (wall - c.swingAt > c.gap) {
            // never the same move twice running: a fight, not a loop
            const pool = CHAD_MOVES.filter((m) => m !== c.last);
            this.chadMove(pool[Math.floor(Math.random() * pool.length)]);
          }
        }
        // the blows land when their moment comes, if you are still in range of them
        const due = c.hits.filter((h) => wall >= h.at);
        c.hits = c.hits.filter((h) => wall < h.at);
        for (const h of due) {
          if (h.fx) h.fx();
          if (Math.hypot(me.x - c.x, (me.y - c.y) * 1.4) < h.range) this.emit({ t: 'npcHit', dmg: Math.max(1, Math.round(h.dmg * CHAD_DMG)), x: c.x, y: c.y });
        }
      }
    } else if (Math.hypot(c.x - c.home[0], c.y - c.home[1]) > 1) {
      // back to his spot, a few seconds after
      if (wall - c.calmAt > 1500) {
        if (!c.path.length) c.path = findPath(c.x, c.y, c.home[0], c.home[1]);
        if (stepBody(c, dt, 22, now)) c.facing = CHAD_FACING;
      }
    } else c.facing = CHAD_FACING;
    // his pose: a swing plays out, walking while he has a path, otherwise standing
    if (c.pose === 'swing' && wall - c.swingAt < 540) return;
    const want: Pose = c.path.length ? 'walk' : 'idle';
    if (c.pose !== want) {
      c.pose = want;
      c.since = now;
    }
  }

  /** Where Chad's grip has us right now (a suplex or a toss): segments of a carry, each an arc. */
  private grip: { x0: number; y0: number; x1: number; y1: number; at: number; ms: number; peak: number }[] = [];
  /** the pot, crate or barrel Chad is holding up before he throws it */
  private chadHolds: { kind: PropKind; until: number } | null = null;
  private gripTick(wall: number) {
    if (!this.grip.length) return;
    const g = this.grip.find((q) => wall >= q.at && wall < q.at + q.ms) ?? null;
    const last = this.grip[this.grip.length - 1];
    if (wall >= last.at + last.ms) {
      this.me.x = last.x1;
      this.me.y = last.y1;
      this.grip = [];
      return;
    }
    if (!g) return;
    const t = (wall - g.at) / g.ms;
    this.me.x = g.x0 + (g.x1 - g.x0) * t;
    this.me.y = g.y0 + (g.y1 - g.y0) * t;
    this.me.path = [];
  }
  /** how high Chad has us off the ground (miner px), for drawing */
  private gripLift(wall: number): number {
    const g = this.grip.find((q) => wall >= q.at && wall < q.at + q.ms);
    if (!g) return 0;
    const t = (wall - g.at) / g.ms;
    // a carry up keeps you high at the end; a throw comes back down
    return g.peak >= 0 ? Math.sin(t * Math.PI) * g.peak + (g.peak === 0 ? 14 * t : 0) : 14 * (1 - t) + Math.sin(t * Math.PI) * -g.peak;
  }
  /** a spot on dry land, `dist` px from Chad the way `dir` points, or as near as there is */
  private landing(dir: number, dist: number): [number, number] {
    const c = this.chad;
    for (let d = dist; d >= 4; d -= 3) {
      const x = c.x + dir * d;
      if (isLand(x, c.y) && isLand(x, c.y + 2)) return [x, c.y + 1];
    }
    return [c.x + dir * 4, c.y + 1];
  }

  /** Swings due, throws landing (ours may hit a miner), other players' throws, and the GRAB / THROW button. */
  private propsTick() {
    const wall = Date.now();
    if (this.propDue.length) {
      const due = this.propDue.filter((h) => wall >= h.at);
      this.propDue = this.propDue.filter((h) => wall < h.at);
      for (const h of due) this.propHit(h.i, h.dir);
    }
    for (const t of this.snap?.brawl?.throws ?? []) {
      const key = `${t.by}:${t.at}`;
      if (this.seenThrows.has(key)) continue;
      this.seenThrows.add(key);
      if (this.seenThrows.size > 200) this.seenThrows.clear();
      this.flights.push({ kind: t.k, x0: t.x0, y0: t.y0, x1: t.x1, y1: t.y1, at: t.at, mine: false, done: false });
    }
    for (const f of this.flights) {
      if (f.done || wall < f.at + THROW_MS) continue;
      f.done = true;
      this.fx.impact(f.x1, f.y1 - 3, wall, '#ffe9a0', 0.6);
      this.breakFx(f.kind, f.x1, f.y1, f.mine);
      if (!f.mine) continue;
      if (UNI && Math.hypot(this.chad.x - f.x1, (this.chad.y - f.y1) * 1.6) < 10) this.chadStruck();
      const b = this.snap?.brawl;
      let hit: string | null = null;
      let hd = 10;
      for (const [id, p] of this.peers) {
        const v = b?.peers[id];
        if (!b?.on || !v?.on || koAge(v, wall) >= 0) continue;
        const d = Math.hypot(p.x - f.x1, (p.y - f.y1) * 1.6);
        if (d < hd) {
          hd = d;
          hit = id;
        }
      }
      if (hit) {
        this.fx.shake(140, 1.4, wall);
        this.emit({ t: 'throwHit', target: hit, x: f.x1, y: f.y1 });
      }
    }
    this.flights = this.flights.filter((f) => !f.done || wall < f.at + THROW_MS + 200);
    if (wall - this.carryCheck > 200) {
      this.carryCheck = wall;
      const held = this.held !== null;
      const near = !held && this.onIsland && this.mode === 'island' && this.grabTarget() >= 0;
      const k = `${near}:${held}`;
      if (k !== this.carryShown) {
        this.carryShown = k;
        this.emit({ t: 'carry', near, held });
      }
    }
  }

  /** Another miner used a skill (they told the room): the same flourish on them, without a swing. */
  peerSkill(id: string, move: 'jump' | 'dash' | 'burst' | 'guard', color: string) {
    const p = this.peers.get(id);
    if (!p) return;
    const cols = [color, '#ffffff', color];
    if (move === 'jump') this.parts.burst('star', p.x, p.y - 10, 14, 30, 34, cols, 0.7);
    else if (move === 'dash') {
      this.parts.burst('dust', p.x, p.y, 10, 18, 8, ['#f2e6c8', '#d8c8a8', color], 0.5);
      this.parts.burst('star', p.x, p.y - 8, 8, 24, 10, cols, 0.5);
    } else if (move === 'burst') {
      this.parts.burst('star', p.x, p.y - 4, 24, 46, 22, cols, 0.8);
      this.parts.burst('dust', p.x, p.y, 12, 30, 8, ['#f2e6c8', '#d8c8a8'], 0.6);
    } else this.parts.burst('star', p.x, p.y - 12, 18, 22, 10, cols, 0.9);
  }

  /**
   * A Fight Club skill out in the world (the SKILLS keys on the bar): a flourish in the skill's colour, a hop or a
   * dash, then an ordinary swing. Nothing new goes over the wire: whoever it hits checks it like any swing.
   */
  skill(move: 'jump' | 'dash' | 'burst' | 'guard', color: string) {
    const wall = Date.now();
    const b = this.snap?.brawl;
    if (!this.onIsland || this.mode !== 'island' || this.myRideKind() || this.held !== null || (b && koAge(b.me, wall) >= 0)) return;
    const me = this.me;
    const now = performance.now();
    const cols = [color, '#ffffff', color];
    if (move === 'jump') {
      this.myJumpAt = 0;
      this.jump();
      this.parts.burst('star', me.x, me.y - 10, 14, 30, 34, cols, 0.7);
    } else if (move === 'dash') {
      // towards the nearest miner close by, else the way you face
      let best: { x: number } | null = null;
      let bd = 90;
      for (const p of this.peers.values()) {
        const d = Math.hypot(p.x - me.x, (p.y - me.y) * 1.4);
        if (d < bd) {
          bd = d;
          best = p;
        }
      }
      if (best && Math.abs(best.x - me.x) > 2) me.facing = best.x > me.x ? 1 : -1;
      this.lungeDir = me.facing;
      this.lungeSpeed = 150;
      this.lungeUntil = now + 300;
      this.parts.burst('dust', me.x, me.y, 10, 18, 8, ['#f2e6c8', '#d8c8a8', color], 0.5);
    } else if (move === 'burst') {
      this.parts.burst('star', me.x, me.y - 4, 24, 46, 22, cols, 0.8);
      this.parts.burst('dust', me.x, me.y, 12, 30, 8, ['#f2e6c8', '#d8c8a8'], 0.6);
      this.fx.shake(180, 1.8, wall);
    } else {
      this.parts.burst('star', me.x, me.y - 12, 18, 22, 10, cols, 0.9);
      return;
    }
    this.emit({ t: 'sfx', name: 'whoosh' });
    setTimeout(() => {
      this.lastSwingWall = 0;
      this.attack();
    }, move === 'dash' ? 300 : move === 'jump' ? 220 : 80);
  }

  attack() {
    // holding something: the swing throws it
    if (this.held !== null) return this.throwHeld();
    const b = this.snap?.brawl;
    // no swinging from a scooter or cart
    if (!b || !b.on || !this.onIsland || this.mode !== 'island' || this.myRideKind()) return;
    const wall = Date.now();
    if (koAge(b.me, wall) >= 0 || wall - this.lastSwingWall < 450) return;
    this.lastSwingWall = wall;
    const me = this.me;
    const others = [...this.peers.entries()].map(([id, p]) => ({ id, x: p.x, y: p.y, v: b.peers[id] }));
    const t = pickTarget(me, others, wall);
    if (t) me.facing = t.facing;
    // Hardhat Chad in reach (nobody else to hit): he takes it, and he will not take it lying down
    const chadHere = !t && UNI && Math.hypot(this.chad.x - me.x, (this.chad.y - me.y) * 1.4) < 13;
    if (chadHere) {
      me.facing = this.chad.x >= me.x ? 1 : -1;
      this.chad.struckDue = wall + 210;
    }
    // nobody to hit: a pot, crate or barrel in reach takes it
    const prop = t || chadHere ? -1 : this.grabTarget(15);
    if (prop >= 0) {
      const dx = this.props2[prop].x - me.x;
      if (Math.abs(dx) > 1) me.facing = dx > 0 ? 1 : -1;
      this.propDue.push({ i: prop, at: wall + 210, dir: me.facing });
    }
    const now = performance.now();
    me.path = [];
    me.target = -1;
    me.pose = 'swing';
    me.since = now;
    me.hitCycle = -1;
    me.manualUntil = now + 4000;
    this.swingUntil = now + 540;
    // a big swing: step into it, and a white arc where the pick goes
    // step in, but stop short of whoever you hit
    const foe = t ? this.peers.get(t.id) : null;
    const room = foe ? Math.max(0, Math.min(8, Math.abs(foe.x - me.x) - 12)) : 8;
    this.lungeUntil = now + (room / 60) * 1000;
    this.lungeDir = me.facing;
    this.lungeSpeed = 60;
    this.fx.slash(me.x, me.y, me.facing, wall, Boolean(t));
    if (t) this.fx.shake(140, 1.4, wall + 200);
    this.emit({ t: 'swing', target: t?.id ?? null, x: me.x, y: me.y });
    this.emit({ t: 'sfx', name: 'whoosh' });
  }

  /** Arriving on the island: the miner steps off at the helipad, and the camera goes to meet them. */
  private land() {
    const me = this.me;
    const now = performance.now();
    me.x = LANDING[0];
    me.y = LANDING[1];
    me.path = [];
    me.target = -1;
    me.pose = 'idle';
    me.since = now;
    me.facing = -1;
    // stand a moment on the pad before heading off to any spots you have picked
    me.manualUntil = now + 2500;
    this.petPos.x = me.x + 11 * ACT;
    this.petPos.y = me.y;
    this.parts.burst('dust', me.x, me.y, 10, 22, 14, ['#f2e6c8', '#d8c8a8'], 0.7);
  }
  /** Tutorial: the mining spot nearest the miner, for the arrow and the arrival check. */
  private guideClaim(): number {
    const me = this.me;
    let best = 0;
    let bd = Infinity;
    CLAIMS.forEach((cl, i) => {
      const d = Math.hypot(cl.cx - me.x, cl.cy - me.y);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  }
  private guideArrived = -1;
  /** Tutorial: a ring on the nearest spot, a bouncing arrow over it, and dots from the miner to it. */
  private drawGuide(c: Ctx, OX: number, OY: number, S: number, now: number) {
    const me = this.me;
    const i = this.guideClaim();
    const cl = CLAIMS[i];
    const here = claimAt(me.x, me.y) >= 0 || Math.hypot(cl.cx - me.x, cl.cy - me.y) < 10;
    if (here && this.guideArrived !== i) {
      this.guideArrived = i;
      this.emit({ t: 'arrived', claim: claimAt(me.x, me.y) >= 0 ? claimAt(me.x, me.y) : i });
    }
    const X = OX + cl.cx * S;
    const Y = OY + cl.cy * S;
    const pulse = (Math.sin(now / 260) + 1) / 2;
    c.save();
    // the trail of dots from the miner to the spot
    if (!here) {
      const dx = cl.cx - me.x;
      const dy = cl.cy - me.y;
      const d = Math.hypot(dx, dy);
      const n = Math.max(2, Math.floor(d / 7));
      const shift = (now / 400) % 1;
      c.fillStyle = '#ffd24a';
      for (let k = 1; k < n; k++) {
        const t = (k + shift) / n;
        if (t > 0.92) continue;
        c.globalAlpha = 0.35 + 0.55 * t;
        const r = Math.max(1.5, S * 1.1);
        c.fillRect(Math.round(OX + (me.x + dx * t) * S - r), Math.round(OY + (me.y + dy * t) * S - r), r * 2, r * 2);
      }
    }
    // the ring on the spot
    c.globalAlpha = 0.55 + 0.45 * pulse;
    c.strokeStyle = '#ffd24a';
    c.lineWidth = Math.max(2, S * 1.4);
    c.beginPath();
    c.ellipse(X, Y, (10 + pulse * 3) * S, (6 + pulse * 2) * S, 0, 0, Math.PI * 2);
    c.stroke();
    // the arrow above it, bobbing
    c.globalAlpha = 1;
    const ay = Y - (20 + Math.sin(now / 180) * 3) * S;
    const u = Math.max(1, S);
    c.fillStyle = '#1a0c10';
    c.fillRect(X - 5 * u, ay - 9 * u, 10 * u, 8 * u);
    c.fillRect(X - 8 * u, ay - 2 * u, 16 * u, 3 * u);
    c.fillRect(X - 5 * u, ay + u, 10 * u, 3 * u);
    c.fillRect(X - 2 * u, ay + 4 * u, 4 * u, 3 * u);
    c.fillStyle = '#ffd24a';
    c.fillRect(X - 4 * u, ay - 8 * u, 8 * u, 7 * u);
    c.fillRect(X - 7 * u, ay - u, 14 * u, u);
    c.fillRect(X - 5 * u, ay, 10 * u, 2 * u);
    c.fillRect(X - 3 * u, ay + 2 * u, 6 * u, 2 * u);
    c.fillRect(X - u, ay + 4 * u, 2 * u, 2 * u);
    const label = here ? 'YOU MADE IT' : 'WALK HERE';
    const fs = Math.max(1, Math.round(S * 0.8));
    const w = textWidth(label) * fs;
    c.fillStyle = 'rgba(8,13,32,0.88)';
    c.fillRect(Math.round(X - w / 2 - 3 * fs), Math.round(ay - 20 * u), Math.round(w + 6 * fs), Math.round(9 * fs));
    text(c, label, Math.round(X - w / 2), Math.round(ay - 20 * u + 2 * fs), fs, '#ffd24a');
    c.restore();
  }

  /** Dive into claim `i`, or -1 to come back up. */
  setFocus(i: number) {
    if (i === this.focus) return;
    const now = performance.now();
    if (i < 0) {
      if (this.mode === 'island') return;
      this.mode = 'exit';
      this.modeAt = now;
      this.cam.home(650);
      this.focus = -1;
      this.emit({ t: 'focus', claim: -1 });
      return;
    }
    if (!this.scenes.has(i)) this.scenes.set(i, buildScene(i));
    if (this.mode === 'closeup' || this.mode === 'enter') {
      // next/previous claim from inside: a short cut through black
      this.focus = i;
      this.visit = newVisit(Date.now());
      this.mode = 'enter';
      this.modeAt = now - 520;
    } else {
      this.focus = i;
      this.visit = newVisit(Date.now());
      this.mode = 'enter';
      this.modeAt = now;
      const c = CLAIMS[i];
      this.cam.flyTo(c.cx, c.cy, this.cam.fitZ * 4.2, 700);
    }
    this.emit({ t: 'sfx', name: 'whoosh' });
    this.emit({ t: 'focus', claim: i });
  }
  /** For screenshots and demos: 0 midnight, 0.5 noon. */
  setTime(f: number) {
    this.sky.setTime(f);
  }
  setRain(k: number) {
    (this.sky as unknown as { rainTarget: number }).rainTarget = k;
    this.sky.rain = k;
  }

  /**
   * The island is wider than the frame it opens on. While your miner stays inside the frame the
   * camera does not move; walk out onto the beach and it trails you, as it does in the lobby, then
   * settles back when you return. A pinch or drag by hand pauses it for a few seconds.
   */
  private followMe() {
    const cam = this.cam;
    if (this.mode !== 'island' || cam.mode === 'map') {
      cam.follow = false;
      return;
    }
    if (cam.flying || cam.hold || cam.manual) return;
    // like the lobby: the camera stays on your miner wherever they walk
    cam.follow = true;
    cam.setFocus(this.me.x, this.me.y - 6 * ACT);
  }

  /** WASD and the arrows walk the miner on the island, as they do in the lobby (web only). */
  private bindKeys() {
    if (typeof window === 'undefined') return;
    const MOVE = ['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd'];
    const typing = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      return Boolean(t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable));
    };
    const down = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
      const k = e.key.toLowerCase();
      if (k === 'f' && !e.repeat && this.onIsland && this.mode === 'island') {
        this.attack();
        e.preventDefault();
        return;
      }
      if (k === 'e' && !e.repeat && this.onIsland && this.mode === 'island') {
        this.ride();
        e.preventDefault();
        return;
      }
      if (k === 't' && !e.repeat && this.onIsland && this.mode === 'island') {
        this.grab();
        e.preventDefault();
        return;
      }
      if (k === ' ' && this.onIsland && this.mode === 'island') {
        if (!e.repeat) this.jump();
        e.preventDefault();
        return;
      }
      if (!MOVE.includes(k) || !this.onIsland || this.mode !== 'island') return;
      this.keys.add(k);
      e.preventDefault();
    };
    const up = (e: KeyboardEvent) => this.keys.delete(e.key.toLowerCase());
    const blur = () => this.keys.clear();
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    this.offKeys = () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }

  /** One frame of keyboard walking. Slides along the coast instead of stopping dead. */
  private keyStep(dt: number, now: number): boolean {
    const k = this.keys;
    let dx = 0;
    let dy = 0;
    if (k.has('arrowleft') || k.has('a')) dx -= 1;
    if (k.has('arrowright') || k.has('d')) dx += 1;
    if (k.has('arrowup') || k.has('w')) dy -= 1;
    if (k.has('arrowdown') || k.has('s')) dy += 1;
    // the stick: how far you push it is how fast you walk
    let pace = 1;
    if (this.stick && Math.hypot(this.stick.dx, this.stick.dy) > 0.18) {
      dx = this.stick.dx;
      dy = this.stick.dy;
      pace = Math.min(1, Math.hypot(dx, dy) * 1.15);
    }
    if ((!dx && !dy) || !this.onIsland || this.mode !== 'island') return false;
    const n = Math.hypot(dx, dy);
    const ux = dx / n;
    const uy = dy / n;
    const me = this.me;
    const ok = (x: number, y: number) => isLand(x, y) && isLand(x - 4, y) && isLand(x + 4, y);
    const rk = this.myRideKind();
    const sp = KEY_SPEED * (rk ? RIDE_K[rk] : 1);
    const nx = me.x + ux * sp * pace * dt;
    const ny = me.y + uy * sp * pace * dt;
    if (ok(nx, ny)) {
      me.x = nx;
      me.y = ny;
    } else if (ok(nx, me.y)) me.x = nx;
    else if (ok(me.x, ny)) me.y = ny;
    else return false;
    if (Math.abs(ux) > 0.25) me.facing = ux > 0 ? 1 : -1;
    me.path = [];
    me.target = -1;
    me.manualUntil = now + 8000;
    if (me.pose !== 'walk') {
      me.pose = 'walk';
      me.since = now;
    }
    // aim a little ahead, so other players see a steady walk between updates
    this.keyAim = [me.x + ux * 30, me.y + uy * 30];
    if (now - this.lastStep > 190) {
      this.lastStep = now;
      this.parts.spawn('dust', me.x - 2 * me.facing, me.y, { vx: -6 * me.facing, vz: 8, life: 0.45, c: '#e8d4b0' });
    }
    return true;
  }

  /* ------------------------------------------------------------------ */
  private resize() {
    const cssW = this.canvas.clientWidth || window.innerWidth;
    const cssH = this.canvas.clientHeight || window.innerHeight;
    const dpr = canvasDpr(cssW, cssH, this.quality ? 2.5 : 1.5);
    if (cssW !== this.W || cssH !== this.H || dpr !== this.dpr) {
      this.W = cssW;
      this.H = cssH;
      this.dpr = dpr;
      this.canvas.width = Math.round(cssW * dpr);
      this.canvas.height = Math.round(cssH * dpr);
      this.c = ctx2d(this.canvas);
    }
  }

  private revealEl(now: number) {
    const s = this.snap;
    if (!s) return -1;
    if (s.phase === 'settling') return Math.min(1300, now - s.settleStartAt);
    if (s.phase === 'reveal') return 1400 + (now - s.revealStartAt);
    return -1;
  }

  private prof(name: string, t0: number) {
    const P = (globalThis as unknown as { __galiProf?: Record<string, number> }).__galiProf;
    if (P) P[name] = (P[name] ?? 0) + performance.now() - t0;
  }

  private frame(t: number) {
    const dt = Math.min(0.1, (t - this.last) / 1000);
    this.last = t;
    const now = Date.now();
    const w0 = this.canvas.width;
    const h0 = this.canvas.height;
    this.resize();
    // a resize clears the canvas: paint that frame even when hidden, so the world never shows blank
    const resized = this.canvas.width !== w0 || this.canvas.height !== h0;
    if (!this.snap?.covered) this.perf(dt); // the 4-a-second covered pace is not a slow phone
    const s = this.snap;
    const top = Math.min(s?.view.top ?? 200, this.H * 0.45);
    const bottom = Math.min(s?.view.bottom ?? 150, this.H * 0.55);
    const band = Math.max(120, this.H - top - bottom);
    const left = Math.min(s?.view.left ?? 0, this.W * 0.4);
    const right = Math.min(s?.view.right ?? 0, this.W * 0.45);
    this.cam.setView(left, top, Math.max(160, this.W - left - right), band);
    this.followMe();
    this.cam.update(t);
    this.sky.update(dt, now, this.quality);
    if (isXmas()) (this.snow ??= new Snow()).update(dt, this.sky.wind);
    let t0 = performance.now();
    // hidden behind the lobby: keep the world thinking, skip the paint (the first uncovered frame draws it whole)
    const hidden = !!s?.covered && this.ready && !resized;
    if (!hidden) this.water?.update(now, 1 + this.sky.wind * 0.5, this.quality);
    this.prof('water', t0);
    this.parts.budget = this.quality ? 1 : 0.4;
    this.parts.update(dt, this.sky.wind);

    const c = this.c;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.imageSmoothingEnabled = false;
    const el = this.revealEl(now);
    this.think(dt, now, el);
    if (hidden) return;

    t0 = performance.now();
    if (this.mode === 'island') this.drawIsland(c, now, dt, el);
    else if (this.mode === 'closeup') this.drawCloseup(c, now, dt, el);
    else this.drawTransition(c, t, now, dt, el);
    if (this.mode === 'island') this.drawStick(c);
    this.prof('draw', t0);

    if (!this.ready) {
      this.ready = true;
      this.canvas.dataset.ready = '1';
      this.emit({ t: 'ready' });
    }
  }

  private lowWindows = 0;
  private perfFrom = performance.now() + 6000; // ignore start-up hitches
  private perf(dt: number) {
    if (performance.now() < this.perfFrom) return;
    this.fpsAcc.n++;
    this.fpsAcc.t += dt;
    if (this.fpsAcc.t < 2.5) return;
    const fps = this.fpsAcc.n / this.fpsAcc.t;
    this.fpsAcc = { n: 0, t: 0 };
    // two slow windows in a row, not one hiccup, before stepping the effects down
    this.lowWindows = fps < capFps('world') * 0.67 ? this.lowWindows + 1 : 0;
    if (this.lowWindows >= 2 && this.quality === 1) {
      this.quality = 0;
      this.emit({ t: 'perf', fps, quality: 0 });
    }
  }

  /* ---------------- simulation ---------------- */
  private think(dt: number, now: number, el: number) {
    const s = this.snap;
    const me = this.me;
    const pend = s?.pending ?? 0;
    const deployed = [...Array(BLOCKS).keys()].filter((i) => pend & (1 << i));
    // a deploy lands: flags go in claim by claim, each with a puff of dust
    if (pend !== this.prevPending) {
      const fresh = deployed.filter((i) => !(this.prevPending & (1 << i)));
      fresh.forEach((i, k) => this.planted.set(i, now + k * 45));
      if (!pend) this.planted.clear();
      this.prevPending = pend;
    }
    for (const [i, at] of this.planted) {
      if (at > 0 && now >= at) {
        const cl = CLAIMS[i];
        this.parts.burst('dust', cl.cx + 8, cl.cy, 5, 14, 10, ['#f2e6c8', '#d8c8a8'], 0.6);
        this.parts.burst('star', cl.cx + 8, cl.cy - 10, 2, 10, 14, ['#ffd84a'], 0.5);
        this.planted.set(i, -at);
      }
    }
    // live deploy feed: SOL other miners put on spots since the last pot read (cosmetic, 3 labels max)
    if (s) {
      if (s.roundId !== this.potRound) { this.potRound = s.roundId; this.potPrev = null; this.landed = []; }
      const pot = s.perBlock;
      if (this.potPrev === null || pot.some((v, i) => v !== this.potPrev![i])) {
        for (const l of landedSince(this.potPrev, pot, pend)) {
          // one label per spot: a second landing folds into the first instead of stacking
          this.landed = this.landed.filter((x) => x.i !== l.i);
          this.landed.push({ ...l, at: now });
          const cl = CLAIMS[l.i];
          this.parts.burst('dust', cl.cx + 8, cl.cy - 2, 3, 10, 8, ['#bfe9ff', '#8fb8ff'], 0.5);
        }
        this.landed = this.landed.slice(-3);
        this.potPrev = pot.slice();
      }
    }
    this.landed = this.landed.filter((l) => now - l.at < 2200);
    // During the final lock window, one mine mouth occasionally coughs dust. Cosmetic only.
    const lockAmp = s ? rumbleAmp(s.roundEndsAt - Date.now(), s.lockMs, s.phase, this.quality) : 0;
    if (lockAmp > 0 && now - this.lastRumbleDust > 480) {
      this.lastRumbleDust = now;
      const i = Math.floor(seeded(now / 480 + (s?.roundId ?? 0)) * CLAIMS.length);
      const cl = CLAIMS[i];
      this.parts.burst('dust', cl.cx + 7, cl.cy - 2, 3, 9, 8, ['#d8c8a8', '#f2e6c8'], 0.55);
    }
    // claim confirmed in the app: one coin spray from your miner
    if (shouldCelebrate(this.claimSeen, s?.claimedAt)) {
      this.claimSeen = s!.claimedAt!;
      if (this.mode === 'island') {
        this.parts.burst('coin', me.x, me.y - 14, 36, 34, 70, ['#ffd24a', '#fff1a8', '#e0a020'], 1.4);
        this.parts.burst('star', me.x, me.y - 22, 10, 30, 30, ['#ffffff', '#fff1a8'], 0.9);
        this.emit({ t: 'sfx', name: 'pop' });
      }
    }
    const w = s?.winner ?? null;
    // the camera leans in on the strike, and eases back out when the next round opens
    if (w !== null && el > 2450 && this.punched !== s!.roundId && this.mode === 'island' && !this.cam.userZoomed && this.cam.mode === 'map') {
      this.punched = s!.roundId;
      const cl = CLAIMS[w];
      const z = this.cam.fitZ * 1.7;
      // don't push the winner off the edge of the band
      this.cam.hold = true;
      this.cam.flyTo(cl.cx * 0.55 + (FIT_X + FIT_W / 2) * 0.45, cl.cy * 0.55 + (FIT_Y + FIT_H / 2) * 0.45, z, 520);
      this.emit({ t: 'sfx', name: 'whoosh' });
    } else if (this.punched >= 0 && (s?.phase === 'mining' || this.mode !== 'island') && this.punched !== -2) {
      if (!this.cam.userZoomed) this.cam.home(700);
      this.punched = -2;
    }
    // the strike pays you: coins spray out of the winning claim
    if (w !== null && el > 2550 && this.celebrated !== s!.roundId && this.mode === 'island') {
      this.celebrated = s!.roundId;
      const cl = CLAIMS[w];
      const mineWon = Boolean(pend & (1 << w));
      this.parts.burst('coin', cl.cx, cl.cy - 4, mineWon ? 40 : 14, 34, 70, ['#ffd24a', '#fff1a8', '#e0a020'], 1.4);
      this.parts.burst('star', cl.cx, cl.cy - 14, 12, 30, 30, ['#ffffff', '#fff1a8'], 0.9);
    }
    const work = el >= 0 ? [] : deployed.length ? deployed : (s?.selected ?? []);
    const goTo = (x: number, y: number, target: number) => {
      me.path = findPath(me.x, me.y, x, y);
      me.target = target;
      me.pose = 'walk';
      me.since = now;
      me.swings = 0;
    };
    const winner = s?.winner ?? null;
    const won = winner !== null && pend & (1 << winner) && el > 2600;
    // knocked down in a brawl: lie there until you stand up
    const downed = s?.brawl ? koAge(s.brawl.me, Date.now()) >= 0 : false;
    // Hardhat Chad has you: no walking off until he puts you down
    const held = downed || this.chad.angry;
    const keyed = !held && this.keyStep(dt, now);
    if (!keyed && this.keyWalk && me.pose === 'walk' && !me.path.length) {
      me.pose = 'idle';
      me.since = now;
    }
    this.keyWalk = keyed;
    if (now < this.lungeUntil && !downed) {
      const nx = me.x + this.lungeDir * this.lungeSpeed * dt;
      if (isLand(nx, me.y)) me.x = nx;
    }
    // a brawl swing (no spot to dig) ends after one stroke
    if (me.pose === 'swing' && me.target < 0 && now >= this.swingUntil) {
      me.pose = 'idle';
      me.since = now;
    }
    if (held) {
      me.path = [];
      me.target = -1;
      me.manualUntil = now + 1500;
    } else if (keyed) {
      // walking by hand: the miner goes where the keys say
    } else if (me.path.length) {
      if (this.mode === 'island' && now - this.lastStep > 190) {
        this.lastStep = now;
        this.parts.spawn('dust', me.x - 2 * me.facing, me.y, { vx: -6 * me.facing, vz: 8, life: 0.45, c: '#e8d4b0' });
      }
      const rk = this.myRideKind();
      const arrived = stepBody(me, dt, won ? 30 : WALK_SPEED * (rk ? RIDE_K[rk] : 1), now);
      if (won && me.pose === 'walk') me.pose = 'carry';
      if (me.target >= 0 && !work.includes(me.target)) {
        me.path = [];
        me.target = -1;
        me.pose = 'idle';
        me.since = now;
      } else if (arrived) {
        me.pose = me.target >= 0 ? 'swing' : 'idle';
        me.since = now;
        me.hitCycle = -1;
        if (me.target >= 0) me.facing = 1;
      }
    } else if (me.pose === 'swing' && me.target >= 0) {
      const cycle = Math.floor((now - me.since) / SWING_MS);
      const f = Math.floor(((now - me.since) % SWING_MS) / POSES.swing.ms);
      if (f >= HIT_FRAME && cycle !== me.hitCycle) {
        me.hitCycle = cycle;
        me.swings++;
        this.hits.set(me.target, now);
        if (this.mode === 'island') {
          // a soft dig, not the sharp hit: it plays on every swing while mining
          this.emit({ t: 'sfx', name: 'soil' });
          this.impact(me.x + (IMPACT[0] - ACTORS.miner.ax) * me.facing, me.y, s?.me.look ?? DEFAULT_LOOK);
        }
      }
      if (!work.includes(me.target) || me.swings >= 3) {
        const next = work.length ? work[(work.indexOf(me.target) + 1) % work.length] : -1;
        if (next >= 0 && next !== me.target) goTo(...standOf(next), next);
        else if (next < 0) goTo(HOME[0], HOME[1], -1);
        else me.swings = 0;
      }
    } else if (now < me.manualUntil) {
      // walked somewhere by hand: stay a while
    } else if (work.length) {
      goTo(...standOf(work[0]), work[0]);
    } else if (el >= 0 && Math.hypot(me.x - HOME[0], me.y - HOME[1]) > 2 && me.target >= 0) {
      goTo(HOME[0], HOME[1], -1);
    }
    const dancing = won || (s && now - s.me.emoteAt < 2200);
    if (dancing && !me.path.length && me.pose !== 'cheer') {
      me.pose = 'cheer';
      me.since = now;
    } else if (!dancing && me.pose === 'cheer' && now - me.since > POSES.cheer.n * POSES.cheer.ms) {
      me.pose = me.target >= 0 && !me.path.length ? 'swing' : 'idle';
      me.since = now;
    } else if (me.pose === 'cheer' && now - me.since > POSES.cheer.n * POSES.cheer.ms) me.since = now;

    // pet follows at heel
    const pk = s?.me.look.pet ?? null;
    if (pk) {
      const tx = me.x - 11 * ACT * me.facing;
      const ty = me.y + (petFlies(pk) ? -14 : 2) * ACT;
      this.petPos.x += (tx - this.petPos.x) * Math.min(1, dt * 3);
      this.petPos.y += (ty - this.petPos.y) * Math.min(1, dt * 3);
    }

    // walk up the University's steps and the lessons open (once, until you step away)
    if (UNI && this.mode === 'island') {
      const at = Math.abs(me.x - UNI.door[0]) < 7 && Math.abs(me.y - UNI.door[1]) < 5;
      if (at && !this.atUni) this.emit({ t: 'uni' });
      this.atUni = at;
      // walk up to Chad and he asks if you have questions; a little slack so it doesn't flicker at the edge
      const d = Math.hypot(me.x - this.chad.x, (me.y - this.chad.y) * 1.3);
      // no chat while he is fighting you, or walking back
      const downNow = s?.brawl ? koAge(s.brawl.me, Date.now()) >= 0 : false;
      const calm = !this.chad.angry && !this.chad.path.length && !downNow && Date.now() - this.chad.calmAt > 6000;
      const near = calm && (this.chadNear ? d < 34 : d < 24);
      if (near !== this.chadNear) {
        this.chadNear = near;
        this.emit({ t: 'chad', near });
      }
    }

    // tell the app where we are, a few times a second
    if (now - this.lastMe > 250) {
      this.lastMe = now;
      const end = me.path.length ? me.path[me.path.length - 1] : this.keyWalk ? this.keyAim : [me.x, me.y];
      const legacy: Pose = me.pose === 'carry' ? 'walk' : me.pose === 'cheer' ? 'idle' : me.pose;
      this.emit({ t: 'me', x: me.x, y: me.y, tx: end[0], ty: end[1], facing: me.facing, pose: legacy });
    }

    // other miners: glide toward where the network says they are
    const seen = new Set<string>();
    for (const p of s?.peers ?? []) {
      seen.add(p.id);
      let d = this.peers.get(p.id);
      if (!d) {
        d = { x: p.x, y: p.y, since: now - seeded(p.id.length) * 1000, pose: p.pose, lastSwing: -1 };
        this.peers.set(p.id, d);
      }
      const k = Math.min(1, dt * 8);
      const moving = Math.hypot(p.x - d.x, p.y - d.y) > 0.4;
      d.x += (p.x - d.x) * k;
      d.y += (p.y - d.y) * k;
      const pose: Pose = moving ? 'walk' : p.pose === 'walk' ? 'idle' : p.pose;
      if (pose !== d.pose) {
        d.pose = pose;
        d.since = now;
      }
      if (pose === 'swing' && this.mode === 'island') {
        const cycle = Math.floor((now - d.since) / SWING_MS);
        const f = Math.floor(((now - d.since) % SWING_MS) / POSES.swing.ms);
        if (f >= HIT_FRAME && cycle !== d.lastSwing) {
          d.lastSwing = cycle;
          this.impact(d.x + (IMPACT[0] - ACTORS.miner.ax) * p.facing, d.y, p.look, 0.5);
        }
      }
    }
    for (const id of [...this.peers.keys()]) if (!seen.has(id)) this.peers.delete(id);

    // the mole pops up on claims nobody picked, while a round is open
    const mo = this.mole;
    const mining = Boolean(s && s.phase === 'mining' && s.roundEndsAt - now > 5000 && this.mode === 'island');
    const UP = 2400;
    if (mo.idx < 0) {
      if (mining && now > mo.nextAt) {
        const free = [...Array(BLOCKS).keys()].filter((i) => !(pend & (1 << i)) && !s!.selected.includes(i));
        if (free.length) {
          mo.idx = free[Math.floor(Math.random() * free.length)];
          mo.start = now;
          mo.bonkedAt = -1;
          this.emit({ t: 'sfx', name: 'pop' });
        } else mo.nextAt = now + 3000;
      }
    } else {
      const age = now - mo.start;
      const bonked = mo.bonkedAt > 0;
      if ((!bonked && age > UP) || (bonked && now - mo.bonkedAt > 800) || !mining || s!.selected.includes(mo.idx)) {
        mo.idx = -1;
        mo.nextAt = now + 5000 + Math.random() * 6000;
      }
    }

    this.propsTick();
    this.chadTick(dt, now);
    this.gripTick(Date.now());
    // smoke from chimneys and the campfire, the odd firefly after dark
    if (this.mode === 'island') {
      for (const [sx, sy] of ISLE.smoke as number[][]) if (Math.random() < dt * 3) this.parts.spawn('smoke', sx + Math.random() * 2, sy, { vx: 1, vz: 6 + Math.random() * 4, life: 2.6, c: '#d8d4cc' });
      // Hardhat Chad never puts it out
      if (UNI && Math.random() < dt * 1.4) {
        const [ex, ey] = chadPx(CHAD_EMBER[0], CHAD_EMBER[1], 0);
        const k = this.chad.facing === CHAD_FACING ? 1 : -1;
        this.parts.spawn('smoke', this.chad.x + ex * k, this.chad.y + ey - 0.5, { vx: this.chad.facing * -1.5, vz: 2 + Math.random() * 2, life: 1.4, c: '#ecebe6' });
      }
      if (this.sky.night > 0.5 && Math.random() < dt * 2) {
        const pr = this.props[Math.floor(Math.random() * this.props.length)];
        if (pr) this.parts.spawn('fly', pr.x + (Math.random() - 0.5) * 16, pr.y - 4 - Math.random() * 6, { vx: Math.random() * 9, vy: Math.random() * 9, life: 5, c: '#e6ff9a' });
      }
      if (now > this.nextFish) {
        this.nextFish = now + 3500 + Math.random() * 5000;
        const fx0 = FIT_X + Math.random() * FIT_W;
        const fy0 = FIT_Y + FIT_H + 6 + Math.random() * 30;
        this.parts.spawn('ring', fx0, fy0, { life: 0.9, c: '#cfe6ff' });
        this.parts.burst('splash', fx0, fy0, 5, 14, 34, ['#ffffff', '#bfe9ff'], 0.6);
        this.parts.spawn('coin', fx0, fy0, { vz: 44, life: 0.7, c: '#ffb86b' });
      }
      for (const p of s?.peers ?? []) {
        const d = this.peers.get(p.id);
        if (d && d.pose === 'walk' && Math.random() < dt * 4) this.parts.spawn('dust', d.x - 2 * p.facing, d.y, { vx: -5 * p.facing, vz: 7, life: 0.4, c: '#e8d4b0' });
      }
      if (this.sky.rain > 0.3 && this.water && Math.random() < dt * 10 * this.sky.rain) {
        this.parts.spawn('ring', FIT_X + Math.random() * FIT_W, FIT_Y + Math.random() * FIT_H, { life: 0.7, c: '#cfe6ff' });
      }
      if (this.sky.wind > 0.9 && Math.random() < dt * 2) {
        const pr = this.props[Math.floor(Math.random() * this.props.length)];
        if (pr && /oak|palm|bush|sapling/.test(pr.s)) this.parts.spawn('leaf', pr.x, pr.y - 8, { vx: 4, vy: 2, z: 8, life: 3, c: '#6aa54a' });
      }
    }
  }

  /** Dust, chips and sparks where a pick lands. */
  private impact(x: number, y: number, look: Look, k = 1) {
    this.parts.burst('dust', x, y, Math.round(3 * k), 10, 8, ['#e8d4b0', '#cbb690'], 0.7);
    this.parts.burst('chip', x, y, Math.round(3 * k), 26, 26, ['#7d7a78', '#a09a90', '#5e5a58'], 0.7);
    if (look.glow !== 'none') this.parts.burst('spark', x, y - 3, Math.round(4 * k), 30, 22, SPARKS[look.glow], 0.55);
  }

  /* ---------------- the island ---------------- */
  private pattern(cv: HTMLCanvasElement) {
    let p = this.patterns.get(cv);
    if (!p) {
      p = this.c.createPattern(cv, 'repeat')!;
      this.patterns.set(cv, p);
    }
    return p;
  }

  private drawIsland(c: Ctx, now: number, dt: number, el: number, forClose = false) {
    const s = this.snap;
    const dpr = this.dpr;
    const cam = this.cam;
    const S = cam.z * dpr;
    let shake = 0;
    if (reducedMotion()) shake = 0;
    else if (el >= 0 && el < 1400) shake = (seeded(now / 50) - 0.5) * 2 * Math.min(1, el / 700);
    else if (el > 2500 && el < 2850) shake = (seeded(now / 40) - 0.5) * 3;
    // last seconds of a live round (the deploy lock window): a low rumble. Render-only, under 2px.
    const msLeft = s ? s.roundEndsAt - Date.now() : 0;
    const amp = s ? rumbleAmp(msLeft, s.lockMs, s.phase, this.quality) : 0;
    // Existing strike shake is map-space. Lock rumble is added AFTER zoom/DPR, so it stays <2 physical screen px.
    // Quantize after capping: strict ±1 physical canvas pixel, independent of zoom/DPR and base rounding.
    const rumblePx = amp > 0 ? Math.max(-1, Math.min(1, Math.round((seeded(now / 45) - 0.5) * 2 * amp))) : 0;
    // a fight's hit shake rides on the same map-space shake
    const [fsx, fsy] = forClose ? [0, 0] : this.fx.offset(Date.now(), reducedMotion());
    shake -= fsx;
    const OX = Math.round((cam.ox + shake * cam.z) * dpr) + rumblePx;
    const OY = Math.round((cam.oy - fsy * cam.z) * dpr);
    const DW = this.canvas.width;
    const DH = this.canvas.height;
    const water = this.water;
    const winner = s?.winner ?? null;
    const pend = s?.pending ?? 0;

    let tIs = performance.now();
    // open ocean, anchored to the map so it doesn't slide under a pan
    if (water) {
      const pat = this.pattern(water.deepFrame(now));
      pat.setTransform(new DOMMatrix([S, 0, 0, S, OX, OY]));
      c.fillStyle = pat;
      c.fillRect(0, 0, DW, DH);
      c.drawImage(water.shore, OX, OY, MAP_W * S, MAP_H * S);
    } else {
      c.fillStyle = '#123a6b';
      c.fillRect(0, 0, DW, DH);
    }
    const on = (x: number, y: number, m = 40) => {
      const X = OX + x * S;
      const Y = OY + y * S;
      return X > -m * S && Y > -m * S && X < DW + m * S && Y < DH + m * S;
    };
    // islets out at sea
    for (const [n, x, y] of FAR_ISLETS) if (on(x, y)) draw(c, n, OX + x * S, OY + y * S, S);
    // ships, with a wake
    (ISLE.ships as { kind: string; from: number; speed: number; path: number[][] }[]).forEach((sh, k) => {
      const [mx, my, dir] = shipAt(sh.path, sh.from + (now / 1000) * sh.speed);
      const bob = Math.sin(now / 420 + k * 2) > 0 ? 0 : 1;
      if (Math.random() < dt * 6) this.parts.spawn('ring', mx - dir * 8, my + 3, { life: 1.2, c: '#9fd6ee' });
      draw(c, `ship-${sh.kind}`, OX + mx * S, OY + (my + bob) * S, S, dir < 0);
    });

    this.prof('sea', tIs);
    tIs = performance.now();
    // the land (at Christmas with a dusting of snow on the open ground)
    const xmas = isXmas();
    const snowGround = xmas ? snowyIsleGround(ISLE.grid as string, ISLE.cols, ISLE.block) : null;
    if (snowGround) c.drawImage(snowGround, 0, 0, snowGround.width, snowGround.height, OX, OY, MAP_W * S, MAP_H * S);
    else blit(c, 'ground', OX, OY, MAP_W * S, MAP_H * S);
    water?.drawRiver(c, now, OX, OY, S);

    // heat: the more SOL on a claim, the warmer it glows
    if (s && el < 0) {
      const maxV = Math.max(1e-9, ...s.perBlock);
      for (let i = 0; i < BLOCKS; i++) {
        const v = s.perBlock[i] ?? 0;
        if (v <= 0 || s.selected.includes(i) || pend & (1 << i)) continue;
        const [bx, by, bw, bh] = CLAIMS[i].box;
        const f = sprite(`claim-${i}-fill`, '#ff9a3c');
        if (!f) continue;
        c.globalAlpha = 0.05 + 0.22 * Math.sqrt(v / maxV);
        c.drawImage(f, OX + bx * S, OY + by * S, bw * S, bh * S);
      }
      c.globalAlpha = 1;
    }
    // claim lighting: picked, deployed, the winner, the losers going dark
    for (let i = 0; i < BLOCKS; i++) {
      const [bx, by, bw, bh] = CLAIMS[i].box;
      const isWin = winner === i && el >= 2500;
      let tint = '';
      let fill = 0;
      let edge = 0;
      if (el >= 1400 && winner !== null && winner !== i) {
        const order = (i * 11) % BLOCKS;
        fill = Math.max(0, Math.min(1, (el - 1400 - order * 40) / 300)) * 0.62;
        tint = '#02050f';
      } else if (isWin) {
        tint = '#ffcf4a';
        fill = 0.4 + 0.18 * Math.sin(now / 140);
        edge = 1;
      } else if (el < 0 && pend & (1 << i)) {
        tint = '#ffd84a';
        fill = 0.26;
        edge = 1;
      } else if (el < 0 && s?.selected.includes(i)) {
        tint = '#5ceeff';
        fill = 0.3 + 0.1 * Math.sin(now / 260);
        edge = 0.9;
      }
      if (!tint) continue;
      const f = sprite(`claim-${i}-fill`, tint);
      if (f && fill > 0) {
        c.globalAlpha = fill;
        c.drawImage(f, OX + bx * S, OY + by * S, bw * S, bh * S);
      }
      const e = sprite(`claim-${i}-edge`, tint);
      if (e && edge > 0) {
        c.globalAlpha = edge;
        c.drawImage(e, OX + bx * S, OY + by * S, bw * S, bh * S);
      }
      c.globalAlpha = 1;
    }

    // everything that stands, sorted by where its feet are
    type Item = { z: number; f: () => void };
    const items: Item[] = [];
    const wind = this.sky.wind;
    for (const p of this.props) {
      if (!on(p.x, p.y)) continue;
      let f = 0;
      if (p.sway) {
        const v = (Math.sin(now / (650 - wind * 200) + p.x * 0.07 + p.y * 0.03) * 0.5 + 0.5) * Math.min(1, wind * 1.2);
        f = Math.min(p.n - 1, Math.round(v * (p.n - 1)));
      } else if (p.ms) f = Math.floor(now / p.ms) % p.n;
      const name = `${p.s}-${f}`;
      items.push({ z: p.y, f: () => (xmas ? drawSnowy(c, name, OX + p.x * S, OY + p.y * S, S) : draw(c, name, OX + p.x * S, OY + p.y * S, S)) });
    }
    for (let i = 0; i < BLOCKS; i++) {
      const cl = CLAIMS[i];
      const isWin = winner === i && el >= 2500;
      const hitAge = now - (this.hits.get(i) ?? 0);
      const lift = isWin ? 3 + Math.abs(Math.sin(now / 160)) * 2 : s?.selected.includes(i) ? 1 : hitAge < 160 ? 1 : 0;
      items.push({
        z: cl.cy,
        f: () => {
          draw(c, `icon-${cl.kind}`, OX + cl.cx * S, OY + (cl.cy - lift) * S, S);
          if (pend & (1 << i)) {
            const at = Math.abs(this.planted.get(i) ?? 0);
            const k = at ? Math.max(0, Math.min(1, (now - at) / 220)) : 1;
            if (k > 0) {
              const rise = Math.round((1 - k) * 10);
              c.save();
              c.beginPath();
              c.rect(OX + (cl.cx - 2) * S, OY + (cl.cy - 30) * S, 24 * S, 30 * S);
              c.clip();
              draw(c, `fx-flag-${Math.floor(now / 300) % 2}`, OX + (cl.cx + 7) * S, OY + (cl.cy - 8 + rise) * S, S);
              c.restore();
            }
          }
          if (isWin) draw(c, `fx-sparkle-${Math.floor(now / 110) % 3}`, OX + cl.cx * S, OY + (cl.cy - 10) * S, S);
        },
      });
    }
    const mo = this.mole;
    if (mo.idx >= 0) {
      const cl = CLAIMS[mo.idx];
      const age = now - mo.start;
      const UP = 2400;
      let name = moleNames.idle[Math.floor(age / moleNames.idleMs) % moleNames.idle.length];
      const u = moleNames.up;
      if (mo.bonkedAt > 0) name = moleNames.bonk;
      else if (age < u.length * moleNames.ms) name = u[Math.floor(age / moleNames.ms)];
      else if (age > UP - u.length * moleNames.ms) name = u[Math.max(0, u.length - 1 - Math.floor((age - (UP - u.length * moleNames.ms)) / moleNames.ms))];
      items.push({ z: cl.cy + 3, f: () => draw(c, name, OX + (cl.cx - 12) * S, OY + (cl.cy + 4) * S, S) });
    }
    const me = this.me;
    const look = s?.me.look ?? DEFAULT_LOOK;
    const mf = frameAt(me.pose, me.since, now);
    const bs = s?.brawl;
    const wall = Date.now();
    /** a miner in a brawl: knocked down, flashing from a hit, with its shield and HP bar */
    /** the scale miners are drawn at: half the map's (see ACT) */
    const A = S * ACT;
    const fighter = (lk: Look, pose: Pose, f: number, x: number, y: number, facing: number, v: BrawlSnap['me'] | BrawlSnap['peers'][string] | undefined, mine: boolean, jumpAt?: number, ride?: { k: RideKindView; id: number } | null) => {
      const X = OX + x * S;
      const Y = OY + y * S;
      const ko = v ? koAge(v, wall) : -1;
      const lift = ko >= 0 ? 0 : jumpLift(jumpAt, wall) + (mine ? this.gripLift(wall) : 0);
      if (ride && ko < 0) {
        // on a ride: the scooter under the miner, or the miner sitting in the cart
        const rolling = pose === 'walk';
        const up = lift + RIDE_LIFT[ride.k];
        if (ride.k === 'scoot') drawRide(c, ride.k, ride.id, X, Y - lift * A, A, facing, rolling, now, false);
        drawMiner(c, lk, 'idle', 0, X, Y, A, facing, hitFlash(v, wall) ? 0.45 : 1, up, 0);
        if (ride.k === 'cart') drawRide(c, ride.k, ride.id, X, Y - lift * A, A, facing, rolling, now, false);
      } else if (ko < 0 || !drawKo(c, lk, X, Y, A, facing, ko, wall)) {
        const sw = !mine && v && v.sw && wall - v.sw < 540 ? wall - v.sw : -1;
        const air = lift > 0 && pose !== 'walk' && sw < 0;
        const swAge = sw >= 0 ? sw : mine && wall - this.lastSwingWall < 540 ? wall - this.lastSwingWall : -1;
        drawMiner(c, lk, sw >= 0 ? 'swing' : air ? 'walk' : pose, sw >= 0 ? Math.min(5, Math.floor(sw / 90)) : air ? 2 : f, X, Y, A, facing, hitFlash(v, wall) ? 0.45 : 1, lift, swingTilt(swAge, facing));
      }
      if (bs?.on && v?.on && this.mode === 'island') {
        if (v.sh) drawShield(c, X, Y - lift * A, A, wall, v.sh);
        if (ko < 0) drawHp(c, v, X, Y, A, wall, mine);
      }
    };
    // the big digital signboard, at the miners' scale (the lobby draws it at theirs too)
    const bbLights: { x: number; y: number; r: number; c: string; k: number }[] = [];
    if (BILLBOARD && on(BILLBOARD[0], BILLBOARD[1], 80)) {
      const [bx, by] = BILLBOARD;
      items.push({ z: by, f: () => drawBillboard(c, OX + bx * S, OY + by * S, A, now, bbLights, 1) });
    }
    // Christmas: a tree in the corner of the helipad with gifts at its foot, a little under the miners' scale;
    // see-through while you stand behind it
    if (xmas && on(ISLE_TREE[0], ISLE_TREE[1], 60)) {
      const [tx, ty] = ISLE_TREE;
      const k = ACT * ISLE_TREE_K;
      const behind = Math.abs(me.x - tx) < TREE_REACH * k && me.y < ty && me.y > ty - 80 * k;
      items.push({ z: ty, f: () => drawXmasTree(c, OX + tx * S, OY + ty * S, S * k, now, bbLights, 1, behind ? 0.5 : 1) });
      for (const [gx, gy, v] of ISLE_GIFTS) items.push({ z: ty + gy * k, f: () => drawGift(c, v, OX + (tx + gx * k) * S, OY + (ty + gy * k) * S, S * k) });
    }
    // pots, crates and barrels (at the miners' scale), the ones in the air, and the one we hold
    for (let i = 0; i < this.props2.length; i++) {
      const q = this.props2[i];
      if (q.held || !on(q.x, q.y)) continue;
      const wallNow = Date.now();
      const broken = q.broke > 0 && wallNow < q.broke + PROP_BACK_MS;
      if (q.away) {
        if (broken) continue;
        q.away = false;
      }
      const w = wallNow - q.hitAt;
      const rot = !broken && w >= 0 && w < 260 ? Math.sin(w / 26) * 0.18 * (1 - w / 260) * q.dir : 0;
      items.push({ z: q.y, f: () => drawProp(c, q.kind, OX + q.x * S, OY + q.y * S, A, rot, broken) });
    }
    for (const fl of this.flights) {
      if (fl.done) continue;
      items.push({ z: fl.y0 + (fl.y1 - fl.y0) * Math.min(1, (Date.now() - fl.at) / THROW_MS) + 1, f: () => drawFlight(c, fl, Date.now(), (x) => OX + x * S, (y) => OY + y * S, A, 13) });
    }
    if (this.held !== null) {
      const hk = this.props2[this.held].kind;
      const me = this.me;
      items.push({ z: me.y + 0.5, f: () => drawProp(c, hk, OX + me.x * S, OY + (me.y - 27 * ACT) * S, A) });
    }
    // Hardhat Chad, in the middle of the campus, smoking
    if (this.chadHolds && Date.now() < this.chadHolds.until) {
      const ch = this.chad;
      const hk = this.chadHolds.kind;
      items.push({ z: ch.y + 0.5, f: () => drawProp(c, hk, OX + ch.x * S, OY + (ch.y - 28 * ACT) * S, A) });
    }
    if (UNI && on(this.chad.x, this.chad.y)) {
      const ch = this.chad;
      items.push({ z: ch.y, f: () => drawChad(c, OX + ch.x * S, OY + ch.y * S, A, ch.pose, frameAt(ch.pose, ch.since, now), now, ch.facing) });
    }
    // a dance (AURA FARMING) plays while standing; walking or swinging stops it
    const myDance = s?.me.dance ?? 0;
    const knocked = (v: Parameters<typeof koAge>[0]) => koAge(v, wall) >= 0;
    if (myDance && me.pose === 'idle' && !me.path.length && !knocked(bs?.me)) items.push({ z: me.y, f: () => drawDancer(c, look, myDance, now, OX + me.x * S, OY + me.y * S, A, me.facing) });
    else {
      const rk = this.myRideKind();
      const myRide = rk ? { k: rk, id: s?.myRide ?? 0 } : null;
      items.push({ z: me.y, f: () => fighter(look, me.pose, mf, me.x, me.y, me.facing, bs?.me, true, this.myJumpAt, myRide) });
    }
    // parked scooters and carts (a ridden one is drawn under its rider)
    for (const r of s?.rides ?? []) {
      if (r.rider !== null || !on(r.x, r.y)) continue;
      items.push({ z: r.y, f: () => drawRide(c, r.k, r.id, OX + r.x * S, OY + r.y * S, A, r.f, false, now, r.id === s?.nearRide) });
    }
    items.push({ z: me.y + 1000, f: () => { if (!s?.pending && !s?.selected.length) draw(c, 'fx-sparkle-' + (Math.floor(now / 120) % 3), OX + me.x * S, OY + (me.y + (-30 + Math.sin(now / 220) * 2) * ACT) * S, A * 0.55, false, 0.8); } });
    if (look.pet) items.push({ z: this.petPos.y + (petFlies(look.pet) ? 16 * ACT : 0), f: () => drawPet(c, look.pet!, now, OX + this.petPos.x * S, OY + this.petPos.y * S, A, me.facing) });
    for (const p of s?.peers ?? []) {
      const d = this.peers.get(p.id);
      if (!d) continue;
      const pf = frameAt(d.pose, d.since, now);
      const pd = p.dance ?? 0;
      if (pd && d.pose === 'idle' && !knocked(bs?.peers[p.id])) items.push({ z: d.y, f: () => drawDancer(c, p.look, pd, now, OX + d.x * S, OY + d.y * S, A, p.facing) });
      else {
        const pr = s?.rides?.find((r) => r.rider === p.id);
        items.push({ z: d.y, f: () => fighter(p.look, d.pose, pf, d.x, d.y, p.facing, bs?.peers[p.id], false, bs?.jumps?.[p.id], pr ? { k: pr.k, id: pr.id } : null) });
      }
      if (p.look.pet) {
        const fly = petFlies(p.look.pet);
        const px = d.x - 11 * ACT * p.facing;
        const py = d.y + (fly ? -14 : 2) * ACT;
        items.push({ z: py + (fly ? 16 * ACT : 0), f: () => drawPet(c, p.look.pet!, now, OX + px * S, OY + py * S, A, p.facing) });
      }
    }
    items.sort((a, b) => a.z - b.z);
    this.prof('ground+claims', tIs);
    tIs = performance.now();
    for (const it of items) it.f();
    this.prof('items', tIs);
    tIs = performance.now();

    this.parts.draw(c, OX, OY, S);
    if (!forClose) this.fx.draw(c, OX, OY, S, Date.now());
    if (!forClose && s?.guide && this.mode === 'island') this.drawGuide(c, OX, OY, S, now);
    if (this.quality && el < 1400) this.sky.drawShadows(c, OX, OY, S);

    // falling rock on a cave-in round
    if (el >= 0 && s?.caveIn) {
      for (let k = 0; k < 14; k++) {
        const tt = Math.max(0, el / 1000 - seeded(k + 400) * 1.2);
        const tx = MAP_W * 0.15 + seeded(k + 200) * MAP_W * 0.7;
        const ty = MAP_H * 0.25 + seeded(k + 300) * MAP_H * 0.55;
        const y = Math.min(ty, -MAP_H * 0.1 + MAP_H * 0.9 * tt * tt);
        if (tt > 0) draw(c, 'fx-rock-0', OX + tx * S, OY + y * S, S);
      }
    }

    // light: lamps, windows, the lighthouse, helmet lamps; skipped at noon
    const lights: { x: number; y: number; r: number; c: string; k: number }[] = [];
    const L = (x: number, y: number, r: number, col: string, k = 1) => lights.push({ x: OX + x * S, y: OY + y * S, r: r * S, c: col, k });
    // Hollow Night: a jack-o'-lantern beside every spot, lighting the ground orange
    if (IS_HOLLOW) {
      CLAIMS.forEach((cl, i) => {
        const px = cl.cx + 9, py = cl.cy + 7;
        drawPumpkin(c, OX + px * S, OY + py * S, S, now, i);
        L(px, py - 4, 26, PUMPKIN_LIGHT, flicker(now, i));
      });
    }
    const night = this.sky.night;
    if (night > 0.02 || this.sky.rain > 0.3) {
      for (const l of ISLE.lights as { x: number; y: number; r: number; c: string; f: number }[]) {
        const fl = 1 - l.f * 0.5 + Math.sin(now / 80 + l.x) * l.f * 0.25 + Math.random() * l.f * 0.15;
        L(l.x, l.y, l.r * fl, l.c, fl);
      }
      const addLamp = (lk: Look, pose: Pose, f: number, x: number, y: number, facing: number) => {
        const lp = lampOf(lk, pose, f, facing);
        if (lp) L(x + lp[0], y + lp[1], 22, '#fff1c8');
        const pl = petLight(lk.pet);
        if (pl) L(x - 11 * facing, y - 12, 16, pl);
      };
      addLamp(look, me.pose, mf, me.x, me.y, me.facing);
      lights.push(...bbLights);
      for (const p of s?.peers ?? []) {
        const d = this.peers.get(p.id);
        if (d) addLamp(p.look, d.pose, frameAt(d.pose, d.since, now), d.x, d.y, p.facing);
      }
    }
    if (winner !== null && el >= 2500) {
      const cl = CLAIMS[winner];
      L(cl.cx, cl.cy - 6, 70 * Math.min(1, (el - 2500) / 300), '#ffd24a');
    }
    this.prof('parts+shadows', tIs);
    tIs = performance.now();
    this.sky.applyLight(c, DW, DH, lights);
    this.prof('light', tIs);
    tIs = performance.now();
    // the lighthouse sweeps the water at night
    if (night > 0.3) {
      const lh = ISLE.lighthouse as { x: number; y: number };
      const a = now / 1600;
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.globalAlpha = night * 0.16;
      c.fillStyle = '#fff1b8';
      c.beginPath();
      const X = OX + lh.x * S;
      const Y = OY + lh.y * S;
      const R = 260 * S;
      c.moveTo(X, Y);
      c.lineTo(X + Math.cos(a - 0.09) * R, Y + Math.sin(a - 0.09) * R * 0.55);
      c.lineTo(X + Math.cos(a + 0.09) * R, Y + Math.sin(a + 0.09) * R * 0.55);
      c.closePath();
      c.fill();
      c.restore();
    }

    // the winner's beam of light
    if (winner !== null && el >= 2500) {
      const cl = CLAIMS[winner];
      const k = Math.min(1, (el - 2500) / 300);
      c.save();
      c.globalCompositeOperation = 'lighter';
      const R = 46 * S * (0.9 + 0.1 * Math.sin(now / 120));
      const gr = c.createRadialGradient(OX + cl.cx * S, OY + cl.cy * S, 0, OX + cl.cx * S, OY + cl.cy * S, R);
      gr.addColorStop(0, `rgba(255,210,74,${0.55 * k})`);
      gr.addColorStop(1, 'rgba(255,210,74,0)');
      c.fillStyle = gr;
      c.fillRect(OX + cl.cx * S - R, OY + cl.cy * S - R, R * 2, R * 2);
      draw(c, 'fx-beam-0', OX + cl.cx * S, OY + (cl.cy + 2) * S, S, false, 0.85 * k);
      c.restore();
      if (Math.random() < 0.5) this.parts.burst('star', cl.cx + (Math.random() - 0.5) * 16, cl.cy - Math.random() * 30, 1, 4, 6, ['#fff1a8', '#ffffff'], 0.9);
      if (s?.motherlode && el < 5000 && Math.random() < 0.8)
        this.parts.spawn('coin', FIT_X + Math.random() * FIT_W, cl.cy, { z: 90 + Math.random() * 60, vz: -10, life: 2.4, c: Math.random() < 0.5 ? '#ffd24a' : '#fff1a8', s: 2 });
    }

    // birds, then clouds over it all; the clouds thin as the camera comes down
    const zoomK = cam.z / cam.fitZ;
    const [bw] = [0];
    void bw;
    for (const f of this.flocks) {
      f.x += f.sp * f.dir * dt;
      if (f.x > 520) f.x = -140;
      if (f.x < -140) f.x = 520;
      for (let b = 0; b < f.n; b++) {
        const bx = f.x - f.dir * b * 9;
        const by = f.y + Math.sin(now / 700 + b) * 3 + b * 4;
        const up = Math.sin(now / 160 + b * 1.7) > 0;
        draw(c, up ? 'bird-0' : 'bird-1', OX + bx * S, OY + by * S, S, f.dir < 0, 0.9);
      }
    }
    this.plane.draw(c, OX, OY, S, now, dt, FIT_X, FIT_Y, FIT_W, FIT_H);
    const parting = el >= 1400 ? Math.max(0.1, 1 - (el - 1400) / 600) : 1;
    this.sky.drawClouds(c, OX, OY, S, Math.max(0, Math.min(1, 1.6 - zoomK * 0.6)) * parting);
    this.sky.drawRain(c, DW, DH, Math.max(1, Math.round(dpr)));
    if (xmas && this.snow) this.snow.draw(c, DW, DH, S, OX, OY, this.quality, this.sky.night);
    this.sky.drawHollow(c, DW, DH, now, dpr, { right: Math.min(s?.view.right ?? 0, this.W * 0.45) * dpr, top: Math.min(s?.view.top ?? 0, this.H * 0.3) * dpr });
    if (this.sky.lightning > 0.3) {
      c.fillStyle = `rgba(255,255,255,${(this.sky.lightning - 0.3) * 0.5})`;
      c.fillRect(0, 0, DW, DH);
    }

    this.prof('sky', tIs);
    if (forClose) return;
    tIs = performance.now();
    this.drawLabels(c, now, el, OX, OY, S);
    this.prof('labels', tIs);
  }

  /** Text on the map: region names, the SOL on each claim, solo stars, name tags. */
  private drawLabels(c: Ctx, now: number, el: number, OX: number, OY: number, S: number) {
    const s = this.snap;
    const dpr = this.dpr;
    const zoomK = this.cam.z / this.cam.fitZ;
    const fs = Math.max(1, Math.round(dpr * Math.min(2, 1.25 + (zoomK - 1) * 0.5)));
    const regionA = Math.max(0, Math.min(1, (zoomK - 1.3) * 2)) * Math.max(0, Math.min(1, 3.2 - zoomK));
    if (regionA > 0) {
      c.globalAlpha = regionA * 0.75;
      for (const [name, x, y] of REGIONS) textCentered(c, name, OX + x * S, OY + y * S, fs, '#eef4ff', 'rgba(2,5,15,0.6)');
      c.globalAlpha = 1;
    }
    // Hardhat Chad's name, once you are close enough to read it
    if (UNI && (zoomK > 1.5 || this.chad.angry)) {
      // his name, and under it the note: this one is the Darkweb Version
      const nx = OX + this.chad.x * S;
      const ny = OY + (this.chad.y - 31 * ACT) * S;
      // a dark plate behind both lines, like the YOU tag, so they read on grass, stone or a crowd
      const col = this.chad.angry ? '#ff6a5e' : '#ffd84a';
      const w = (Math.max(textWidth('HARDHAT CHAD'), textWidth('DARKWEB VERSION')) + 4) * fs;
      const X = Math.round(nx - w / 2);
      const Y = Math.round(ny - 18 * fs);
      c.fillStyle = 'rgba(7,13,32,0.88)';
      c.fillRect(X, Y, w, 16 * fs);
      c.fillStyle = col;
      c.fillRect(X, Y + 16 * fs, w, Math.max(1, fs / 2));
      textCentered(c, 'HARDHAT CHAD', nx, Y + 2 * fs, fs, col);
      textCentered(c, 'DARKWEB VERSION', nx, Y + 9 * fs, fs, '#c9a4ff');
    }
    // while you stand by him, tell the app where his head is: his speech bubble (ui/University.tsx) hangs off it
    if (UNI && this.chadNear) {
      const hx = Math.round((OX + this.chad.x * S) / dpr);
      const hy = Math.round((OY + (this.chad.y - 31 * ACT) * S - 20 * fs) / dpr);
      if (Math.abs(hx - this.chadAt[0]) > 1 || Math.abs(hy - this.chadAt[1]) > 1) {
        this.chadAt = [hx, hy];
        this.emit({ t: 'chadAt', x: hx, y: hy });
      }
    }
    const winner = s?.winner ?? null;
    if (s && (el < 0 || el < 2500)) {
      const solo = s.solo;
      for (let i = 0; i < BLOCKS; i++) {
        const cl = CLAIMS[i];
        const v = s.perBlock[i] ?? 0;
        const mine = Boolean(s.pending & (1 << i));
        const picked = s.selected.includes(i);
        const star = Boolean(solo & (1 << i)) && !(el >= 1400 && winner !== null && winner !== i);
        const zoomedIn = this.cam.z / this.cam.fitZ >= 1.4;
        if (!(s.amounts || zoomedIn) || (v <= 0 && !mine && !picked)) {
          if (star) text(c, '*', Math.round(OX + (cl.cx + 5) * S), Math.round(OY + (cl.cy - 14) * S), fs, '#ffd84a', '#3a1d00');
          continue;
        }
        const t = fmtAmt(v);
        const w = (textWidth(t) + 4) * fs;
        const h = 8 * fs;
        const X = Math.round(OX + cl.cx * S - w / 2);
        const Y = Math.round(OY + (cl.cy + 5) * S);
        c.fillStyle = mine ? '#ffd84a' : '#2a4480';
        c.fillRect(X - fs, Y - fs, w + 2 * fs, h + 2 * fs);
        c.fillStyle = 'rgba(7,13,32,0.9)';
        c.fillRect(X, Y, w, h);
        text(c, t, X + 2 * fs, Y + Math.round(1.5 * fs), fs, v > 0 ? (mine ? '#ffd84a' : '#bfe9ff') : '#6f82b0');
        if (star) text(c, '*', X + w + 2 * fs, Y - 4 * fs, fs, '#ffd84a', '#3a1d00');
      }
    }
    // live deploy feed labels: "+0.12" on a dark plate, rising over the spot for ~2s (readable on any terrain)
    for (const l of this.landed) {
      const age = now - l.at;
      const cl = CLAIMS[l.i];
      const k = Math.max(fs + 1, Math.round(fs * 1.6));
      const t = `+${fmtAmt(l.add)}`;
      const w = (textWidth(t) + 4) * k;
      const h = 8 * k;
      const X = Math.round(OX + (cl.cx + 6) * S - w / 2);
      const Y = Math.round(OY + (cl.cy - 24) * S - Math.min(age, 1200) / 40 * fs);
      c.globalAlpha = Math.max(0, Math.min(1, (2200 - age) / 700));
      c.fillStyle = '#ffffff';
      c.fillRect(X - k, Y - k, w + 2 * k, h + 2 * k);
      c.fillStyle = 'rgba(7,13,32,0.95)';
      c.fillRect(X, Y, w, h);
      text(c, t, X + 2 * k, Y + Math.round(1.5 * k), k, '#7fe3ff', '#02050f');
    }
    c.globalAlpha = 1;
    // name tags
    const bsT = s?.brawl;
    const ORE1 = 'OWN 1 ORE';
    const tag = (label: string, x: number, y: number, col: string, emoji: string | null, lift = false, ore1 = false) => {
      const w = (textWidth(label) + 4) * fs;
      // the "Own at least 1 ORE" badge: a gold pill after the name, the pair centred over the miner
      const bw = ore1 ? (textWidth(ORE1) + 4) * fs : 0;
      const gap = ore1 ? fs : 0;
      const X = Math.round(OX + x * S - (w + gap + bw) / 2);
      const Y = Math.round(OY + (y - (lift ? 34 : 31) * ACT) * S - 9 * fs);
      c.fillStyle = 'rgba(7,13,32,0.85)';
      c.fillRect(X, Y, w, 8 * fs);
      c.fillStyle = col;
      c.fillRect(X, Y + 8 * fs, w, Math.max(1, fs / 2));
      text(c, label, X + 2 * fs, Y + Math.round(1.5 * fs), fs, col);
      if (ore1) {
        const BX = X + w + gap;
        c.fillStyle = '#2a1400';
        c.fillRect(BX - Math.max(1, fs / 2), Y - Math.max(1, fs / 2), bw + 2 * Math.max(1, fs / 2), 8 * fs + 2 * Math.max(1, fs / 2));
        c.fillStyle = '#ffcf4a';
        c.fillRect(BX, Y, bw, 8 * fs);
        text(c, ORE1, BX + 2 * fs, Y + Math.round(1.5 * fs), fs, '#070d20');
      }
      if (emoji) {
        c.font = `${Math.round(10 * fs)}px sans-serif`;
        c.textAlign = 'center';
        c.fillText(emoji, X + (w + gap + bw) / 2, Y - 2 * fs);
      }
    };
    const me = this.me;
    tag('YOU', me.x, me.y, '#ffcf4a', s && now - s.me.emoteAt < 2500 ? s.me.emoji : null, Boolean(bsT?.on && bsT.me.on), Boolean(s?.me.ore1));
    for (const p of s?.peers ?? []) {
      const d = this.peers.get(p.id);
      if (!d) continue;
      // other people's names only once you've zoomed in, or when they wave
      if (zoomK < 1.5 && !p.emoji) continue;
      const near = Math.hypot(d.x - me.x, d.y - me.y) < 28;
      tag(`${p.name}${near ? ' - TAP' : ''}`, d.x, d.y, p.tone === 'bot' ? '#8ea2cc' : p.tone === 'verified' ? '#14f195' : '#f2f5ff', p.emoji, Boolean(bsT?.on && bsT.peers[p.id]?.on), Boolean(p.ore1));
    }
  }

  /* ---------------- inside a claim ---------------- */
  private closeupGeom() {
    const cam = this.cam;
    const dpr = this.dpr;
    const vw = cam.vw;
    const vh = cam.vh;
    // whole device pixels per art pixel where the screen allows it; a fraction on
    // small or low-density screens rather than a scene too small to read
    const raw = Math.min(vw / 168, vh / (SH - 44)) * dpr;
    const s = raw >= 3 ? Math.floor(raw) : Math.max(1, raw);
    const ox = Math.round(cam.vx * dpr + (vw * dpr) / 2 - SCENE_CX * s);
    const oy = Math.round(cam.vy * dpr + (vh * dpr - (SH - 40) * s) / 2 - 20 * s);
    return { s, ox, oy };
  }

  private drawCloseup(c: Ctx, now: number, dt: number, el: number) {
    const s = this.snap;
    const sc = this.scenes.get(this.focus);
    if (!sc || !this.visit) return;
    const { s: S, ox, oy } = this.closeupGeom();
    const DW = this.canvas.width;
    const DH = this.canvas.height;
    const deep = sc.biome.deep[2];
    c.fillStyle = deep;
    c.fillRect(0, 0, DW, DH);
    const i = sc.i;
    const lights = drawScene(
      c,
      sc,
      this.visit,
      {
        now,
        dt,
        el,
        winner: s?.winner ?? null,
        sol: s?.perBlock[i] ?? 0,
        mine: s?.mine[i] ?? 0,
        picked: Boolean(s?.selected.includes(i)),
        deployed: Boolean(s && s.pending & (1 << i)),
        solo: Boolean(s && s.solo & (1 << i)),
        look: s?.me.look ?? DEFAULT_LOOK,
        night: this.sky.night,
        skyAmbient: this.sky.ambient(),
        wind: this.sky.wind,
        quality: this.quality,
      },
      ox,
      oy,
      S,
      this.parts,
      (n) => this.emit({ t: 'sfx', name: n }),
    );
    this.parts.draw(c, ox, oy, S);
    this.sky.applyLight(c, DW, DH, lights, 0, paintUnderground(sc, ox, oy, S, DW, DH, this.sky.ambient()));
    // edge vignette so the diorama sits in the screen rather than on it
    const g = c.createLinearGradient(0, 0, DW, 0);
    g.addColorStop(0, 'rgba(0,0,0,0.18)');
    g.addColorStop(0.12, 'rgba(0,0,0,0)');
    g.addColorStop(0.88, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.18)');
    c.fillStyle = g;
    c.fillRect(0, 0, DW, DH);
  }

  /** Dive in or climb out: the camera flies, then the picture dissolves in pixel blocks. */
  private drawTransition(c: Ctx, t: number, now: number, dt: number, el: number) {
    const k = (t - this.modeAt) / (this.mode === 'enter' ? 760 : 700);
    const DW = this.canvas.width;
    const DH = this.canvas.height;
    if (k >= 1) {
      this.mode = this.mode === 'enter' ? 'closeup' : 'island';
      if (this.mode === 'island') this.visit = null;
      if (this.mode === 'closeup') this.drawCloseup(c, now, dt, el);
      else this.drawIsland(c, now, dt, el);
      return;
    }
    // how much of the close-up shows: none until the fly-in is well under way
    const reveal = this.mode === 'enter' ? Math.max(0, Math.min(1, (k - 0.45) / 0.5)) : Math.max(0, Math.min(1, 1 - k / 0.55));
    if (reveal < 1) this.drawIsland(c, now, dt, el, true);
    if (reveal <= 0) return;
    if (!this.layer || this.layer.width !== DW || this.layer.height !== DH) {
      this.layer = makeCanvas(DW, DH);
      this.mask = makeCanvas(Math.ceil(DW / (8 * this.dpr)), Math.ceil(DH / (8 * this.dpr)));
    }
    const lg = ctx2d(this.layer);
    lg.globalCompositeOperation = 'source-over';
    lg.clearRect(0, 0, DW, DH);
    this.drawCloseup(lg, now, dt, el);
    // an ordered-dither dissolve, in chunky blocks, radiating from the centre
    const m = this.mask!;
    const mg = ctx2d(m);
    mg.clearRect(0, 0, m.width, m.height);
    mg.fillStyle = '#000';
    const BY = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
    for (let y = 0; y < m.height; y++)
      for (let x = 0; x < m.width; x++) {
        const dx = (x - m.width / 2) / m.width;
        const dy = (y - m.height / 2) / m.height;
        const th = (BY[(y & 3) * 4 + (x & 3)] / 16) * 0.55 + Math.hypot(dx, dy) * 0.9;
        if (th < reveal * 1.45) mg.fillRect(x, y, 1, 1);
      }
    lg.globalCompositeOperation = 'destination-in';
    lg.imageSmoothingEnabled = false;
    lg.drawImage(m, 0, 0, m.width, m.height, 0, 0, m.width * 8 * this.dpr, m.height * 8 * this.dpr);
    c.drawImage(this.layer, 0, 0);
  }

  /* ---------------- input ---------------- */
  private bindInput() {
    const cv = this.canvas;
    cv.style.touchAction = 'none';
    const pos = (e: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    // PC: no browser menu over the map
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('pointerdown', (e) => {
      const p = pos(e);
      const sb = this.stickBase();
      if (sb && !this.stick && this.mode === 'island' && e.pointerType !== 'mouse' && Math.hypot(p.x - sb.x, p.y - sb.y) < sb.r * 1.4) {
        cv.setPointerCapture?.(e.pointerId);
        this.stick = { id: e.pointerId, dx: 0, dy: 0 };
        this.stickMove(p.x, p.y);
        return;
      }
      this.mouseTap = e.pointerType === 'mouse';
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      cv.setPointerCapture?.(e.pointerId);
      this.pointers.set(e.pointerId, { x: p.x, y: p.y, x0: p.x, y0: p.y, t0: performance.now() });
      this.moved = false;
      this.longPressed = false;
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        this.cancelPress();
      } else if (this.pointers.size === 1 && this.mode === 'island') {
        this.cancelPress();
      }
    });
    cv.addEventListener('pointermove', (e) => {
      if (this.stick && this.stick.id === e.pointerId) return this.stickMove(pos(e).x, pos(e).y);
      const q = this.pointers.get(e.pointerId);
      if (!q) return;
      const p = pos(e);
      const dx = p.x - q.x;
      const dy = p.y - q.y;
      q.x = p.x;
      q.y = p.y;
      if (Math.hypot(p.x - q.x0, p.y - q.y0) > 9) {
        this.moved = true;
        this.cancelPress();
      }
      if (this.mode !== 'island') return;
      if (this.pointers.size === 2 && this.pinch) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        this.cam.zoomAt(mx, my, d / this.pinch.d);
        this.cam.pan(mx - this.pinch.mx, my - this.pinch.my);
        this.pinch = { d, mx, my };
      } else if (this.moved) this.cam.pan(dx, dy); // the wider map can be looked over at any zoom
    });
    const up = (e: PointerEvent) => {
      if (this.stick && this.stick.id === e.pointerId) {
        this.stick = null;
        return;
      }
      const q = this.pointers.get(e.pointerId);
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      this.cancelPress();
      if (!q || this.longPressed) return;
      const dt = performance.now() - q.t0;
      const dx = q.x - q.x0;
      if (this.mode === 'closeup' && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(q.y - q.y0) * 1.5 && dt < 600) {
        // swipe between claims
        const next = (this.focus + (dx < 0 ? 1 : BLOCKS - 1)) % BLOCKS;
        this.setFocus(next);
        return;
      }
      if (this.moved || dt > 600 || this.pointers.size > 0) return;
      this.tap(q.x, q.y);
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', (e) => {
      if (this.stick && this.stick.id === e.pointerId) this.stick = null;
      this.pointers.delete(e.pointerId);
      this.pinch = null;
      this.cancelPress();
    });
    cv.addEventListener(
      'wheel',
      (e) => {
        if (this.mode !== 'island') return;
        e.preventDefault();
        const r = cv.getBoundingClientRect();
        this.cam.zoomAt(e.clientX - r.left, e.clientY - r.top, wheelZoom(e));
      },
      { passive: false },
    );
  }
  /** Where the walking stick sits (CSS px), when the app wants one: touch screens, on the island. */
  private stickBase(): { x: number; y: number; r: number } | null {
    const st = this.snap?.stick;
    if (!st || !this.onIsland) return null;
    return { x: st.left, y: this.H - st.bottom, r: 50 };
  }
  private stickMove(x: number, y: number) {
    const b = this.stickBase();
    if (!this.stick || !b) return;
    let dx = (x - b.x) / b.r;
    let dy = (y - b.y) / b.r;
    const d = Math.hypot(dx, dy);
    if (d > 1) {
      dx /= d;
      dy /= d;
    }
    this.stick.dx = dx;
    this.stick.dy = dy;
  }
  private drawStick(c: Ctx) {
    const b = this.stickBase();
    if (!b) {
      this.stick = null;
      return;
    }
    const d = this.dpr;
    const on = Boolean(this.stick);
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = on ? 0.8 : 0.45;
    c.fillStyle = 'rgba(8,13,32,0.55)';
    c.beginPath();
    c.arc(b.x * d, b.y * d, b.r * d, 0, Math.PI * 2);
    c.fill();
    c.lineWidth = 2 * d;
    c.strokeStyle = '#ffd24a';
    c.stroke();
    const kx = b.x + (this.stick?.dx ?? 0) * b.r * 0.62;
    const ky = b.y + (this.stick?.dy ?? 0) * b.r * 0.62;
    c.fillStyle = '#ffd24a';
    c.beginPath();
    c.arc(kx * d, ky * d, 20 * d, 0, Math.PI * 2);
    c.fill();
    c.restore();
  }
  private cancelPress() {
    if (this.pressTimer) clearTimeout(this.pressTimer);
    this.pressTimer = null;
  }
  private cancelTap() {
    if (this.tapTimer) clearTimeout(this.tapTimer);
    this.tapTimer = null;
  }
  /** A single tap on a spot picks or unpicks it. Ignored while a round is being revealed. */
  private pick(hit: number) {
    this.tapTimer = null;
    if (this.mode !== 'island' || this.revealEl(Date.now()) >= 0) return;
    const cl = CLAIMS[hit];
    this.parts.burst('star', cl.cx, cl.cy, 8, 30, 20, ['#5ceeff', '#ffffff'], 0.6);
    this.emit({ t: 'toggle', claim: hit });
  }

  private tap(x: number, y: number) {
    const now = Date.now();
    const s = this.snap;
    if (this.mode === 'closeup') {
      // tap your miner for a cheer; anything else, nothing
      const { s: S, ox, oy } = this.closeupGeom();
      const v = this.visit;
      if (v) {
        const px = (ox + v.me.x * S) / this.dpr;
        const py = (oy + v.me.y * S) / this.dpr;
        if (Math.abs(x - px) < 16 && y < py + 4 && y > py - 40) this.emit({ t: 'emote' });
      }
      return;
    }
    if (this.mode !== 'island') return;
    const [mx, my] = this.cam.toMap(x, y);
    // double tap on open ground zooms in or back out. On a spot it is just two taps: no dive.
    if (this.cam.mode === 'map' && !this.mouseTap && now - this.lastTap.t < 280 && this.lastTap.hit < 0 && Math.hypot(x - this.lastTap.x, y - this.lastTap.y) < 24) {
      this.lastTap.t = 0;
      this.cancelTap();
      if (this.cam.userZoomed) this.cam.home(360);
      else {
        this.cam.userZoomed = true;
        this.cam.flyTo(mx, my, Math.max(this.cam.fitZ * 2.4, this.cam.z * 1.6), 360);
      }
      return;
    }
    this.lastTap = { t: now, x, y, hit: -1 };
    const hitR = 11;
    // you, then other miners
    if (Math.abs(mx - this.me.x) < 8 * ACT && my < this.me.y + 2 && my > this.me.y - 24 * ACT) return this.emit({ t: 'emote' });
    for (const p of s?.peers ?? []) {
      const d = this.peers.get(p.id);
      if (d && Math.abs(mx - d.x) < 8 * ACT && my < d.y + 2 && my > d.y - 24 * ACT) return this.emit({ t: 'peer', id: p.id });
    }
    // Hardhat Chad, or the University's door
    if (UNI && ((!this.chad.angry && Math.abs(mx - this.chad.x) < 7 && my < this.chad.y + 3 && my > this.chad.y - 16) || (Math.abs(mx - UNI.door[0]) < 6 && my < UNI.door[1] + 2 && my > UNI.door[1] - 14))) return this.emit({ t: 'uni' });
    // the notice board beside him: the miners' tips
    if (UNI && Math.abs(mx - UNI.board[0]) < 8 && my < UNI.board[1] + 2 && my > UNI.board[1] - 14) return this.emit({ t: 'uni', tab: 'tips' });
    const hit = claimForTap(mx, my);
    const el = this.revealEl(now);
    if (hit >= 0) {
      this.lastTap.hit = hit;
      const mo = this.mole;
      if (mo.idx === hit && mo.bonkedAt < 0 && el < 0) {
        const cl = CLAIMS[hit];
        if (Math.hypot(mx - (cl.cx - 12), my - (cl.cy + 2)) < hitR + 6) {
          mo.bonkedAt = now;
          this.parts.burst('star', cl.cx - 12, cl.cy - 6, 6, 24, 18, ['#ffd84a', '#ffffff'], 0.6);
          this.emit({ t: 'bonk' });
          return;
        }
      }
      // wait out the double-tap window, then count it as a pick
      this.cancelTap();
      this.tapTimer = setTimeout(() => this.pick(hit), 260);
      return;
    }
    // open ground or sea: walk to the nearest dry land (a tap on a phone). On PC you walk with WASD and a
    // left click there swings.
    if (this.mouseTap) return this.attack();
    if (this.chad.angry) return;
    const [gx, gy] = toLand(mx, my);
    this.me.path = findPath(this.me.x, this.me.y, gx, gy);
    this.me.target = -1;
    this.me.pose = 'walk';
    this.me.since = now;
    this.me.manualUntil = now + 8000;
    this.parts.spawn('ring', gx, gy, { life: 0.5, c: '#ffffff' });
  }
}

export type { Snapshot, EngineEvent, PeerView };
export { has, drawCanvas };

/**
 * Hardhat Chad: a miner like everyone else (the same body, hardhat and overalls), with round yellow shades,
 * a cigarette he never puts out and the ORE logo on his bib. `u` is the miners' scale; `f` the idle frame.
 */
function drawChad(c: Ctx, X: number, Y: number, u: number, pose: Pose, f: number, now: number, facing: number) {
  drawMiner(c, CHAD_LOOK, pose, f, X, Y, u, facing);
  // the idle breath drops the head and body a pixel on frames 2 and 3
  const bob = pose === 'idle' && f >= 2 ? 1 : 0;
  const px = (fx: number, fy: number, col: string) => {
    const dx = fx - 10;
    const x = facing < 0 ? -dx - 1 : dx;
    c.fillStyle = col;
    c.fillRect(Math.round(X + x * u), Math.round(Y + (fy - 25 + bob) * u), Math.ceil(u), Math.ceil(u));
  };
  // shades: two round yellow lenses on a dark bridge
  px(11, 9, '#2a2410');
  for (const lx of [9, 12]) {
    px(lx, 9, '#ffd84a');
    px(lx + 1, 9, '#f0c020');
    px(lx, 10, '#c89a10');
    px(lx + 1, 10, '#a07a10');
  }
  // the cigarette, from the corner of his mouth
  px(14, 12, '#f4f0e6');
  px(15, 12, '#f4f0e6');
  px(CHAD_EMBER[0], CHAD_EMBER[1], Math.sin(now / 340) > 0.2 ? '#ffb040' : '#e0601e');
  // the ORE logo on his bib: a ring with a slash
  for (const [lx, ly] of [[10, 17], [11, 17], [9, 18], [11, 18], [12, 18], [9, 19], [10, 19], [12, 19], [10, 20], [11, 20]] as [number, number][]) px(lx, ly, '#ffffff');
}
