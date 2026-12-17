/**
 * The lobby, drawn and walked: one canvas, one loop.
 *
 * A pixel town every player shares: a plaza with a fountain in the middle, a pier to
 * Gali Island on the east shore, the Cave Run mouth under the cliff in the north west,
 * and the market hall in the north east. Everyone is a miner you can see walking about.
 * Tap or drag to walk. Walk into a door to go through it.
 *
 * What is where, and the way across it, lives in game/lobbyMap.ts. This file draws it
 * and moves the people in it. It reuses the island's atlas, miner, pets, sky and
 * particles, so your miner looks the same here as everywhere else.
 *
 * It tells the app three things: where your miner is (to share), that you walked through a
 * door, and a few sounds.
 */
import { canvasDpr, reducedMotion } from './screen';
import { capFps, pacer } from './pace';
import { wheelZoom } from './screen';
import { draw, has, makeCanvas, ctx2d, rect, sprite, text, textCentered, textWidth, loadAtlas, type Ctx } from './art';
import { drawMiner, drawPet, frameAt, lampOf, stepBody, type Body , drawDancer, isDance } from './actors';
import { Particles } from './particles';
import { Sky } from './sky';
import { drawPumpkin, flicker, PUMPKIN_LIGHT } from './hollow';
import { IS_HOLLOW } from '../game/season';
import { isXmas } from '../game/xmas';
import { XMAS_GIFTS, GIFT_BACK_MS } from '../game/xmasGifts';
import { drawCandyCane, drawGift, drawSnowy, drawXmasTree, LOBBY_AIR_STRINGS, LOBBY_CANES, LOBBY_GIFTS, LOBBY_ROOF_STRINGS, LOBBY_TREE, lobbyXmasLayer, Snow, TREE_REACH } from './xmasArt';
import type { BrawlSnap, Look, Pose, RideKindView, RideView } from './types';
import { drawRide, RIDE_LIFT } from './rideArt';
import { drawFlight, drawProp, isProp, THROW_MS, type Flight, type PropKind } from './carry';
import { drawSnowball, drawSnowPile, SNOW_CD_MS, SNOW_PILE_MS, SNOW_RANGE, snowballAt, snowFlightMs, type Snowball } from './snowball';
import { drawBillboard, drawVending } from './marketArt';
import { drawHp, drawKo, drawShield, FightFx, hitFlash, jumpLift, koAge, pickTarget, swingTilt } from './brawlfx';
import { paintFightclubStreet, STREET_H, STREET_LIGHTS, STREET_W } from './fightclubStreet';
import { FLAG_H, FLAG_W, paintFlag, ARENA_FLAGS, ARENA_TORCHES, paintColosseum, paintPotw, paintSign, paintSmash, POTW_H, POTW_W, paintSolBase, paintSolLogo, SIGN_H, SIGN_W, SMASH_COLORS, SMASH_DIM, SOL_BASE, SOL_LOGO } from './lobbyArt';
import { CLIFF, DOORS, PAVILIONS, SMASH_HEAL, SMASHABLES, STRUCTURES, doorAt, GRASS, HALL, LCOLS, LH, LROWS, LT, LW, lidx, lobbyMap, lobbyPath, PLANK, PLAZA, ROAD, SAND, SPAWNS, standable, tileCentre, tileOf, WATER, type DoorId } from '../game/lobbyMap';

export type LobbyEvent =
  | { t: 'ready' }
  | { t: 'me'; x: number; y: number; tx: number; ty: number; facing: 1 | -1; pose: string }
  | { t: 'door'; id: DoorId }
  | { t: 'dance-off' }
  | { t: 'peer'; id: string }
  | { t: 'sfx'; name: 'step' | 'door' | 'pop' | 'swing' | 'poof' | 'toss' }
  /** Christmas: we threw a snowball (target: the miner it hits, or null), for the room to see it fly */
  | { t: 'snowball'; x0: number; y0: number; x1: number; y1: number; target: string | null }
  /** your miner swung its pickaxe; target is the player it hit, if any */
  | { t: 'swing'; target: string | null; x: number; y: number }
  /** your miner jumped */
  | { t: 'jump' }
  /** your miner broke a pot or crate: give back this much HP */
  | { t: 'heal'; hp: number }
  /** your miner broke a pot or crate (for the daily quest) */
  | { t: 'smash' }
  /** Christmas: your miner smashed a town gift (the app asks the server for the candy cane) */
  | { t: 'gift'; id: string }
  /** your miner cracked an ore vein: this much XP */
  | { t: 'xp'; n: number }
  /** E: get on the nearest ride, or off the one you're on */
  | { t: 'ride' }
  /** we threw a pot, crate or barrel (for the room to see it fly) */
  | { t: 'throw'; kind: PropKind; x0: number; y0: number; x1: number; y1: number }
  /** our throw landed on a miner */
  | { t: 'throwHit'; target: string; x: number; y: number }
  /** something to grab is in reach, or we are holding one: the GRAB / THROW button */
  | { t: 'carry'; near: boolean; held: boolean };

export interface LobbyPeerView {
  id: string;
  name: string;
  x: number;
  y: number;
  tx: number;
  ty: number;
  f: 1 | -1;
  p: string;
  look: Look;
  say: string | null;
  emoji: string | null;
  /** the ride they are on */
  rd?: number | null;
  /** shows the "Own at least 1 ORE" badge (game/oneOre.ts) */
  o1?: boolean;
}
export interface LobbySnap {
  peers: LobbyPeerView[];
  /** my own "Own at least 1 ORE" badge */
  meO1?: boolean;
  say: string | null;
  emoji: string | null;
  dance?: number;
  brawl?: BrawlSnap;
  /** the lobby's Player of the Week board: the most XP gained since Monday */
  potw?: { name: string; level: number; gain: number } | null;
  /** the rides that show, parked or ridden */
  rides?: RideView[];
  /** the ride you are on, and the free one within reach (it gets a bobbing marker) */
  myRide?: number | null;
  nearRide?: number | null;
}
export interface LobbyOpts {
  /** the phone app: another screen hides the lobby completely, so it only ticks over */
  rest?: boolean;
  spawn: 'start' | DoorId;
  /** web, after a page refresh: start on this map spot instead of the spawn (ignored if nobody can stand there) */
  at?: { x: number; y: number } | null;
  /** CSS pixels the header covers, and the bottom panel covers */
  top: number;
  bottom: number;
  /** CSS pixels a desktop side rail and side panel cover; the view centres between them */
  left?: number;
  right?: number;
  /** false on a mouse-and-keyboard browser: no on-screen stick (WASD and click-to-walk instead) */
  touch?: boolean;
  /** true while another screen (the arena, Cave Run, a mini game) is open over the lobby: it hears no keys
   * and walks through no doors, so keys meant for that screen cannot walk the hidden miner into a door */
  away?: boolean;
  /** Christmas gifts: gift id -> when it comes back for you (ms), from the server */
  gifts?: Record<string, number>;
}

const SPEED = 58;
/** riding: a cart rolls at about 1.9x walking, a scooter 2.1x (game/rideRules.ts RIDE_SPEED) */
const RIDE_SPEED: Record<RideKindView, number> = { cart: 110, scoot: 122 };
const seeded = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
/** Anything a swing can break, with where its feet are (map px) and what breaking it gives. */
interface Tgt {
  kind: 'pot' | 'crate' | 'barrel' | 'bush' | 'stone' | 'boulder' | 'vein' | 'gift';
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  hitAt: number;
  dir: number;
  broke: number;
  /** ms before it grows back */
  back: number;
  heal: number;
  xp: [number, number] | null;
  /** the decor sprite, for bushes and stones */
  decor?: string;
  /** picked up: in your hands, or away being thrown until it grows back home */
  held?: boolean;
  away?: boolean;
  /** the structure's tile, for ore veins */
  sx?: number;
  sy?: number;
  /** Christmas gifts: which one, and its paper */
  gift?: string;
  paper?: number;
}
const decorKind = (s: string): 'bush' | 'stone' | 'boulder' | null => (s.includes('bush') ? 'bush' : s.includes('boulder') ? 'boulder' : s.includes('stone') ? 'stone' : null);
/** Every smashable in the lobby: the placed pots and crates, the small bushes and stones, and the ore veins. */
function buildTargets(): Tgt[] {
  const base = { hitAt: 0, dir: 1, broke: 0 };
  const out: Tgt[] = SMASHABLES.map((sm) => ({ ...base, kind: sm.kind, x: sm.x * LT + 8, y: sm.y * LT + 14, hp: sm.hp, maxHp: sm.hp, back: SMASH_BACK_MS, heal: SMASH_HEAL[sm.kind], xp: null }));
  for (const d of lobbyMap().decor) {
    const k = decorKind(d.s);
    if (!k) continue;
    // the same spot the ground used to paint it at
    const x = d.x * LT + 8 + Math.floor((seeded(d.x * 3 + d.y) - 0.5) * 6);
    const y = d.y * LT + 12 + Math.floor(seeded(d.x + d.y * 5) * 3);
    const hp = k === 'boulder' ? 2 : 1;
    out.push({ ...base, kind: k, x, y, hp, maxHp: hp, back: 25_000, heal: 5, xp: null, decor: d.s });
  }
  for (const st of STRUCTURES)
    if (st.kind === 'ore-vein') out.push({ ...base, kind: 'vein', x: (st.at[0] + 0.5) * LT, y: (st.at[1] + 1) * LT - 1, hp: 5, maxHp: 5, back: 120_000, heal: 0, xp: [1, 10], sx: st.at[0], sy: st.at[1] });
  // Christmas: the town gifts (shown only while the Christmas look is on). Two hits: a shake, then they burst.
  for (const g of XMAS_GIFTS) out.push({ ...base, kind: 'gift', x: g.x * LT + 8, y: g.y * LT + 14, hp: 2, maxHp: 2, back: GIFT_BACK_MS, heal: 0, xp: null, gift: g.id, paper: g.paper });
  return out;
}

const SMASH_HEAL_OF: Record<PropKind, number> = { pot: SMASH_HEAL.pot, crate: SMASH_HEAL.crate, barrel: SMASH_HEAL.barrel };
/** how long a smashed pot or crate stays rubble before it grows back (ms) */
const SMASH_BACK_MS = 18000;
/** the lobby's terrain by tile, for painting its Christmas snow layer */
const xmasTerrainAt = (tx: number, ty: number) => (tx < 0 || ty < 0 || tx >= LCOLS || ty >= LROWS ? WATER : lobbyMap().terrain[lidx(tx, ty)]);
/** The Gali Fightclub stands where the arena was (`?oldarena=1` on the web brings the colosseum back, see ui/BrawlOre.tsx). */
const FIGHTCLUB = !(typeof window !== 'undefined' && /[?&]oldarena=1\b/.test(window.location?.search ?? ''));
/**
 * The street Fightclub is wider than the old arena's footprint: it sits this many px west of the footprint's centre,
 * so its brick wall stops short of the cave road (lobbyMap FIGHTCLUB_BLOCK) and its west end runs off the map.
 */
const FIGHTCLUB_SHIFT = -26;
const DOOR_COLOR: Record<DoorId, string> = { island: '#3de0c8', cave: '#ff9a3d', market: '#b86bff', tunnel: '#ff9a3d', pot: '#ffcf4a', crash: '#3de0c8', arena: '#ff4f5e' };

interface Walker extends Body {
  tx: number;
  ty: number;
  lastTx: number;
  lastTy: number;
  fp: string;
}
interface Item {
  y: number;
  draw: () => void;
}

/** The sky's clouds are laid out for the island; the lobby map is about 2.5x wider, so spread and enlarge them. */
const CLOUD_KX = 2.4;
const CLOUD_KY = 3.4;
const CLOUD_S = 1.9;

export class LobbyEngine {
  private c: Ctx;
  private dpr = 1;
  private W = 1;
  private H = 1;
  private z = 3;
  private zoomK = 1;
  private cam = { x: 0, y: 0 };
  private sky = new Sky();
  private parts = new Particles();
  private ground: HTMLCanvasElement | null = null;
  private mini: HTMLCanvasElement | null = null;
  private shimmer: { x: number; y: number; ph: number }[] = [];
  private pondPads: { x: number; y: number }[] = [];
  private raf = 0;
  private last = 0;
  private ready = false;
  private snap: LobbySnap = { peers: [], say: null, emoji: null };
  private peers = new Map<string, Walker & { view: LobbyPeerView }>();
  private me: Walker;
  private mySayAt = 0;
  private myEmojiAt = 0;
  private lastSay: string | null = null;
  private lastEmoji: string | null = null;
  private pointers = new Map<number, { x: number; y: number; x0: number; y0: number; t0: number }>();
  private pinch = 0;
  private steering = false;
  /** the last press came from a mouse (PC): no click-to-walk */
  private mouseTap = false;
  private steerAt = 0;
  private keys = new Set<string>();
  private keyAt = 0;
  /** the on-screen stick: which finger holds it, and how far it is pushed (-1..1) */
  private stick: { id: number; dx: number; dy: number } | null = null;
  private direct = false;
  private tapMark: { x: number; y: number; at: number } | null = null;
  private leaving: { id: DoorId; at: number; sent: boolean } | null = null;
  private born = 0;
  private lastStep = 0;
  private lastEmit = 0;
  private lastEmitKey = '';
  private lastBeat = 0;
  private quality = 1;
  /** Christmas: the falling snow (made the first time it is needed) */
  private snow: Snow | null = null;
  private fpsAcc = { n: 0, t: 0 };
  private minimapRect = { x: 0, y: 0, w: 1, h: 1 };
  private flagFrames = 1;
  /**
   * A film camera, for recording the trailer. When set, the view goes exactly where it says (no follow, no clamp)
   * and the touch controls it names step aside. The app never sets it.
   */
  director: { x: number; y: number; z?: number; hide?: { stick?: boolean; mini?: boolean; signs?: boolean } } | null = null;
  /** Brawl: when the current swing ends, the last stand-up and hit we reacted to */
  private swingUntil = 0;
  private lastSwingWall = 0;
  private lastRs = -1;
  private lastHit = 0;
  private peerHits = new Map<string, number>();
  /** when our own jump started (wall ms) */
  private myJumpAt = 0;
  /** fight effects, the lunge of a swing, and what HP and swings we last saw */
  private fx = new FightFx();
  /** each smashable's state, only on this phone: hits left, when it last got hit and when it broke */
  private smash: Tgt[] = buildTargets();
  private smashDue: { i: number; at: number; dir: number }[] = [];
  /** grab and throw: what we hold (an index into smash), throws in the air, and what the button shows */
  private held: number | null = null;
  private flights: Flight[] = [];
  private seenThrows = new Set<string>();
  /** Christmas snowballs in the air (ours and other miners'), who wears snow on their head since when ('me' is us) */
  private snowballs: Snowball[] = [];
  private snowHeads = new Map<string, number>();
  private lastSnowball = 0;
  /** the mouse over the map (PC), where Z aims a snowball */
  private hover: { x: number; y: number } | null = null;
  private carryShown = '';
  private carryCheck = 0;
  private lungeUntil = 0;
  private lungeDir = 0;
  /** pixels a second for the lunge: a swing's small step, or a skill's dash */
  private lungeSpeed = 60;
  private myHp = 100;
  private myKo = 0;
  private peerSeen = new Map<string, { hp: number; sw: number; ko: number }>();
  private onKey = (e: KeyboardEvent) => this.key(e, true);
  private onKeyUp = (e: KeyboardEvent) => this.key(e, false);

  constructor(
    private canvas: HTMLCanvasElement,
    private emit: (e: LobbyEvent) => void,
    private look: Look,
    private opts: LobbyOpts,
  ) {
    this.c = ctx2d(canvas);
    let [sx, sy] = tileCentre(...SPAWNS[opts.spawn]);
    const at = opts.at;
    if (at && at.x > 0 && at.x < LW && at.y > 0 && at.y < LH && standable(lobbyMap(), at.x, at.y) && !doorAt(at.x, at.y)) [sx, sy] = [at.x, at.y];
    this.me = { x: sx, y: sy, path: [], pose: 'idle', since: 0, facing: 1, tx: sx, ty: sy, lastTx: sx, lastTy: sy, fp: '' };
    this.cam = { x: sx, y: sy };
    this.bindInput();
    (globalThis as unknown as { __galiLobby?: LobbyEngine }).__galiLobby = this;
  }

  setLook(l: Look) {
    this.look = l;
  }
  setOpts(o: Partial<LobbyOpts>) {
    this.opts = { ...this.opts, ...o };
    if (o.gifts) this.syncGifts(o.gifts);
    if (o.away) {
      this.keys.clear();
      this.me.path = [];
    }
  }
  /** The server's word on which gifts are still away for you, and until when. */
  private syncGifts(back: Record<string, number>) {
    const now = Date.now();
    for (const st of this.smash) {
      if (st.kind !== 'gift' || !st.gift) continue;
      const at = back[st.gift] ?? 0;
      if (at > now) st.broke = at - st.back;
      else if (st.broke > 0 && now < st.broke + st.back) st.broke = 0;
    }
  }
  /** A line over your miner's head (the app's answer to a gift: "+1 candy cane"). */
  note(text: string, color: string) {
    const now = Date.now();
    this.fx.say(this.me.x, this.me.y - 50, text, color, now);
    if (color === '#ff6a8a') this.parts.burst('star', this.me.x, this.me.y - 30, 8, 16, 24, ['#ff4a5a', '#ffffff', '#ffd24a'], 0.7);
  }
  push(s: LobbySnap) {
    this.snap = s;
    this.syncPeers(s.peers);
    if (s.brawl) this.brawlEvents(s.brawl);
    if (s.say && s.say !== this.lastSay) this.mySayAt = Date.now();
    this.lastSay = s.say;
    if (s.emoji && s.emoji !== this.lastEmoji) this.myEmojiAt = Date.now();
    this.lastEmoji = s.emoji;
  }
  /** Brawl: react to what changed (a hit taken, standing up after a knockdown, a hit landing on someone). */
  private brawlEvents(b: BrawlSnap) {
    const me = this.me;
    // the arena shares the brawl state: its hits and stand-ups are not the lobby's, so only note them
    if (this.opts.away) {
      this.lastRs = b.me.rs;
      this.lastHit = b.me.hit;
      return;
    }
    if (this.lastRs < 0) this.lastRs = b.me.rs;
    if (b.me.rs !== this.lastRs) {
      this.lastRs = b.me.rs;
      // stand up back at the lobby's start, inside a shield
      const [sx, sy] = tileCentre(...SPAWNS.start);
      me.x = sx;
      me.y = sy;
      me.path = [];
      me.tx = sx;
      me.ty = sy;
      this.parts.burst('dust', sx, sy, 10, 22, 14, ['#f2e6c8', '#d8c8a8'], 0.7);
    }
    const wall = Date.now();
    if (b.me.hit && b.me.hit !== this.lastHit) {
      this.lastHit = b.me.hit;
      // knocked back, away from the swing
      const dx = me.x - b.me.hx;
      const d = Math.abs(dx) || 1;
      const m = lobbyMap();
      for (let i = 0; i < 12; i++) {
        const nx = me.x + dx / d;
        if (!standable(m, nx, me.y)) break;
        me.x = nx;
      }
      me.path = [];
      this.parts.burst('star', me.x, me.y - 14, 8, 26, 22, ['#ffffff', '#ffd84a', '#ff8a70'], 0.5);
      this.fx.hit(me.x, me.y, Math.max(0, this.myHp - b.me.hp), wall, true);
      this.fx.shake(200, 2.2, wall);
      this.emit({ t: 'sfx', name: 'pop' });
    }
    if (b.me.ko && !this.myKo) this.fx.ko(me.x, me.y, wall);
    this.myKo = b.me.ko;
    this.myHp = b.me.hp;
    for (const [id, v] of Object.entries(b.peers)) {
      const seen = this.peerSeen.get(id);
      const p = this.peers.get(id);
      if (seen && p) {
        if (v.hit && v.hit !== (this.peerHits.get(id) ?? 0) && wall - v.hit < 800) {
          this.parts.burst('star', p.x, p.y - 14, 8, 26, 22, ['#ffffff', '#ffd84a', '#ff8a70'], 0.5);
          this.fx.hit(p.x, p.y, Math.max(0, seen.hp - v.hp), wall, false);
        }
        if (v.sw && v.sw !== seen.sw && wall - v.sw < 300) this.fx.slash(p.x, p.y, p.facing, v.sw, false);
        if (v.ko && !seen.ko) this.fx.ko(p.x, p.y, wall);
      }
      if (v.hit) this.peerHits.set(id, v.hit);
      this.peerSeen.set(id, { hp: v.hp, sw: v.sw, ko: v.ko });
    }
    if (this.peerHits.size > 200) this.peerHits.clear();
    if (this.peerSeen.size > 200) this.peerSeen.clear();
  }

  /** Swing your pickaxe (F, or the FIGHT button). Hits the nearest fair fighter in reach, if any. */
  /** The ride you are on, if any. */
  private myRideKind(): RideKindView | null {
    const id = this.snap.myRide;
    if (id === null || id === undefined) return null;
    return this.snap.rides?.find((r) => r.id === id)?.k ?? null;
  }
  private speedOf(kind: RideKindView | null | undefined) {
    return kind ? RIDE_SPEED[kind] : SPEED;
  }
  private peerRideKind(v: LobbyPeerView): RideKindView | null {
    if (v.rd === null || v.rd === undefined) return null;
    return this.snap.rides?.find((r) => r.id === v.rd)?.k ?? null;
  }
  /** E or the RIDE button: the app decides (it knows which ride is free and near). */
  ride() {
    if (this.leaving || this.opts.away) return;
    this.emit({ t: 'ride' });
  }

  /** T or the GRAB button: pick up the pot, crate or barrel in reach, or throw the one you hold. */
  grab() {
    if (this.leaving || this.opts.away || this.myRideKind()) return;
    if (this.held !== null) return this.throwHeld();
    const i = this.grabTarget();
    if (i < 0) return;
    const st = this.smash[i];
    st.held = true;
    st.away = true;
    this.held = i;
    const dx = st.x - this.me.x;
    if (Math.abs(dx) > 2) this.me.facing = dx > 0 ? 1 : -1;
    this.parts.burst('dust', st.x, st.y, 5, 14, 8, ['#f2e6c8', '#d8c8a8'], 0.4);
    this.emit({ t: 'sfx', name: 'pop' });
  }
  /** The nearest whole pot, crate or barrel in reach, or -1. */
  private grabTarget(): number {
    const me = this.me;
    const now = Date.now();
    let best = -1;
    let bd = 27;
    this.smash.forEach((st, i) => {
      if (!isProp(st.kind) || st.held || (st.broke > 0 && now < st.broke + st.back)) return;
      const d = Math.hypot(st.x - me.x, (st.y - 2 - me.y) * 1.4);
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
    const st = this.smash[i];
    const kind = st.kind as PropKind;
    const me = this.me;
    const wall = Date.now();
    const b = this.snap.brawl;
    let x1 = me.x + me.facing * 64;
    let y1 = me.y + 2;
    let bd = 96;
    for (const p of this.peers.values()) {
      const v = b?.peers[p.view.id];
      if (!b?.on || !v?.on || koAge(v, wall) >= 0) continue;
      const dx = p.x - me.x;
      const dy = p.y - me.y;
      if (Math.sign(dx) !== me.facing || Math.abs(dy) > 34) continue;
      const d = Math.hypot(dx, dy);
      if (d < bd) {
        bd = d;
        x1 = p.x;
        y1 = p.y;
      }
    }
    x1 = Math.max(8, Math.min(LW - 8, x1));
    y1 = Math.max(8, Math.min(LH - 8, y1));
    this.held = null;
    st.held = false;
    // it breaks where it lands, then grows back at home after the usual wait
    st.broke = wall + THROW_MS;
    this.flights.push({ kind, x0: me.x, y0: me.y, x1, y1, at: wall, mine: true, done: false });
    me.pose = 'swing';
    me.since = performance.now();
    this.swingUntil = performance.now() + 360;
    this.emit({ t: 'throw', kind, x0: me.x, y0: me.y, x1, y1 });
    this.emit({ t: 'sfx', name: 'swing' });
  }
  /** Throws land: they break, and ours may hit a miner (Brawl rules) and heal us like any smash. */
  private landFlights() {
    const wall = Date.now();
    for (const t of this.snap.brawl?.throws ?? []) {
      const key = `${t.by}:${t.at}`;
      if (this.seenThrows.has(key)) continue;
      this.seenThrows.add(key);
      if (this.seenThrows.size > 200) this.seenThrows.clear();
      this.flights.push({ kind: t.k, x0: t.x0, y0: t.y0, x1: t.x1, y1: t.y1, at: t.at, mine: false, done: false });
    }
    for (const f of this.flights) {
      if (f.done || wall < f.at + THROW_MS) continue;
      f.done = true;
      this.parts.burst('chip', f.x1, f.y1 - 6, 16, 46, 34, SMASH_COLORS[f.kind], 0.8);
      this.parts.burst('dust', f.x1, f.y1, 8, 22, 10, ['#f2e6c8', '#d8c8a8'], 0.6);
      this.fx.impact(f.x1, f.y1 - 6, wall, '#ffe9a0', 0.8);
      this.emit({ t: 'sfx', name: 'pop' });
      if (!f.mine) continue;
      this.fx.say(f.x1, f.y1 - 22, 'SMASH!', '#ffcf4a', wall);
      this.emit({ t: 'smash' });
      this.emit({ t: 'heal', hp: SMASH_HEAL_OF[f.kind] });
      // whoever it lands on takes the hit
      const b = this.snap.brawl;
      let hit: string | null = null;
      let hd = 20;
      for (const p of this.peers.values()) {
        const v = b?.peers[p.view.id];
        if (!b?.on || !v?.on || koAge(v, wall) >= 0) continue;
        const d = Math.hypot(p.x - f.x1, (p.y - f.y1) * 1.6);
        if (d < hd) {
          hd = d;
          hit = p.view.id;
        }
      }
      if (hit) {
        this.fx.shake(140, 1.4, wall);
        this.emit({ t: 'throwHit', target: hit, x: f.x1, y: f.y1 });
      }
    }
    this.flights = this.flights.filter((f) => !f.done || wall < f.at + THROW_MS + 200);
    // the GRAB / THROW button: only tell the app when it changes
    if (wall - this.carryCheck > 200) {
      this.carryCheck = wall;
      const held = this.held !== null;
      const near = !held && !this.myRideKind() && this.grabTarget() >= 0;
      const k = `${near}:${held}`;
      if (k !== this.carryShown) {
        this.carryShown = k;
        this.emit({ t: 'carry', near, held });
      }
    }
  }

  private peerById(id: string) {
    return this.peers.get(id) ?? [...this.peers.values()].find((q) => q.view.id === id);
  }

  /**
   * Christmas: throw a snowball (Z on a PC, the SNOW button on a phone). On a PC it goes where the mouse points;
   * otherwise at the nearest miner ahead, or a few steps the way we face. Fun only: no damage, nothing to win.
   */
  snowball() {
    if (!isXmas() || this.opts.away || this.leaving || this.held !== null) return;
    const wall = Date.now();
    if (wall - this.lastSnowball < SNOW_CD_MS) return;
    const b = this.snap.brawl;
    if (b && koAge(b.me, wall) >= 0) return;
    this.lastSnowball = wall;
    const me = this.me;
    let target: string | null = null;
    let x1 = me.x + me.facing * 90;
    let y1 = me.y;
    const aim = this.hover ? this.worldAt(this.hover.x, this.hover.y) : null;
    if (aim) {
      // a miner under the mouse is hit; otherwise it lands on the spot (as far as a snowball reaches)
      let best = 26;
      for (const p of this.peers.values()) {
        const d = Math.hypot(aim[0] - p.x, aim[1] - (p.y - 12));
        if (d < best && Math.hypot(p.x - me.x, p.y - me.y) <= SNOW_RANGE + 20) {
          best = d;
          target = p.view.id;
          x1 = p.x;
          y1 = p.y;
        }
      }
      if (!target) {
        const dx = aim[0] - me.x;
        const dy = aim[1] - me.y;
        const k = Math.min(1, SNOW_RANGE / Math.max(1, Math.hypot(dx, dy)));
        x1 = me.x + dx * k;
        y1 = me.y + dy * k;
      }
    } else {
      let best = Infinity;
      for (const p of this.peers.values()) {
        const dx = p.x - me.x;
        const dy = p.y - me.y;
        const d = Math.hypot(dx, dy);
        if (d > SNOW_RANGE || Math.abs(dy) > 70 || (Math.abs(dx) > 8 && Math.sign(dx) !== me.facing)) continue;
        const score = d + Math.abs(dy) * 0.5;
        if (score < best) {
          best = score;
          target = p.view.id;
          x1 = p.x;
          y1 = p.y;
        }
      }
    }
    x1 = Math.max(8, Math.min(LW - 8, x1));
    y1 = Math.max(8, Math.min(LH - 8, y1));
    if (Math.abs(x1 - me.x) > 2) me.facing = x1 > me.x ? 1 : -1;
    const x0 = me.x + me.facing * 4;
    const y0 = me.y;
    this.snowballs.push({ x0, y0, x1, y1, at: wall, dur: snowFlightMs(Math.hypot(x1 - x0, y1 - y0)), target, done: false });
    me.pose = 'swing';
    me.since = performance.now();
    this.swingUntil = performance.now() + 300;
    this.emit({ t: 'snowball', x0: Math.round(x0), y0: Math.round(y0), x1: Math.round(x1), y1: Math.round(y1), target });
    this.emit({ t: 'sfx', name: 'toss' });
  }

  /** Another miner threw a snowball (they told the room). `target` is 'me', another miner's id, or null. */
  peerSnowball(from: string, x0: number, y0: number, x1: number, y1: number, target: string | null) {
    if (!isXmas() || this.snowballs.length > 40) return;
    const p = this.peerById(from);
    // start from where we see them, so the throw leaves their hands
    if (p) {
      x0 = p.x + p.facing * 4;
      y0 = p.y;
      p.pose = 'swing';
      p.since = performance.now();
    }
    const wall = Date.now();
    this.snowballs.push({ x0, y0, x1, y1, at: wall, dur: snowFlightMs(Math.hypot(x1 - x0, y1 - y0)), target, done: false });
  }

  /** Where a snowball lands now: on its target as we see them, or the spot it was thrown at. */
  private snowTo(s: Snowball): { x: number; y: number; hit: boolean } {
    if (s.target === 'me') return { x: this.me.x, y: this.me.y, hit: true };
    const p = s.target ? this.peerById(s.target) : undefined;
    return p ? { x: p.x, y: p.y, hit: true } : { x: s.x1, y: s.y1, hit: false };
  }

  private landSnowballs() {
    if (!this.snowballs.length && !this.snowHeads.size) return;
    const wall = Date.now();
    for (const s of this.snowballs) {
      if (s.done || wall < s.at + s.dur) continue;
      s.done = true;
      const to = this.snowTo(s);
      const y = to.y - (to.hit ? 16 : 0);
      this.parts.burst('dust', to.x, y, 12, 26, 18, ['#ffffff', '#e8f4ff', '#cfe6ff'], 0.7);
      this.parts.burst('star', to.x, y - 2, 6, 18, 22, ['#ffffff', '#bfe2ff'], 0.5);
      if (to.hit && s.target) this.snowHeads.set(s.target === 'me' ? 'me' : this.peerById(s.target)?.view.id ?? s.target, wall);
      // a soft poof, only for throws near us
      if (Math.hypot(to.x - this.me.x, to.y - this.me.y) < 260) this.emit({ t: 'sfx', name: 'poof' });
    }
    this.snowballs = this.snowballs.filter((s) => !s.done);
    for (const [id, at] of this.snowHeads) if (wall - at > SNOW_PILE_MS) this.snowHeads.delete(id);
  }

  /** Another miner used a skill (they told the room): the same flourish on them, without a swing. */
  peerSkill(id: string, move: 'jump' | 'dash' | 'burst' | 'guard', color: string) {
    const p = [...this.peers.values()].find((q) => q.view.id === id) ?? this.peers.get(id);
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
    if (this.leaving || this.myRideKind() || this.held !== null || (b && koAge(b.me, wall) >= 0)) return;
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
    this.emit({ t: 'sfx', name: 'swing' });
    setTimeout(() => {
      this.lastSwingWall = 0;
      this.attack();
    }, move === 'dash' ? 300 : move === 'jump' ? 220 : 80);
  }

  attack() {
    // holding something: the swing throws it
    if (this.held !== null) return this.throwHeld();
    const b = this.snap.brawl;
    // no swinging from a ride
    if (!b || !b.on || this.leaving || this.myRideKind()) return;
    const wall = Date.now();
    if (koAge(b.me, wall) >= 0 || wall - this.lastSwingWall < 450) return;
    this.lastSwingWall = wall;
    const me = this.me;
    const others = [...this.peers.values()].map((p) => ({ id: p.view.id, x: p.x, y: p.y, v: b.peers[p.view.id] }));
    const t = pickTarget(me, others, wall);
    if (t) me.facing = t.facing;
    // nobody to hit: a pot or crate in reach takes it instead
    const prop = t ? -1 : this.smashTarget();
    if (prop >= 0) {
      const dx = this.smash[prop].x - me.x;
      if (Math.abs(dx) > 2) me.facing = dx > 0 ? 1 : -1;
      this.smashDue.push({ i: prop, at: wall + 210, dir: me.facing });
    }
    const now = performance.now();
    me.path = [];
    me.tx = me.x;
    me.ty = me.y;
    me.pose = 'swing';
    me.since = now;
    this.swingUntil = now + 540;
    // a big swing: step into it, and a white arc where the pick goes
    // step in, but stop short of whoever you hit
    const foe = t ? this.peers.get(t.id) : null;
    const room = foe ? Math.max(0, Math.min(8, Math.abs(foe.x - me.x) - 12)) : 8;
    this.lungeUntil = now + (room / 60) * 1000;
    this.lungeDir = me.facing;
    this.lungeSpeed = 60;
    this.fx.slash(me.x, me.y, me.facing, wall, Boolean(t) || prop >= 0);
    if (t) this.fx.shake(140, 1.4, wall + 200);
    this.emit({ t: 'swing', target: t?.id ?? null, x: me.x, y: me.y });
    this.emit({ t: 'sfx', name: 'swing' });
  }

  /** The nearest whole smashable in reach (pots, crates, bushes, stones, ore veins), the side you face first, or -1. */
  private smashTarget(): number {
    const me = this.me;
    const now = Date.now();
    let best = -1;
    let bd = Infinity;
    const xmas = isXmas();
    this.smash.forEach((st, i) => {
      if (st.held || (st.broke > 0 && now < st.broke + st.back)) return;
      if (st.kind === 'gift' && !xmas) return;
      const dx = st.x - me.x;
      const dy = (st.y - 2 - me.y) * 1.4;
      const reach = st.kind === 'vein' ? 30 : 27;
      const d = Math.hypot(dx, dy) + (Math.sign(dx || me.facing) !== me.facing ? 6 : 0);
      if (Math.hypot(dx, dy) < reach && d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  }

  /** Jump (Space, or the JUMP button). A swing at you mid-air misses. */
  jump() {
    const wall = Date.now();
    const b = this.snap.brawl;
    if (this.leaving || wall - this.myJumpAt < 600 || (b && koAge(b.me, wall) >= 0)) return;
    this.myJumpAt = wall;
    this.parts.burst('dust', this.me.x, this.me.y, 5, 14, 8, ['#f2e6c8', '#d8c8a8'], 0.4);
    this.emit({ t: 'jump' });
  }

  /** Walk to a door (the buttons in the app use this). */
  goTo(id: DoorId) {
    const d = DOORS.find((k) => k.id === id);
    if (!d) return;
    const [x, y] = tileCentre(d.x + Math.floor(d.w / 2), d.y + Math.floor(d.h / 2));
    this.walkTo(x, y);
  }

  async start(atlasUrl: string) {
    await loadAtlas(atlasUrl);
    this.flagFrames = Math.max(1, [0, 1, 2, 3, 4, 5].filter((k) => has(`fx-flag-${k}`)).length);
    this.buildGround();
    this.born = performance.now();
    this.last = performance.now();
    const due = pacer('world');
    const loop = (t: number) => {
      this.raf = requestAnimationFrame(loop);
      if (this.opts.rest && t - this.last < 250) return;
      if (!due(t)) return;
      this.frame(t);
    };
    this.raf = requestAnimationFrame(loop);
  }
  stop() {
    cancelAnimationFrame(this.raf);
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKey);
      window.removeEventListener('keyup', this.onKeyUp);
    }
  }

  /* ------------------------------------------------------------------ */
  /* the ground, painted once                                            */
  /* ------------------------------------------------------------------ */
  private buildGround() {
    const m = lobbyMap();
    const cv = makeCanvas(LW, LH);
    const g = ctx2d(cv);
    const T = LT;
    const px = (x: number, y: number, w: number, h: number, col: string) => {
      g.fillStyle = col;
      g.fillRect(x, y, w, h);
    };
    const GR = ['#69a846', '#5f9d41', '#74b34e', '#6aa944'];
    const at = (tx: number, ty: number) => (tx < 0 || ty < 0 || tx >= LCOLS || ty >= LROWS ? WATER : m.terrain[lidx(tx, ty)]);

    for (let ty = 0; ty < LROWS; ty++)
      for (let tx = 0; tx < LCOLS; tx++) {
        const t = at(tx, ty);
        const x = tx * T;
        const y = ty * T;
        const n = (k: number) => seeded(tx * 31 + ty * 57 + k * 13.7);
        if (t === WATER) {
          px(x, y, T, T, '#2f7fc4');
          for (let k = 0; k < 3; k++) px(x + Math.floor(n(k) * 12), y + Math.floor(n(k + 5) * 14), 4, 1, '#3a8fd6');
          for (let k = 0; k < 2; k++) px(x + Math.floor(n(k + 9) * 12), y + Math.floor(n(k + 3) * 14), 3, 1, '#2a72b0');
        } else if (t === SAND) {
          px(x, y, T, T, '#e6d29a');
          for (let k = 0; k < 7; k++) px(x + Math.floor(n(k) * 15), y + Math.floor(n(k + 4) * 15), 1, 1, k % 2 ? '#d6c084' : '#f2e2b0');
        } else if (t === PLAZA) {
          px(x, y, T, T, (tx + ty) % 2 ? '#bab3a7' : '#b1aa9e');
          px(x, y + T - 1, T, 1, '#9d968a');
          px(x + T - 1, y, 1, T, '#9d968a');
          px(x, y, T, 1, '#cbc5ba');
          for (let k = 0; k < 4; k++) px(x + Math.floor(n(k) * 14), y + Math.floor(n(k + 6) * 14), 2, 1, k % 2 ? '#a39c90' : '#c4beb2');
        } else if (t === ROAD) {
          px(x, y, T, T, '#c9a572');
          for (let k = 0; k < 9; k++) px(x + Math.floor(n(k) * 15), y + Math.floor(n(k + 4) * 15), k % 3 === 0 ? 2 : 1, 1, k % 2 ? '#b38f5e' : '#dcbb88');
        } else if (t === CLIFF || t === HALL) {
          px(x, y, T, T, '#4d4858');
        } else if (t === PLANK) {
          px(x, y, T, T, '#2f7fc4');
        } else {
          const base = GR[Math.floor(n(1) * 4)];
          px(x, y, T, T, base);
          for (let k = 0; k < 5; k++) px(x + Math.floor(n(k + 2) * 15), y + Math.floor(n(k + 8) * 14), 1, 2, k % 2 ? '#55903a' : '#82c25a');
        }
      }
    // foam where water meets land
    for (let ty = 0; ty < LROWS; ty++)
      for (let tx = 0; tx < LCOLS; tx++) {
        if (at(tx, ty) !== WATER) continue;
        const x = tx * T;
        const y = ty * T;
        if (at(tx - 1, ty) !== WATER && at(tx - 1, ty) !== PLANK) px(x, y, 2, T, '#cfeaff');
        if (at(tx + 1, ty) !== WATER && at(tx + 1, ty) !== PLANK) px(x + T - 2, y, 2, T, '#cfeaff');
        if (at(tx, ty - 1) !== WATER && at(tx, ty - 1) !== PLANK) px(x, y, T, 2, '#cfeaff');
        if (at(tx, ty + 1) !== WATER && at(tx, ty + 1) !== PLANK) px(x, y + T - 2, T, 2, '#cfeaff');
        if (seeded(tx * 3 + ty * 7) < 0.1) this.shimmer.push({ x: x + 3, y: y + 5, ph: seeded(tx + ty * 9) * 6.28 });
        else if (seeded(tx * 5 + ty * 3) < 0.07) this.shimmer.push({ x: x + 6, y: y + 10, ph: seeded(tx * 2 + ty) * 6.28 });
      }

    // lily pads on the pond
    for (let k = 0; k < 9; k++) {
      const x = (8 + Math.floor(seeded(k * 4.3) * 13)) * T + 4;
      const y = (37 + Math.floor(seeded(k * 9.1) * 8)) * T + 4;
      if (at(Math.floor(x / T), Math.floor(y / T)) !== WATER) continue;
      px(x, y, 7, 4, '#3f9a4a');
      px(x + 1, y - 1, 5, 1, '#4fb25a');
      px(x + 3, y + 1, 2, 1, '#2f7fc4');
      if (k % 3 === 0) px(x + 2, y - 2, 2, 2, '#ffb3d9');
    }

    // cave cliff
    this.paintCliff(g, px);
    // market hall
    this.paintHall(g, px);
    // pier
    this.paintPier(g, px);
    this.paintPlaces(g, px);
    // the games row
    this.paintGames(g, px);
    // plaza: a ring round the fountain, and the name in the stone
    this.paintPlaza(g, px);

    // soft shadows under things that stand
    g.fillStyle = 'rgba(25,45,25,0.28)';
    for (const t of m.trees) {
      g.beginPath();
      g.ellipse(t.x * T + 8, t.y * T + 14, 9, 3.4, 0, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = 'rgba(0,0,0,0.22)';
    g.fillRect(5 * T, 12 * T, 21 * T, 5);
    g.fillRect(45 * T, 9 * T, 15 * T, 5);

    // flowers, tufts, bushes and stones: small things, scaled so they read beside a miner
    for (const d of m.decor) {
      // bushes and stones are drawn live: they can be smashed
      if (decorKind(d.s)) continue;
      const sp = sprite(`${d.s}-0`);
      const r = rect(`${d.s}-0`);
      if (!sp || !r) continue;
      const s = d.s.includes('flower') || d.s.includes('tuft') ? 2 : 2;
      const dx = d.x * T + 8 + Math.floor((seeded(d.x * 3 + d.y) - 0.5) * 6);
      const dy = d.y * T + 12 + Math.floor(seeded(d.x + d.y * 5) * 3);
      g.drawImage(sp, dx - r[4] * s, dy - r[5] * s, r[2] * s, r[3] * s);
    }
    this.ground = cv;
    this.buildMini();
  }

  private paintCliff(g: Ctx, px: (x: number, y: number, w: number, h: number, c: string) => void) {
    const x0 = 5 * LT;
    const y0 = 1 * LT;
    const w = 21 * LT;
    const h = 11 * LT;
    const m = lobbyMap();
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const tx = Math.floor((x0 + x) / LT);
        const ty = Math.floor((y0 + y) / LT);
        if (m.terrain[lidx(tx, ty)] !== CLIFF) continue;
        const k = y / h;
        const n = seeded(x * 1.7 + y * 9.3);
        let col = k < 0.2 ? '#9a95a2' : k < 0.55 ? '#7b7685' : k < 0.85 ? '#645f70' : '#514c5c';
        if (n < 0.12) col = k < 0.5 ? '#a7a2ae' : '#6e6979';
        else if (n > 0.9) col = '#4a4556';
        // ledges
        if (y % 26 === 0 && seeded(Math.floor(x / 14) + y) > 0.35) col = '#b3aeb9';
        if (y % 26 === 1 && seeded(Math.floor(x / 14) + y - 1) > 0.35) col = '#3f3a48';
        // cracks
        if (seeded(Math.floor(x / 3) * 7.1 + Math.floor(y / 22)) > 0.93 && y % 22 > 3) col = '#3b3644';
        px(x0 + x, y0 + y, 1, 1, col);
      }
    // moss
    for (let k = 0; k < 70; k++) {
      const x = x0 + Math.floor(seeded(k * 2.1) * w);
      const y = y0 + Math.floor(seeded(k * 5.3) * h * 0.8);
      const tx = Math.floor(x / LT);
      const ty = Math.floor(y / LT);
      if (m.terrain[lidx(tx, ty)] !== CLIFF) continue;
      px(x, y, 3 + (k % 3), 2, '#5b8f4a');
      px(x + 1, y - 1, 2, 1, '#74b34e');
    }
    // the mouth: an arch of stone round a dark opening
    const cx = 15 * LT + 8;
    const top = 7 * LT;
    const bottom = 11 * LT;
    for (let y = top - 6; y < bottom; y++) {
      for (let x = cx - 44; x <= cx + 44; x++) {
        const dx = x - cx;
        const arc = y < top + 28 ? Math.sqrt(Math.max(0, 40 * 40 - Math.pow(Math.max(0, top + 28 - y), 2) * 1.55)) : 40;
        if (Math.abs(dx) <= 40 + 4 && Math.abs(dx) > arc - 0 && y >= top - 2 && Math.abs(dx) <= 44) px(x, y, 1, 1, (x + y) % 5 === 0 ? '#bdb7c4' : '#a49eac');
        if (Math.abs(dx) <= arc - 1 && y >= top + 2) {
          const k = (y - top) / (bottom - top);
          px(x, y, 1, 1, k < 0.5 ? '#0c0711' : k < 0.8 ? '#150d1b' : '#1e1426');
        }
      }
    }
    // stone blocks on the arch
    for (let a = -2; a <= 2; a++) px(cx + a * 15 - 2, top - 5, 4, 5, '#8c8694');
    // wooden posts and a beam
    px(cx - 40, top + 14, 5, bottom - top - 14, '#6b4a2b');
    px(cx + 36, top + 14, 5, bottom - top - 14, '#6b4a2b');
    px(cx - 40, top + 14, 5, 2, '#8b6a42');
    px(cx + 36, top + 14, 5, 2, '#8b6a42');
    px(cx - 42, top + 12, 85, 5, '#7b5a35');
    px(cx - 42, top + 12, 85, 1, '#9b7a50');
    // lamp hooks
    px(cx - 30, top + 17, 1, 6, '#3b2a18');
    px(cx + 30, top + 17, 1, 6, '#3b2a18');
    // rails running out onto the road
    for (let y = 10 * LT; y < 12 * LT; y += 4) {
      px(cx - 12, y + 1, 24, 2, '#6b4a2b');
    }
    px(cx - 8, 10 * LT, 2, 2 * LT, '#8a8a96');
    px(cx + 6, 10 * LT, 2, 2 * LT, '#8a8a96');
  }

  private paintHall(g: Ctx, px: (x: number, y: number, w: number, h: number, c: string) => void) {
    const x0 = 45 * LT;
    const y0 = 2 * LT;
    const w = 15 * LT;
    const h = 7 * LT;
    // wall
    px(x0, y0 + 40, w, h - 40, '#e8d5a3');
    for (let y = y0 + 40; y < y0 + h; y += 8) px(x0, y, w, 1, '#d9c48c');
    // timber frame
    for (let k = 0; k <= 5; k++) px(x0 + k * 48 - (k === 5 ? 6 : 0), y0 + 40, 6, h - 40, '#7a5330');
    px(x0, y0 + 40, w, 4, '#7a5330');
    px(x0, y0 + h - 5, w, 5, '#5e4126');
    // windows
    for (const wx of [x0 + 14, x0 + 62, x0 + 158, x0 + 206]) {
      px(wx, y0 + 56, 28, 22, '#5b3b22');
      px(wx + 2, y0 + 58, 24, 18, '#2a4a7a');
      px(wx + 2, y0 + 58, 24, 5, '#3d6ba8');
      px(wx + 13, y0 + 58, 2, 18, '#5b3b22');
      px(wx - 3, y0 + 56, 4, 22, '#2f7a6a');
      px(wx + 27, y0 + 56, 4, 22, '#2f7a6a');
    }
    // roof
    for (let y = 0; y < 42; y++) {
      const row = Math.floor(y / 6);
      for (let x = 0; x < w; x++) {
        const shift = row % 2 ? 6 : 0;
        const edge = (x + shift) % 12 === 0 || y % 6 === 5;
        const k = y / 42;
        px(x0 + x, y0 + y, 1, 1, edge ? '#8f3322' : k < 0.3 ? '#d86a45' : k < 0.7 ? '#c4533a' : '#ac4430');
      }
    }
    px(x0 - 4, y0 + 38, w + 8, 5, '#6e2a1c');
    px(x0 - 4, y0 + 38, w + 8, 1, '#a8452f');
    // a little gable over the door
    for (let y = 0; y < 22; y++) px(x0 + 6 * 16 - y * 0 - 8 + (22 - y), y0 + 20 + y, 60 - (22 - y) * 2, 1, y > 18 ? '#6e2a1c' : '#e6c26a');
    // the door: a high arch, warm inside
    const dx = 51 * LT;
    for (let y = 0; y < 44; y++)
      for (let x = 0; x < 48; x++) {
        const cx = x - 24;
        const topCurve = y < 16 ? Math.sqrt(Math.max(0, 24 * 24 - Math.pow(16 - y, 2) * 2.3)) : 24;
        if (Math.abs(cx) <= topCurve) px(dx + x, y0 + h - 44 + y, 1, 1, y < 14 ? '#3a2412' : '#4a2e18');
      }
    for (let y = 0; y < 44; y++) px(dx + 4, y0 + h - 44 + y, 40, 1, y < 12 ? '#3a2412' : seeded(y) > 0.5 ? '#5a3a1e' : '#4e3219');
    px(dx - 4, y0 + h - 46, 4, 46, '#7a5330');
    px(dx + 48, y0 + h - 46, 4, 46, '#7a5330');
    px(dx + 22, y0 + h - 30, 4, 30, '#2c1a0c');
    // stalls either side of the door
    const stall = (sx: number, c1: string, c2: string) => {
      for (let x = 0; x < 64; x += 8) {
        px(sx + x, y0 + h - 40, 8, 12, (x / 8) % 2 ? c1 : c2);
        px(sx + x, y0 + h - 28, 8, 3, (x / 8) % 2 ? c2 : c1);
      }
      px(sx - 2, y0 + h - 42, 68, 2, '#5e4126');
      px(sx, y0 + h - 25, 4, 25, '#5e4126');
      px(sx + 60, y0 + h - 25, 4, 25, '#5e4126');
      px(sx, y0 + h - 16, 64, 11, '#8a6238');
      px(sx, y0 + h - 16, 64, 2, '#a97b48');
      // goods
      const gem = ['#3de0c8', '#ff4fd8', '#ffd24a', '#8fb8ff', '#c7f284', '#ff6a4f'];
      for (let k = 0; k < 8; k++) {
        const gx = sx + 6 + k * 7;
        px(gx, y0 + h - 21, 4, 5, gem[k % 6]);
        px(gx, y0 + h - 21, 4, 1, '#ffffffaa');
      }
    };
    stall(x0 + 14, '#d8483a', '#f4eadb');
    stall(x0 + 158, '#2f9a8a', '#f4eadb');
    // barrels and crates
    px(x0 + 94, y0 + h - 18, 10, 14, '#7a5330');
    px(x0 + 94, y0 + h - 14, 10, 1, '#3b2a18');
    px(x0 + 94, y0 + h - 8, 10, 1, '#3b2a18');
    px(x0 + 138, y0 + h - 14, 12, 10, '#a97b48');
    px(x0 + 138, y0 + h - 14, 12, 1, '#c79a60');
    // finial on the roof
    px(x0 + w / 2 - 2, y0 - 8, 4, 10, '#e6c26a');
    px(x0 + w / 2 - 4, y0 - 4, 8, 2, '#e6c26a');
  }

  private paintPier(g: Ctx, px: (x: number, y: number, w: number, h: number, c: string) => void) {
    const x0 = 57 * LT;
    const y0 = 26 * LT;
    const w = 13 * LT;
    const h = 3 * LT;
    // the shadow on the water, and the piles it stands on
    px(x0 + 20, y0 + h, w - 20, 7, 'rgba(8,30,60,0.38)');
    for (let x = 18; x < w; x += 32) {
      px(x0 + x, y0 + h - 2, 5, 12, '#4a331c');
      px(x0 + x, y0 + h - 2, 1, 12, '#6b4a2b');
      px(x0 + x - 1, y0 + h + 8, 7, 2, '#cfeaff');
    }
    // planks, laid crosswise
    for (let x = 0; x < w; x += 8) {
      px(x0 + x, y0, 8, h, (x / 8) % 2 ? '#a8743f' : '#b78049');
      px(x0 + x, y0, 1, h, '#6e4a26');
      for (let y = 6; y < h; y += 16) {
        px(x0 + x + 1, y0 + y, 1, 1, '#3b2a18');
        px(x0 + x + 6, y0 + y + 3, 1, 1, '#3b2a18');
      }
    }
    // long beams along both sides
    px(x0, y0, w, 3, '#c99560');
    px(x0, y0 + 3, w, 1, '#6e4a26');
    px(x0, y0 + h - 4, w, 4, '#8a5a30');
    px(x0, y0 + h - 4, w, 1, '#c99560');
    // rail posts and rope on the sea side
    for (let x = 6; x < w; x += 32) {
      px(x0 + x, y0 - 9, 4, 12, '#5e4126');
      px(x0 + x, y0 - 9, 4, 2, '#8b6a42');
      px(x0 + x, y0 + h - 3, 4, 12, '#5e4126');
    }
    for (let x = 6; x < w - 32; x += 32) {
      px(x0 + x + 4, y0 - 6, 28, 1, '#e0c890');
      px(x0 + x + 14, y0 - 5, 8, 1, '#e0c890');
    }
    // the end of the jetty: a wider landing with mooring bollards
    px(x0 + w - 56, y0 - 3, 56, h + 6, '#9a6a38');
    for (let x = 0; x < 56; x += 8) px(x0 + w - 56 + x, y0 - 3, 1, h + 6, '#6e4a26');
    px(x0 + w - 56, y0 - 3, 56, 2, '#c99560');
    px(x0 + w - 56, y0 + h + 1, 56, 2, '#6e4a26');
    for (const bx of [w - 12]) for (const by of [-1, h - 3]) {
      px(x0 + bx, y0 + by, 5, 5, '#2c2a34');
      px(x0 + bx + 1, y0 + by - 1, 3, 1, '#4a4858');
    }
    // the shore end: a short ramp of stones
    px(x0 - 6, y0, 8, h, '#8f887c');
    px(x0 - 6, y0, 8, 2, '#b9b2a6');
  }

  /** The things around each door that make it a place and not a square: islets, a mining camp, bunting. */
  private paintPlaces(g: Ctx, px: (x: number, y: number, w: number, h: number, c: string) => void) {
    const put = (name: string, x: number, y: number, s: number) => {
      const sp = sprite(name);
      const r = rect(name);
      if (!sp || !r) return;
      g.drawImage(sp, x - r[4] * s, y - r[5] * s, r[2] * s, r[3] * s);
    };
    // islets out at sea, with a ripple of foam round each
    for (const [n, x, y] of [['islet-palm', 1046, 292], ['islet-rock', 1102, 620], ['islet-bare', 1020, 706], ['islet-palm', 1098, 150]] as [string, number, number][]) {
      g.fillStyle = 'rgba(207,234,255,0.5)';
      g.beginPath();
      g.ellipse(x, y + 4, 44, 14, 0, 0, Math.PI * 2);
      g.fill();
      put(n, x, y, 2);
    }
    // rails running from the cave mouth out to the camp
    const cx = 15 * LT + 8;
    for (let y = 12 * LT; y < 17 * LT; y += 5) px(cx - 12, y + 1, 24, 2, '#6b4a2b');
    px(cx - 8, 12 * LT, 2, 5 * LT, '#8a8a96');
    px(cx + 6, 12 * LT, 2, 5 * LT, '#8a8a96');
    // a dirt yard in front of the camp
    for (let k = 0; k < 90; k++) {
      const x = 4 * LT + Math.floor(seeded(k * 3.3) * 10 * LT);
      const y = 13 * LT + Math.floor(seeded(k * 7.7) * 7 * LT);
      px(x, y, 3, 2, k % 2 ? '#b38f5e' : '#c9a572');
    }
    // bunting across the square in front of the old hall (the vending machine carries the MARKET name)
    const bx0 = 45 * LT;
    const bx1 = 60 * LT;
    const by = 9 * LT + 2;
    const cols = ['#d8483a', '#ffd24a', '#2f9a8a', '#f4eadb', '#b86bff'];
    for (let x = bx0; x < bx1; x++) px(x, by + Math.round(Math.sin(((x - bx0) / (bx1 - bx0)) * Math.PI) * 5), 1, 1, '#3b2a18');
    for (let x = bx0 + 4, k = 0; x < bx1 - 4; x += 12, k++) {
      const yy = by + Math.round(Math.sin(((x - bx0) / (bx1 - bx0)) * Math.PI) * 5);
      for (let t = 0; t < 5; t++) px(x + t, yy + 1 + t, 5 - t * 2 > 0 ? 6 - t * 2 : 1, 1, cols[k % 5]);
    }
  }

  /** The three mini game pavilions, each 3 tiles wide, 4 tall, with the door at the foot of the middle. */
  private paintGames(g: Ctx, px: (x: number, y: number, w: number, h: number, c: string) => void) {
    const theme: Record<string, { roof: string; roofDark: string; roofLight: string; trim: string; icon: string }> = {
      tunnel: { roof: '#d9731f', roofDark: '#a24d12', roofLight: '#f5a04a', trim: '#f4eadb', icon: 'ui-tunnel' },
      pot: { roof: '#e7b422', roofDark: '#a97b12', roofLight: '#ffe27a', trim: '#7a3fc4', icon: 'ui-pot' },
      crash: { roof: '#1fb5a3', roofDark: '#12786c', roofLight: '#7ff0de', trim: '#f4eadb', icon: 'ui-cart' },
    };
    // a plank walk along the front, and shadows on the ground
    for (const pv of PAVILIONS) {
      const t = theme[pv.id];
      const x0 = pv.x * LT;
      const y0 = pv.y * LT;
      const w = pv.w * LT;
      const h = pv.h * LT;
      g.fillStyle = 'rgba(0,0,0,0.22)';
      g.beginPath();
      g.ellipse(x0 + w / 2 + 2, y0 + h + 1, w / 2 + 8, 6, 0, 0, Math.PI * 2);
      g.fill();
      // the back wall: planks
      px(x0, y0 + 22, w, h - 22, '#8a6238');
      for (let y = y0 + 22; y < y0 + h; y += 6) px(x0, y, w, 1, '#6f4c2a');
      for (let x = x0 + 6; x < x0 + w; x += 12) px(x, y0 + 22, 1, h - 22, '#7a5530');
      px(x0, y0 + h - 4, w, 4, '#5e4126');
      // the doorway, warm inside
      px(x0 + 14, y0 + h - 26, 20, 26, '#2a1608');
      px(x0 + 16, y0 + h - 24, 16, 24, '#4a2a12');
      px(x0 + 20, y0 + h - 20, 8, 20, '#ffb347');
      px(x0 + 22, y0 + h - 18, 4, 18, '#ffe9a8');
      px(x0 + 12, y0 + h - 28, 24, 3, t.roofDark);
      px(x0 + 12, y0 + h - 28, 24, 1, t.roofLight);
      // a hanging sign with the game's icon
      px(x0 + 8, y0 + 18, 2, 6, '#4a2e18');
      px(x0 + w - 10, y0 + 18, 2, 6, '#4a2e18');
      px(x0 + 6, y0 + 22, w - 12, 18, '#2a1a0e');
      px(x0 + 7, y0 + 23, w - 14, 16, '#f2e3c0');
      px(x0 + 7, y0 + 23, w - 14, 2, '#fff6dc');
      const ic = sprite(t.icon);
      if (ic) g.drawImage(ic, x0 + w / 2 - 16, y0 + 23, 32, 16);
      // posts at the corners
      for (const sx of [x0 - 2, x0 + w - 2]) {
        px(sx, y0 + 16, 4, h - 16, '#5e4126');
        px(sx, y0 + 16, 1, h - 16, '#8b6a42');
      }
      // the roof: a hip, with stripes and a scalloped edge
      const rt = y0 - 6;
      for (let r = 0; r < 24; r++) {
        const inset = Math.max(0, 10 - Math.floor(r * 0.7));
        const rx = x0 - 6 + inset;
        const rw = w + 12 - inset * 2;
        for (let x = 0; x < rw; x += 1) {
          const stripe = Math.floor((x + inset) / 8) % 2 === 0;
          const col = r < 3 ? t.roofLight : stripe ? t.roof : t.trim;
          px(rx + x, rt + r, 1, 1, r > 20 ? (stripe ? t.roofDark : '#cfc4b0') : col);
        }
      }
      for (let x = 0; x < w + 12; x += 8) {
        const stripe = Math.floor(x / 8) % 2 === 0;
        px(x0 - 6 + x + 1, rt + 24, 6, 2, stripe ? t.roof : t.trim);
        px(x0 - 6 + x + 2, rt + 26, 4, 1, stripe ? t.roofDark : '#cfc4b0');
      }
      px(x0 + w / 2 - 2, rt - 5, 4, 6, '#5e4126');
      // a little pennant on top
      px(x0 + w / 2 + 2, rt - 9, 7, 5, t.roof);
      px(x0 + w / 2 + 2, rt - 9, 7, 1, t.roofLight);
      px(x0 + w / 2 - 1, rt - 11, 2, 7, '#5e4126');
    }
    // game extras: stacked lanterns by the tunnel, gold by the pot, a cart on rails by the crash booth
    const gold = (x: number, y: number) => {
      px(x, y + 2, 7, 3, '#d9961e');
      px(x + 1, y, 5, 3, '#ffd24a');
      px(x + 2, y, 2, 1, '#fff3b0');
    };
    gold(34 * LT + 2, 42 * LT - 6);
    gold(38 * LT + 8, 42 * LT - 6);
    gold(38 * LT + 12, 42 * LT - 2);
    // rails into the tunnel pavilion
    for (let y = 42 * LT; y < 44 * LT; y += 5) px(26 * LT + 12, y + 1, 24, 2, '#6b4a2b');
    px(26 * LT + 16, 42 * LT, 2, 2 * LT, '#8a8a96');
    px(26 * LT + 30, 42 * LT, 2, 2 * LT, '#8a8a96');
    // a crash chart on the wall of the third pavilion: a rising line
    const cx = 44 * LT + 4;
    const cy = 38 * LT + 22;
    for (let k = 0; k < 14; k++) px(cx + 3 + k * 3, cy + 12 - Math.round(Math.pow(k / 13, 2.2) * 10), 3, 2, '#3de0c8');
  }

  private paintPlaza(g: Ctx, px: (x: number, y: number, w: number, h: number, c: string) => void) {
    // fountain basin
    const cx = 36 * LT + 8;
    const cy = 28 * LT + 8;
    const R = 25;
    g.fillStyle = '#8f887c';
    g.beginPath();
    g.ellipse(cx, cy + 3, R + 3, R * 0.78 + 3, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#cfc9be';
    g.beginPath();
    g.ellipse(cx, cy, R + 3, R * 0.78 + 3, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#a49d92';
    g.beginPath();
    g.ellipse(cx, cy, R, R * 0.78, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#3d94d8';
    g.beginPath();
    g.ellipse(cx, cy + 1, R - 3, R * 0.78 - 3, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#7cc4f2';
    g.beginPath();
    g.ellipse(cx - 3, cy - 2, R - 10, R * 0.78 - 9, 0, 0, Math.PI * 2);
    g.fill();
    // the column in the middle
    px(cx - 4, cy - 8, 8, 12, '#b9b2a6');
    px(cx - 4, cy - 8, 8, 2, '#d9d3c8');
    px(cx - 6, cy + 2, 12, 3, '#9d968a');
    // a golden ring of stones round the fountain
    for (let a = 0; a < 40; a++) {
      const ang = (a / 40) * Math.PI * 2;
      const rx = cx + Math.cos(ang) * (R + 12);
      const ry = cy + Math.sin(ang) * (R * 0.78 + 10);
      px(Math.round(rx) - 1, Math.round(ry) - 1, 3, 2, a % 2 ? '#d9b24a' : '#f2d27a');
    }
    // the name in the stone
    const label = (t: string, y: number, s: number, c: string) => text(g, t, Math.round(36 * LT + 8 - (textWidth(t) * s) / 2), y, s, c);
    label('GALI', 33 * LT + 4, 4, '#9a9388');
    label('THE ORE MINING GAME', 33 * LT + 4 + 36, 1, '#9a9388');
    // benches and the notice board stand where the map blocks them; sorted props draw them
  }

  private buildMini() {
    const m = lobbyMap();
    const cv = makeCanvas(LCOLS, LROWS);
    const g = ctx2d(cv);
    for (let ty = 0; ty < LROWS; ty++)
      for (let tx = 0; tx < LCOLS; tx++) {
        const t = m.terrain[lidx(tx, ty)];
        g.fillStyle = t === WATER ? '#2f7fc4' : t === SAND ? '#e6d29a' : t === PLAZA ? '#bab3a7' : t === ROAD ? '#c9a572' : t === CLIFF ? '#6f6a78' : t === HALL ? '#c4533a' : t === PLANK ? '#a8743f' : '#5f9d41';
        g.fillRect(tx, ty, 1, 1);
      }
    g.fillStyle = '#2f6a2f';
    for (const t of m.trees) g.fillRect(t.x, t.y, 1, 1);
    g.fillStyle = '#e7b422';
    for (const pv of PAVILIONS) g.fillRect(pv.x, pv.y, pv.w, pv.h);
    this.mini = cv;
  }

  /* ------------------------------------------------------------------ */
  /* people                                                              */
  /* ------------------------------------------------------------------ */
  private syncPeers(views: LobbyPeerView[]) {
    const seen = new Set<string>();
    const m = lobbyMap();
    for (const v of views) {
      seen.add(v.id);
      let p = this.peers.get(v.id);
      if (!p) {
        p = { x: v.x, y: v.y, path: [], pose: 'idle', since: Date.now(), facing: v.f, tx: v.tx, ty: v.ty, lastTx: -1, lastTy: -1, fp: '', view: v };
        this.peers.set(v.id, p);
      }
      p.view = v;
      if (Math.abs(v.tx - p.lastTx) > 2 || Math.abs(v.ty - p.lastTy) > 2) {
        p.lastTx = v.tx;
        p.lastTy = v.ty;
        // they jumped (a late join, a lag spike): start from where they say they are
        if (Math.hypot(p.x - v.x, p.y - v.y) > 40) {
          p.x = v.x;
          p.y = v.y;
        }
        if (v.p === 'walk' || Math.hypot(v.tx - p.x, v.ty - p.y) > 3) p.path = lobbyPath(m, p.x, p.y, v.tx, v.ty);
      }
    }
    for (const id of [...this.peers.keys()]) if (!seen.has(id)) this.peers.delete(id);
  }

  private walkTo(wx: number, wy: number) {
    const m = lobbyMap();
    const path = lobbyPath(m, this.me.x, this.me.y, wx, wy);
    this.me.path = path;
    if (path.length) {
      const e = path[path.length - 1];
      this.me.tx = e[0];
      this.me.ty = e[1];
    }
  }

  /* ------------------------------------------------------------------ */
  /* input                                                               */
  /* ------------------------------------------------------------------ */
  private worldAt(sx: number, sy: number): [number, number] {
    return [this.cam.x + (sx - this.centreX()) / this.z, this.cam.y + (sy - this.centreY()) / this.z];
  }
  private centreX() {
    const l = this.opts.left ?? 0;
    return l + (this.W - l - (this.opts.right ?? 0)) / 2;
  }
  private centreY() {
    return this.opts.top + (this.H - this.opts.top - this.opts.bottom) / 2;
  }

  private bindInput() {
    const cv = this.canvas;
    const pos = (e: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    // PC: no browser menu over the map
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('pointerdown', (e) => {
      const p = pos(e);
      this.mouseTap = e.pointerType === 'mouse';
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const sb = this.stickBase();
      if (!this.stick && this.opts.touch !== false && Math.hypot(p.x - sb.x, p.y - sb.y) < sb.r * 1.35) {
        this.stick = { id: e.pointerId, dx: 0, dy: 0 };
        this.stickMove(p.x, p.y);
        try {
          cv.setPointerCapture(e.pointerId);
        } catch {
          /* not capturable */
        }
        return;
      }
      this.pointers.set(e.pointerId, { ...p, x0: p.x, y0: p.y, t0: performance.now() });
      try {
        cv.setPointerCapture(e.pointerId);
      } catch {
        /* not capturable */
      }
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = Math.hypot(a.x - b.x, a.y - b.y);
        this.steering = false;
        this.me.path = [];
      }
    });
    cv.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse') this.hover = pos(e);
      if (this.stick && this.stick.id === e.pointerId) {
        const sp = pos(e);
        this.stickMove(sp.x, sp.y);
        return;
      }
      const q = this.pointers.get(e.pointerId);
      if (!q) return;
      const p = pos(e);
      q.x = p.x;
      q.y = p.y;
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (this.pinch > 0) this.zoomK = Math.max(0.6, Math.min(2.2, this.zoomK * (d / this.pinch)));
        this.pinch = d;
        return;
      }
      if (this.inMini(q.x0, q.y0) || this.mouseTap) return;
      if (!this.steering && Math.hypot(p.x - q.x0, p.y - q.y0) > 9) this.steering = true;
      if (this.steering) this.steer(p.x, p.y);
    });
    const up = (e: PointerEvent) => {
      if (this.stick && this.stick.id === e.pointerId) {
        this.stick = null;
        return;
      }
      const q = this.pointers.get(e.pointerId);
      this.pointers.delete(e.pointerId);
      this.pinch = 0;
      if (!q) return;
      if (this.pointers.size > 0) return;
      if (this.steering) {
        // let go: stop where you are
        this.steering = false;
        this.me.path = [];
        return;
      }
      if (performance.now() - q.t0 > 600 || Math.hypot(q.x - q.x0, q.y - q.y0) > 14) return;
      if (this.inMini(q.x, q.y)) {
        if (this.mouseTap) return;
        const r = this.minimapRect;
        this.walkTo(((q.x - r.x) / r.w) * LW, ((q.y - r.y) / r.h) * LH);
        this.tapMark = null;
        return;
      }
      const [wx, wy] = this.worldAt(q.x, q.y);
      // a tap on another player opens their tip sheet instead of walking
      let hit: string | null = null;
      let best = Infinity;
      for (const [id, p] of this.peers) {
        const dx = Math.abs(wx - p.x);
        const dy = wy - (p.y - 12);
        if (dx < 12 && Math.abs(dy) < 20 && dx + Math.abs(dy) < best) {
          best = dx + Math.abs(dy);
          hit = id;
        }
      }
      if (hit) {
        this.emit({ t: 'peer', id: hit });
        this.tapMark = null;
        return;
      }
      // on PC you walk with WASD; a left click anywhere else swings
      if (this.mouseTap) return this.attack();
      this.walkTo(wx, wy);
      this.tapMark = { x: wx, y: wy, at: performance.now() };
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointerleave', () => (this.hover = null));
    cv.addEventListener('pointercancel', up);
    cv.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        // gentle: about 6% a mouse-wheel notch, and a trackpad's many small steps add up smoothly
        this.zoomK = Math.max(0.6, Math.min(2.2, this.zoomK * wheelZoom(e)));
      },
      { passive: false },
    );
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKey);
      window.addEventListener('keyup', this.onKeyUp);
    }
  }

  /** Where the stick sits: bottom left, just above the chat panel. */
  private stickBase() {
    return { x: (this.opts.left ?? 0) + 16 + 52, y: this.H - this.opts.bottom - 52 - 12, r: 52 };
  }
  private stickMove(x: number, y: number) {
    if (!this.stick) return;
    const b = this.stickBase();
    let dx = (x - b.x) / b.r;
    let dy = (y - b.y) / b.r;
    const n = Math.hypot(dx, dy);
    if (n > 1) {
      dx /= n;
      dy /= n;
    }
    this.stick.dx = dx;
    this.stick.dy = dy;
    // taking the stick cancels a tap-to-walk in progress
    this.me.path = [];
  }

  /** Walk straight in a direction, sliding along whatever is in the way. */
  private moveDir(dx: number, dy: number, dt: number, now: number): boolean {
    const n = Math.hypot(dx, dy);
    if (n < 0.18) return false;
    const m = lobbyMap();
    const me = this.me;
    const sp = this.speedOf(this.myRideKind()) * Math.min(1, n * 1.15);
    const ux = dx / n;
    const uy = dy / n;
    const ok = (x: number, y: number) => standable(m, x, y) && standable(m, x - 5, y) && standable(m, x + 5, y);
    const nx = me.x + ux * sp * dt;
    const ny = me.y + uy * sp * dt;
    if (ok(nx, ny)) {
      me.x = nx;
      me.y = ny;
    } else if (ok(nx, me.y)) me.x = nx;
    else if (ok(me.x, ny)) me.y = ny;
    else return false;
    if (Math.abs(ux) > 0.25) me.facing = ux > 0 ? 1 : -1;
    // aim a little ahead: others only hear from us twice a second, and should not stop and start in between
    me.tx = me.x + ux * 44;
    me.ty = me.y + uy * 44;
    me.path = [];
    if (me.pose !== 'walk') {
      me.pose = 'walk';
      me.since = now;
    }
    if (now - this.lastStep > 200) {
      this.lastStep = now;
      this.parts.spawn('dust', me.x - 2 * me.facing, me.y, { vx: -6 * me.facing, vz: 8, life: 0.4, c: '#e8d4b0' });
    }
    return true;
  }

  private inMini(x: number, y: number) {
    const r = this.minimapRect;
    return x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h;
  }

  /** Held finger or mouse: walk toward it, no matter how far, until let go. */
  private steer(sx: number, sy: number) {
    const now = performance.now();
    if (now - this.steerAt < 110) return;
    this.steerAt = now;
    const [wx, wy] = this.worldAt(sx, sy);
    // aim a few steps ahead along the line, so the miner follows the finger smoothly
    const dx = wx - this.me.x;
    const dy = wy - this.me.y;
    const d = Math.hypot(dx, dy);
    if (d < 6) return;
    const k = Math.min(1, 48 / d);
    this.walkTo(this.me.x + dx * k, this.me.y + dy * k);
  }

  private key(e: KeyboardEvent, down: boolean) {
    if (this.opts.away) {
      this.keys.clear();
      return;
    }
    const t = e.target as HTMLElement | null;
    if (t && /^(INPUT|TEXTAREA)$/.test(t.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'f' && down && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
      this.attack();
      e.preventDefault();
      return;
    }
    if (k === 'e' && down && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
      this.ride();
      e.preventDefault();
      return;
    }
    if (k === 'z' && down && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && isXmas()) {
      this.snowball();
      e.preventDefault();
      return;
    }
    if (k === 't' && down && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
      this.grab();
      e.preventDefault();
      return;
    }
    if (k === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (down && !e.repeat) this.jump();
      e.preventDefault();
      return;
    }
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd'].includes(k)) {
      if (down) this.keys.add(k);
      else this.keys.delete(k);
      e.preventDefault();
    }
  }

  /* ------------------------------------------------------------------ */
  /* the loop                                                            */
  /* ------------------------------------------------------------------ */
  /** For screenshots and demos: 0 midnight, 0.5 noon. */
  setTime(f: number) {
    this.sky.setTime(f);
  }
  setRain(k: number) {
    (this.sky as unknown as { rainTarget: number }).rainTarget = k;
    this.sky.rain = k;
  }

  private resize() {
    const cssW = this.canvas.clientWidth || window.innerWidth;
    const cssH = this.canvas.clientHeight || window.innerHeight;
    // pixel art gains nothing past 2x; a struggling phone drops to 1.25x
    const dpr = canvasDpr(this.canvas.clientWidth || window.innerWidth, this.canvas.clientHeight || window.innerHeight, this.quality ? 2 : 1.25);
    if (cssW !== this.W || cssH !== this.H || dpr !== this.dpr) {
      this.W = cssW;
      this.H = cssH;
      this.dpr = dpr;
      this.canvas.width = Math.round(cssW * dpr);
      this.canvas.height = Math.round(cssH * dpr);
      this.c = ctx2d(this.canvas);
    }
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
    if (!this.opts.rest) this.perf(dt); // the 4-a-second resting pace is not a slow phone
    // the same living sky as the island: a turning day, drifting clouds, passing showers and lightning
    this.sky.update(dt, now, this.quality);
    if (isXmas()) (this.snow ??= new Snow()).update(dt, this.sky.wind);
    this.parts.budget = this.quality ? 1 : 0.4;
    this.parts.update(dt, 0.2 + this.sky.wind * 0.5);
    this.think(dt, now);
    if (this.smashDue.length) {
      const due = this.smashDue.filter((h) => now >= h.at);
      this.smashDue = this.smashDue.filter((h) => now < h.at);
      for (const h of due) this.smashHit(h.i, h.dir);
    }
    this.landFlights();
    this.landSnowballs();
    // resting behind a full screen: keep thinking, skip the paint (the first frame back draws it whole)
    if (this.opts.rest && this.ready && !resized) return;
    this.draw(now);
    if (!this.ready && this.ground) {
      this.ready = true;
      this.canvas.dataset.ready = '1';
      this.emit({ t: 'ready' });
    }
  }

  private perf(dt: number) {
    if (performance.now() - this.born < 5000) return;
    this.fpsAcc.n++;
    this.fpsAcc.t += dt;
    if (this.fpsAcc.t < 2.5) return;
    const fps = this.fpsAcc.n / this.fpsAcc.t;
    this.fpsAcc = { n: 0, t: 0 };
    if (fps < capFps('world') * 0.75 && this.quality === 1) this.quality = 0;
  }

  private think(dt: number, now: number) {
    const m = lobbyMap();
    const me = this.me;
    // the stick and the keys walk you straight; a tap walks you along a route
    let kx = 0;
    let ky = 0;
    if (this.keys.has('arrowleft') || this.keys.has('a')) kx -= 1;
    if (this.keys.has('arrowright') || this.keys.has('d')) kx += 1;
    if (this.keys.has('arrowup') || this.keys.has('w')) ky -= 1;
    if (this.keys.has('arrowdown') || this.keys.has('s')) ky += 1;
    const ix = this.stick ? this.stick.dx : kx;
    const iy = this.stick ? this.stick.dy : ky;
    this.direct = false;
    // knocked down: you can't move until you stand up
    const downed = this.snap.brawl ? koAge(this.snap.brawl.me, Date.now()) >= 0 : false;
    if (downed) {
      me.path = [];
      kx = 0;
      ky = 0;
    }
    const swinging = now < this.swingUntil && !downed;
    if (now < this.lungeUntil && !downed) {
      const nx = me.x + this.lungeDir * this.lungeSpeed * dt;
      if (standable(m, nx, me.y)) me.x = nx;
    }
    if ((this.stick || kx || ky) && !this.leaving && !downed) {
      this.swingUntil = 0;
      this.direct = this.moveDir(ix, iy, dt, now);
      if (!this.direct && me.pose === 'walk') {
        me.pose = 'idle';
        me.since = now;
      }
    }
    // me
    const wasWalking = me.path.length > 0;
    if (me.path.length) {
      if (now - this.lastStep > 200) {
        this.lastStep = now;
        this.parts.spawn('dust', me.x - 2 * me.facing, me.y, { vx: -6 * me.facing, vz: 8, life: 0.4, c: '#e8d4b0' });
      }
      stepBody(me, dt, this.speedOf(this.myRideKind()), now);
    }
    if (wasWalking && !me.path.length && !this.direct) {
      me.pose = 'idle';
      me.since = now;
    }
    if (!me.path.length && !this.direct && me.pose === 'walk') {
      me.pose = 'idle';
      me.since = now;
    }
    // walking through a door
    if (!this.leaving && !this.opts.away && performance.now() - this.born > 700) {
      const d = doorAt(me.x, me.y);
      if (d) {
        this.leaving = { id: d, at: performance.now(), sent: false };
        me.path = [];
        me.pose = 'idle';
        this.emit({ t: 'sfx', name: 'door' });
      }
    }
    if (this.leaving && !this.leaving.sent && performance.now() - this.leaving.at > 260) {
      this.leaving.sent = true;
      const id = this.leaving.id;
      this.emit({ t: 'door', id });
      // if the app keeps the lobby open behind a door (the cave, the market), step back out to its front
      setTimeout(() => {
        this.leaving = null;
        const [bx, by] = tileCentre(...SPAWNS[id]);
        me.x = bx;
        me.y = by;
        me.path = [];
        this.cam.x = bx;
        this.cam.y = by;
      }, 420);
    }
    // tell the app where we are, ten times a second at most, and only when it changed
    if (performance.now() - this.lastEmit > 100) {
      this.lastEmit = performance.now();
      const moving = me.path.length > 0 || this.direct;
      const tx = moving ? me.tx : me.x;
      const ty = moving ? me.ty : me.y;
      const dance = this.snap.dance ?? 0;
      if (moving && dance) this.emit({ t: 'dance-off' });
      const pose = moving ? 'walk' : swinging ? 'swing' : dance ? `dance${dance}` : this.snap.emoji && now - this.myEmojiAt < 2200 ? 'cheer' : 'idle';
      if (!moving) {
        const want = swinging ? 'swing' : dance ? (`dance${dance}` as Walker['pose']) : /^dance/.test(me.pose) || me.pose === 'swing' ? 'idle' : me.pose;
        if (want !== me.pose) {
          me.pose = want;
          me.since = now;
        }
      }
      const key = `${Math.round(tx)},${Math.round(ty)},${pose},${me.facing}`;
      if (key !== this.lastEmitKey || performance.now() - this.lastBeat > 1000) {
        this.lastEmitKey = key;
        this.lastBeat = performance.now();
        this.emit({ t: 'me', x: me.x, y: me.y, tx, ty, facing: me.facing, pose });
      }
    }
    // everyone else walks the same road to where they said they were going
    for (const p of this.peers.values()) {
      if (p.path.length) stepBody(p, dt, this.speedOf(this.peerRideKind(p.view)), now);
      const walking = p.path.length > 0;
      const want = walking ? 'walk' : p.view.p === 'cheer' || isDance(p.view.p) ? p.view.p : 'idle';
      if (p.pose !== want) {
        p.pose = want as Pose;
        p.since = now;
      }
      // a heartbeat that says they have stopped, while ours still walks: let us arrive
      if (!walking && p.view.p === 'idle' && Math.hypot(p.x - p.view.x, p.y - p.view.y) > 24) {
        p.x += (p.view.x - p.x) * Math.min(1, dt * 4);
        p.y += (p.view.y - p.y) * Math.min(1, dt * 4);
      }
    }
    void m;
  }

  /* ------------------------------------------------------------------ */
  private camAt = 0;
  private draw(now: number) {
    const c = this.c;
    const { W, H, dpr } = this;
    const m = lobbyMap();
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.imageSmoothingEnabled = false;
    c.fillStyle = '#2f7fc4';
    c.fillRect(0, 0, W, H);
    if (!this.ground) return;

    // zoom: about 200 art pixels across a phone, more of the world on a big screen, in whole device pixels so nothing blurs
    const vw = W - (this.opts.left ?? 0) - (this.opts.right ?? 0);
    const vh = H - this.opts.top - this.opts.bottom;
    const span = Math.max(200, Math.min(520, vw / 3.2));
    const base = Math.max(1.6, Math.min(5, Math.min(vw / span, vh / 150) * this.zoomK));
    this.z = this.director?.z ?? Math.max(1 / dpr, Math.round(base * dpr) / dpr);
    const z = this.z;
    const cy = this.centreY();
    // follow me, and stay inside the map
    const hw = vw / 2 / z;
    const hh = (H - this.opts.top - this.opts.bottom) / 2 / z;
    const clampAxis = (v: number, half: number, size: number) => (half * 2 >= size ? size / 2 : Math.max(half, Math.min(size - half, v)));
    const tx = clampAxis(this.me.x, hw, LW);
    const ty = clampAxis(this.me.y - 6, hh, LH);
    if (this.director) {
      this.cam.x = this.director.x;
      this.cam.y = this.director.y;
    } else {
      // tuned per 60 Hz frame: a 30 fps phone takes two steps' worth, so the camera follows just as fast
      const steps = this.camAt ? Math.max(0.25, Math.min(6, (now - this.camAt) / (1000 / 60))) : 1;
      const k = 1 - Math.pow(1 - 0.12, steps);
      this.cam.x += (tx - this.cam.x) * k;
      this.cam.y += (ty - this.cam.y) * k;
    }
    this.camAt = now;
    const [shx, shy] = this.fx.offset(Date.now(), reducedMotion());
    const ox = Math.round((this.centreX() - (this.cam.x + shx) * z) * dpr) / dpr;
    const oy = Math.round((cy - (this.cam.y + shy) * z) * dpr) / dpr;
    const sx = (wx: number) => ox + wx * z;
    const sy = (wy: number) => oy + wy * z;

    // ground
    const vx0 = Math.max(0, Math.floor(-ox / z));
    const vy0 = Math.max(0, Math.floor(-oy / z));
    const vx1 = Math.min(LW, Math.ceil((W - ox) / z));
    const vy1 = Math.min(LH, Math.ceil((H - oy) / z));
    if (vx1 > vx0 && vy1 > vy0) c.drawImage(this.ground, vx0, vy0, vx1 - vx0, vy1 - vy0, ox + vx0 * z, oy + vy0 * z, (vx1 - vx0) * z, (vy1 - vy0) * z);
    // Christmas (checked every frame: the switch can turn on after the lobby opens): snow on the ground and the roofs,
    // the wires of the roof lights and a wreath on the hall, all in one layer painted once over the ground
    const xmas = isXmas();
    if (xmas && vx1 > vx0 && vy1 > vy0) {
      const snowLayer = lobbyXmasLayer(xmasTerrainAt, LCOLS, LROWS);
      c.drawImage(snowLayer, vx0, vy0, vx1 - vx0, vy1 - vy0, ox + vx0 * z, oy + vy0 * z, (vx1 - vx0) * z, (vy1 - vy0) * z);
    }

    // the water moves
    const sh = Math.max(1, Math.round(z));
    for (const s of this.shimmer) {
      if (s.x < vx0 - 8 || s.x > vx1 || s.y < vy0 - 8 || s.y > vy1) continue;
      const a = 0.5 + 0.5 * Math.sin(now / 520 + s.ph);
      if (a < 0.35) continue;
      c.globalAlpha = a * 0.7;
      c.fillStyle = '#cfeaff';
      c.fillRect(Math.round(sx(s.x)), Math.round(sy(s.y)), 3 * sh, sh);
    }
    c.globalAlpha = 1;
    // lily pad bob and a dock lantern glow are in the sorted pass

    // things that stand: trees, lamps, boards, people. Sorted by their feet.
    const items: Item[] = [];
    const lights: { x: number; y: number; r: number; c: string; k: number }[] = [];
    const inView = (wx: number, wy: number, pad = 40) => wx > vx0 - pad && wx < vx1 + pad && wy > vy0 - pad && wy < vy1 + pad + 30;
    if (xmas) {
      // Christmas: the bulbs on the roof edges (their wires are in the ground), the tree with its gifts, candy canes
      for (const st of LOBBY_ROOF_STRINGS) if (inView(st.x0 + st.w / 2, st.y0, st.w / 2 + 20)) st.draw(c, ox, oy, z, now, lights, dpr, false);
      const [tx0, ty0] = LOBBY_TREE;
      if (inView(tx0, ty0, 60)) {
        // see-through while you stand behind it, so you never lose your miner
        const behind = Math.abs(this.me.x - tx0) < TREE_REACH && this.me.y < ty0 && this.me.y > ty0 - 80;
        items.push({ y: ty0, draw: () => drawXmasTree(c, sx(tx0), sy(ty0), z, now, lights, dpr, behind ? 0.5 : 1) });
        for (const [gx, gy, v] of LOBBY_GIFTS) items.push({ y: ty0 + gy, draw: () => drawGift(c, v, sx(tx0 + gx), sy(ty0 + gy), z) });
      }
      for (const [cx0, cy0, flip] of LOBBY_CANES) if (inView(cx0, cy0)) items.push({ y: cy0, draw: () => drawCandyCane(c, sx(cx0), sy(cy0), z, flip) });
    }
    for (const t of m.trees) {
      const wx = t.x * LT + 8;
      const wy = t.y * LT + 14;
      if (!inView(wx, wy, 24)) continue;
      const name = `prop-${t.kind}-${'abc'[t.v]}-0`;
      const sway = Math.sin(now / 900 + t.x * 1.3 + t.y) * 0.4;
      items.push({ y: wy, draw: () => (xmas ? drawSnowy(c, name, sx(wx + sway), sy(wy), z * 2) : draw(c, name, sx(wx + sway), sy(wy), z * 2)) });
    }
    for (const [lx, ly] of m.lamps) {
      const wx = lx * LT + 8;
      const wy = ly * LT + 14;
      if (!inView(wx, wy)) continue;
      items.push({ y: wy, draw: () => this.lampPost(c, sx(wx), sy(wy), z, now) });
    }
    // the fountain's spout
    {
      const wx = 36 * LT + 8;
      const wy = 29 * LT + 6;
      if (inView(wx, wy, 60)) items.push({ y: wy, draw: () => this.spout(c, sx(36 * LT + 8), sy(28 * LT + 8), z, now) });
    }
    // notice board and benches
    for (const [bx, by, kind] of [[31, 34, 'board'], [41, 34, 'bench'], [31, 22, 'bench']] as [number, number, string][]) {
      const wx = bx * LT + 16;
      const wy = by * LT + 14;
      if (inView(wx, wy)) items.push({ y: wy, draw: () => this.furniture(c, kind, sx(wx), sy(wy), z) });
    }
    // flags on the market roof, and the boat at the end of the pier
    for (const fx of [45 * LT + 8, 59 * LT + 2]) {
      const wy = 2 * LT + 4;
      if (inView(fx, wy)) items.push({ y: wy, draw: () => draw(c, `fx-flag-${Math.floor(now / 170) % this.flagFrames}`, sx(fx), sy(wy), z * 1.5) });
    }
    {
      const bx = 67 * LT + 8;
      const by = 30 * LT + 14 + Math.sin(now / 700) * 1.4;
      if (inView(bx, by, 50)) items.push({ y: by, draw: () => draw(c, 'ship-sloop', sx(bx), sy(by), z * 3) });
    }
    for (const st of STRUCTURES) {
      const wx = (st.at[0] + st.at[2] / 2) * LT;
      const wy = (st.at[1] + st.at[3]) * LT - 1;
      if (!inView(wx, wy, st.kind === 'arena' ? 190 : st.kind === 'billboard' ? 100 : 40)) continue;
      if (st.kind === 'flag' && st.v) {
        const v = st.v;
        items.push({ y: wy, draw: () => this.drawFlagPole(c, v, sx(wx), sy(wy), z, now) });
        continue;
      }
      if (st.kind === 'potw') {
        const sp = this.potwSprite();
        items.push({ y: wy, draw: () => c.drawImage(sp, 0, 0, sp.width, sp.height, Math.round((sx(wx) - (sp.width / 2) * z) * dpr) / dpr, Math.round((sy(wy) - sp.height * z) * dpr) / dpr, sp.width * z, sp.height * z) });
        continue;
      }
      if (st.kind === 'vending') {
        items.push({ y: wy, draw: () => drawVending(c, sx(wx), sy(wy), z, now, lights, dpr) });
        continue;
      }
      if (st.kind === 'billboard') {
        items.push({ y: wy, draw: () => drawBillboard(c, sx(wx), sy(wy), z, now, lights, dpr) });
        continue;
      }
      if (st.kind === 'sign') {
        const sp = this.signSprite(st.at[0], st.at[1]);
        items.push({ y: wy, draw: () => c.drawImage(sp, 0, 0, sp.width, sp.height, Math.round((sx(wx) - (sp.width / 2) * z) * dpr) / dpr, Math.round((sy(wy) - sp.height * z) * dpr) / dpr, sp.width * z, sp.height * z) });
        continue;
      }
      if (st.kind === 'ore-vein') {
        const vi = this.smash.findIndex((t) => t.kind === 'vein' && t.sx === st.at[0] && t.sy === st.at[1]);
        if (vi >= 0) {
          items.push({ y: wy, draw: () => this.drawVein(c, vi, sx(wx), sy(wy), z, now, lights) });
          continue;
        }
      }
      items.push({ y: wy, draw: () => this.drawStruct(c, st.kind, sx(wx), sy(wy), z, now, lights) });
    }
    this.smash.forEach((st, i) => {
      if (st.kind === 'vein' || !inView(st.x, st.y)) return;
      items.push({ y: st.y, draw: () => this.drawSmash(c, i, sx(st.x), sy(st.y), z, Date.now()) });
    });
    // pots in the air, and the one in our hands (over our head)
    for (const f of this.flights) {
      if (f.done) continue;
      items.push({ y: f.y0 + (f.y1 - f.y0) * Math.min(1, (Date.now() - f.at) / THROW_MS) + 2, draw: () => drawFlight(c, f, Date.now(), sx, sy, z, 26) });
    }
    // Christmas snowballs in the air
    for (const s of this.snowballs) {
      if (s.done) continue;
      const at = snowballAt(s, Date.now(), this.snowTo(s));
      items.push({ y: at.y + 1, draw: () => drawSnowball(c, sx(at.x), sy(at.y), at.h, z) });
    }
    if (this.held !== null) {
      const hk = this.smash[this.held].kind as PropKind;
      const me = this.me;
      items.push({ y: me.y + 0.5, draw: () => drawProp(c, hk, sx(me.x), sy(me.y - 27 - (me.pose === 'walk' ? Math.abs(Math.sin(now / 90)) : 0)), z) });
    }

    // parked rides (a ridden one is drawn under its rider)
    for (const r of this.snap.rides ?? []) {
      if (r.rider !== null || !inView(r.x, r.y, 30)) continue;
      items.push({ y: r.y, draw: () => drawRide(c, r.k, r.id, sx(r.x), sy(r.y), z, r.f, false, now, r.id === this.snap.nearRide) });
    }

    // people
    const meSay = this.snap.say && now - this.mySayAt < 6000 ? this.snap.say : null;
    const meEmoji = this.snap.emoji && now - this.myEmojiAt < 3000 ? this.snap.emoji : null;
    const near: { id: string; d: number }[] = [];
    const people: { id: string; b: Walker; look: Look; name: string; say: string | null; emoji: string | null; emojiAt: number; mine: boolean; o1?: boolean }[] = [];
    people.push({ id: 'me', b: this.me, look: this.look, name: 'YOU', say: meSay, emoji: meEmoji, emojiAt: this.myEmojiAt, mine: true, o1: this.snap.meO1 });
    const others: typeof people = [];
    for (const p of this.peers.values()) {
      if (!inView(p.x, p.y, 30)) continue;
      others.push({ id: p.view.id, b: p, look: p.view.look, name: p.view.name, say: p.view.say, emoji: p.view.emoji, emojiAt: now - 1000, mine: false, o1: p.view.o1 });
      near.push({ id: p.view.id, d: Math.hypot(p.x - this.me.x, p.y - this.me.y) });
    }
    // names only for the nearest few, so a crowd stays readable
    near.sort((a, b) => a.d - b.d);
    // a big crowd on a slow phone: draw the nearest ones, and anyone talking
    const cap = this.quality ? 60 : 30;
    if (others.length > cap) {
      const keep = new Set(near.slice(0, cap).map((n) => n.id));
      for (const o of others) if (keep.has(o.id) || o.say) people.push(o);
    } else people.push(...others);
    const named = new Set(near.slice(0, 9).map((n) => n.id));
    const labels: (() => void)[] = [];
    for (const pr of people) {
      const { b } = pr;
      const rideKind = pr.mine ? this.myRideKind() : this.peerRideKind(this.peers.get(pr.id)?.view ?? ({} as LobbyPeerView));
      const rideId = pr.mine ? this.snap.myRide ?? 0 : this.peers.get(pr.id)?.view.rd ?? 0;
      items.push({
        y: b.y,
        draw: () => {
          // dances run on the wall clock, so everyone dancing near each other keeps the same beat
          const f = /^dance/.test(b.pose) ? frameAt(b.pose, 0, Date.now()) : frameAt(b.pose, b.since, now);
          const X = sx(b.x);
          const Y = sy(b.y);
          if (pr.mine) {
            // a ring so you can find yourself in a crowd
            c.strokeStyle = 'rgba(255,214,90,0.8)';
            c.lineWidth = Math.max(1, z * 0.7);
            c.beginPath();
            c.ellipse(X, Y - 1, 9 * z, 3.6 * z, 0, 0, Math.PI * 2);
            c.stroke();
          }
          if (pr.look.pet) drawPet(c, pr.look.pet, now, X - 15 * z * b.facing, Y + 1 * z, z, b.facing);
          const bs = this.snap.brawl;
          const bv = bs ? (pr.mine ? bs.me : bs.peers[pr.id]) : undefined;
          const wall = Date.now();
          const ko = bv ? koAge(bv, wall) : -1;
          const lift = ko >= 0 ? 0 : jumpLift(pr.mine ? this.myJumpAt : bs?.jumps?.[pr.id], wall);
          if (rideKind && ko < 0) {
            // on a ride: the scooter under the miner, or the miner sitting in the cart
            const rolling = b.pose === 'walk' || b.path.length > 0;
            const up = lift + RIDE_LIFT[rideKind];
            if (rideKind === 'scoot') drawRide(c, rideKind, rideId, X, Y - lift * z, z, b.facing, rolling, now, false);
            drawMiner(c, pr.look, 'idle' as never, 0, X, Y, z, b.facing, hitFlash(bv, wall) ? 0.45 : 1, up, 0);
            if (rideKind === 'cart') drawRide(c, rideKind, rideId, X, Y - lift * z, z, b.facing, rolling, now, false);
          } else if (ko < 0 || !drawKo(c, pr.look, X, Y, z, b.facing, ko, wall)) {
            // someone else's swing, as their client told us
            const sw = !pr.mine && bv && bv.sw && wall - bv.sw < 540 ? wall - bv.sw : -1;
            const pose = (sw >= 0 ? 'swing' : lift > 0 && b.pose !== 'walk' ? 'walk' : b.pose) as never;
            const pf = sw >= 0 ? Math.min(5, Math.floor(sw / 90)) : lift > 0 && b.pose !== 'walk' ? 2 : f;
            const swAge = sw >= 0 ? sw : pr.mine && wall - this.lastSwingWall < 540 ? wall - this.lastSwingWall : -1;
            const dn = isDance(b.pose) && sw < 0 && lift <= 0 ? Number(b.pose.slice(5)) : 0;
            if (dn) drawDancer(c, pr.look, dn, wall, X, Y, z, b.facing, hitFlash(bv, wall) ? 0.45 : 1);
            else drawMiner(c, pr.look, pose, pf, X, Y, z, b.facing, hitFlash(bv, wall) ? 0.45 : 1, lift, swingTilt(swAge, b.facing));
          }
          if (bs?.on && bv?.on) {
            if (bv.sh) drawShield(c, X, Y - lift * z, z, wall, bv.sh);
            if (ko < 0) drawHp(c, bv, X, Y, z, wall, pr.mine);
          }
          // Christmas: snow on the head of a miner a snowball hit (over the HP bar: it sits on the helmet)
          const snowAt = this.snowHeads.get(pr.id);
          if (snowAt !== undefined && ko < 0) drawSnowPile(c, X, Y - (lift + (rideKind ? RIDE_LIFT[rideKind] : 0) + 25) * z, z, wall - snowAt);
          const lamp = lampOf(pr.look, b.pose as never, f, b.facing);
          if (lamp && (this.quality || pr.mine)) lights.push({ x: (X + lamp[0] * z) * dpr, y: (Y + lamp[1] * z) * dpr, r: 34 * z * dpr, c: '#ffe3a0', k: 1 });
          const show = pr.mine || pr.say || named.has(pr.id);
          if (show) labels.push(() => this.tag(c, pr.name, pr.say, pr.emoji, now - pr.emojiAt, X, Y - (bs?.on && bv?.on ? 33 : 30) * z, z, pr.mine, Boolean(pr.o1)));
        },
      });
    }
    items.sort((a, b) => a.y - b.y);
    for (const it of items) it.draw();

    // footstep dust, coins and so on
    this.parts.draw(c, ox, oy, z);
    this.fx.draw(c, ox, oy, z, Date.now());
    // Christmas: lights strung through the air between the plaza's lamps, above everyone
    if (xmas) for (const st of LOBBY_AIR_STRINGS) if (inView(st.x0 + st.w / 2, st.y0, st.w / 2 + 20)) st.draw(c, ox, oy, z, now, lights, dpr, true);

    // cloud shadows slide over the ground (the sky's clouds are sized for the island, so spread them over this bigger map)
    if (this.quality) {
      c.globalAlpha = 0.1 + 0.08 * (1 - this.sky.night);
      for (const cl of this.sky.clouds) c.drawImage(cl.shadow, Math.round(ox + (cl.x * CLOUD_KX + 26) * z), Math.round(oy + (cl.y * CLOUD_KY + 34) * z), cl.w * CLOUD_S * z, cl.shadow.height * CLOUD_S * z);
      c.globalAlpha = 1;
    }

    // a ring where you tapped
    if (this.tapMark) {
      const k = (performance.now() - this.tapMark.at) / 650;
      if (k < 1) {
        c.strokeStyle = `rgba(255,255,255,${0.8 * (1 - k)})`;
        c.lineWidth = Math.max(1, z * 0.6);
        c.beginPath();
        c.ellipse(sx(this.tapMark.x), sy(this.tapMark.y), (3 + k * 7) * z, (1.4 + k * 3) * z, 0, 0, Math.PI * 2);
        c.stroke();
      } else this.tapMark = null;
    }

    // Hollow Night: a jack-o'-lantern at the foot of every lamp
    if (IS_HOLLOW) {
      m.lamps.forEach(([lx, ly], i) => {
        const X = sx(lx * LT + 17), Y = sy(ly * LT + 14);
        if (X < -60 || X > W + 60 || Y < -60 || Y > H + 60) return;
        drawPumpkin(c, X, Y, z, now, i);
        lights.push({ x: X * dpr, y: (Y - 4 * z) * dpr, r: 34 * z * dpr, c: PUMPKIN_LIGHT, k: flicker(now, i) });
      });
    }
    // night: lamps, windows, the cave mouth, the fountain
    for (const [lx, ly] of m.lamps) {
      const X = sx(lx * LT + 8);
      const Y = sy(ly * LT - 8);
      if (X > -80 && X < W + 80 && Y > -80 && Y < H + 80) lights.push({ x: X * dpr, y: Y * dpr, r: 52 * z * dpr, c: '#ffcf80', k: 0.9 + 0.1 * Math.sin(now / 300 + lx) });
    }
    lights.push({ x: sx(15 * LT + 8) * dpr, y: sy(10 * LT) * dpr, r: 70 * z * dpr, c: '#ff9a3d', k: 1 });
    lights.push({ x: sx(52 * LT + 8) * dpr, y: sy(8 * LT) * dpr, r: 80 * z * dpr, c: '#ffcf80', k: 1 });
    lights.push({ x: sx(36 * LT + 8) * dpr, y: sy(28 * LT + 8) * dpr, r: 60 * z * dpr, c: '#8fd8ff', k: 1 });
    c.setTransform(1, 0, 0, 1, 0, 0);
    this.sky.applyLight(c, this.canvas.width, this.canvas.height, lights, 0, undefined, this.quality === 1);
    // clouds, rain and lightning sit above the light, in screen pixels
    c.globalAlpha = (0.55 + this.sky.rain * 0.2) * (1 - this.sky.night * 0.35);
    for (const cl of this.sky.clouds) c.drawImage(cl.cv, Math.round((ox + cl.x * CLOUD_KX * z) * dpr), Math.round((oy + cl.y * CLOUD_KY * z) * dpr), cl.w * CLOUD_S * z * dpr, cl.cv.height * CLOUD_S * z * dpr);
    c.globalAlpha = 1;
    this.sky.drawRain(c, this.canvas.width, this.canvas.height, Math.max(1, Math.round(dpr)));
    if (xmas && this.snow) this.snow.draw(c, this.canvas.width, this.canvas.height, z * dpr, ox * dpr, oy * dpr, this.quality, this.sky.night);
    this.sky.drawHollow(c, this.canvas.width, this.canvas.height, now, dpr, { right: (this.opts.right ?? 0) * dpr, top: (this.opts.top ?? 0) * dpr });
    if (this.sky.lightning > 0.3) {
      c.fillStyle = `rgba(255,255,255,${(this.sky.lightning - 0.3) * 0.5})`;
      c.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.imageSmoothingEnabled = false;

    // names and bubbles sit above the light
    for (const l of labels) l();
    const hide = this.director?.hide;
    if (!hide?.signs) this.doorSigns(c, sx, sy, z, now);
    if (!hide?.mini) this.minimap(c, W, now);
    if (!hide?.stick && this.opts.touch !== false) this.drawStick(c);

    // the fade as you step through a door
    if (this.leaving) {
      const k = Math.min(1, (performance.now() - this.leaving.at) / 260);
      c.fillStyle = `rgba(7,13,32,${k})`;
      c.fillRect(0, 0, W, H);
    } else {
      const k = 1 - Math.min(1, (performance.now() - this.born) / 380);
      if (k > 0) {
        c.fillStyle = `rgba(7,13,32,${k})`;
        c.fillRect(0, 0, W, H);
      }
    }
  }

  /** Each structure is painted once into its own small canvas, then drawn scaled. */
  private structCache = new Map<string, HTMLCanvasElement>();
  /** the Solana logo, plain (frame -1) and with its glint at eight places */
  private solLogo(frame: number): HTMLCanvasElement {
    const key = `sol-logo-${frame}`;
    const hit = this.structCache.get(key);
    if (hit) return hit;
    const cv = makeCanvas(SOL_LOGO[0], SOL_LOGO[1]);
    paintSolLogo(ctx2d(cv), frame < 0 ? -1 : -0.1 + (frame / 7) * 1.2);
    this.structCache.set(key, cv);
    return cv;
  }
  /** The Player of the Week board, painted again when the name or the XP changes. */
  private potwSprite(): HTMLCanvasElement {
    const p = this.snap?.potw ?? null;
    const key = `potw-${p ? `${p.name}|${p.level}|${p.gain}` : '-'}`;
    const hit = this.structCache.get(key);
    if (hit) return hit;
    for (const k of [...this.structCache.keys()]) if (k.startsWith('potw-')) this.structCache.delete(k);
    const cv = makeCanvas(POTW_W, POTW_H);
    paintPotw(ctx2d(cv), p);
    this.structCache.set(key, cv);
    return cv;
  }
  private signSprite(tx: number, ty: number): HTMLCanvasElement {
    const key = `sign-${tx}-${ty}`;
    const hit = this.structCache.get(key);
    if (hit) return hit;
    const cv = makeCanvas(SIGN_W, SIGN_H);
    paintSign(ctx2d(cv), tx, ty);
    this.structCache.set(key, cv);
    return cv;
  }
  /** A tall pole with its flag waving in the wind. */
  private drawFlagPole(c: Ctx, v: 'us' | 'my' | 'id' | 'ng', X: number, Y: number, z: number, now: number) {
    const key = `flag-${v}`;
    let fl = this.structCache.get(key);
    if (!fl) {
      fl = makeCanvas(FLAG_W, FLAG_H);
      paintFlag(ctx2d(fl), v);
      this.structCache.set(key, fl);
    }
    const u = z;
    const POLE = 48;
    // base and pole
    c.fillStyle = 'rgba(0,0,0,0.22)';
    c.fillRect(X - 5 * u, Y - u, 10 * u, 2 * u);
    c.fillStyle = '#5a5468';
    c.fillRect(X - 4 * u, Y - 3 * u, 8 * u, 3 * u);
    c.fillStyle = '#c9c9d2';
    c.fillRect(X - u, Y - POLE * u, 2 * u, (POLE - 3) * u);
    c.fillStyle = '#8a8a96';
    c.fillRect(X, Y - POLE * u, u, (POLE - 3) * u);
    c.fillStyle = '#ffd24a';
    c.fillRect(X - 1.5 * u, Y - (POLE + 2) * u, 3 * u, 3 * u);
    // the flag, one column at a time, each a little further along the wave
    const top = Y - (POLE - 1) * u;
    const wind = 0.7 + 0.3 * this.sky.wind;
    for (let x = 0; x < FLAG_W; x++) {
      const k = x / FLAG_W;
      const off = Math.sin(now / 170 - x * 0.45 + v.charCodeAt(0)) * 1.6 * k * wind;
      const shade = Math.cos(now / 170 - x * 0.45 + v.charCodeAt(0)) * k;
      c.drawImage(fl, x, 0, 1, FLAG_H, X + (1 + x) * u, top + off * u, u + 0.5, FLAG_H * u);
      if (shade < -0.25) {
        c.fillStyle = `rgba(0,0,0,${Math.min(0.25, -shade * 0.3)})`;
        c.fillRect(X + (1 + x) * u, top + off * u, u + 0.5, FLAG_H * u);
      }
    }
  }
  private smashSprite(kind: 'pot' | 'crate' | 'barrel', broken: boolean): HTMLCanvasElement {
    const key = `smash-${kind}-${broken ? 1 : 0}`;
    const hit = this.structCache.get(key);
    if (hit) return hit;
    const [w, h] = SMASH_DIM[kind];
    const cv = makeCanvas(w, h);
    paintSmash(ctx2d(cv), kind, broken);
    this.structCache.set(key, cv);
    return cv;
  }
  /** How a smashable squashes and tilts right now: wobble from a hit, pop back up after it grows back. */
  private squash(st: Tgt, now: number): { sxk: number; syk: number; rot: number; broken: boolean } {
    const broken = st.broke > 0 && now < st.broke + st.back;
    let sxk = 1;
    let syk = 1;
    let rot = 0;
    if (!broken && st.broke > 0 && now < st.broke + st.back + 260) {
      const t = (now - st.broke - st.back) / 260;
      syk = Math.min(1.12, t * 1.2);
      sxk = 0.8 + 0.2 * Math.min(1, t);
    }
    const w = now - st.hitAt;
    if (!broken && w >= 0 && w < 260) {
      rot = Math.sin(w / 26) * 0.18 * (1 - w / 260) * st.dir;
      sxk *= 1 + 0.12 * (1 - w / 260);
      syk *= 1 - 0.1 * (1 - w / 260);
    }
    return { sxk, syk, rot, broken };
  }
  /** A pot, crate, barrel, bush or stone: whole, wobbling from a hit, bits on the ground, or growing back. */
  private drawSmash(c: Ctx, i: number, X: number, Y: number, z: number, now: number) {
    const st = this.smash[i];
    if (st.held) return;
    if (st.kind === 'gift') return this.drawGiftBox(c, st, X, Y, z, now);
    if (st.away) {
      // thrown: no rubble at home, it just grows back there
      if (st.broke > 0 && now < st.broke + st.back) return;
      st.away = false;
    }
    const q = this.squash(st, now);
    if (q.broken && st.decor) {
      // a few leaves or pebbles where it stood
      const cols = st.kind === 'bush' ? ['#3f8a3a', '#5aa84a', '#2e6a2c'] : ['#8a8a96', '#6a6a76', '#a8a8b2'];
      for (let k = 0; k < 4; k++) {
        c.fillStyle = cols[k % cols.length];
        c.fillRect(Math.round(X + (-5 + k * 3) * z), Math.round(Y - (1 + (k % 2)) * z), 2 * z, z);
      }
      return;
    }
    c.save();
    c.translate(Math.round(X), Math.round(Y));
    if (q.rot) c.rotate(q.rot);
    c.scale(q.sxk, q.syk);
    if (st.decor) {
      const sp = sprite(`${st.decor}-0`);
      const r = rect(`${st.decor}-0`);
      if (sp && r) c.drawImage(sp, 0, 0, r[2], r[3], -r[4] * 2 * z, (-r[5] * 2 - 2) * z, r[2] * 2 * z, r[3] * 2 * z);
    } else {
      const sp = this.smashSprite(st.kind as 'pot' | 'crate' | 'barrel', q.broken);
      c.drawImage(sp, 0, 0, sp.width, sp.height, -(sp.width / 2) * z, -sp.height * z, sp.width * z, sp.height * z);
    }
    c.restore();
  }
  /** A town gift: bigger than the tree's, a glint so you spot it, a shake on the first hit, scraps once smashed. */
  private drawGiftBox(c: Ctx, st: Tgt, X: number, Y: number, z: number, now: number) {
    if (!isXmas()) return;
    const q = this.squash(st, now);
    if (q.broken) {
      // torn paper on the snow
      const cols = ['#d8283a', '#3a9c4a', '#ffd24a', '#f6f2ea'];
      for (let n = 0; n < 5; n++) {
        c.fillStyle = cols[(n + (st.paper ?? 0)) % cols.length];
        c.fillRect(Math.round(X + (-7 + n * 3) * z), Math.round(Y - (1 + (n % 2)) * z), 2 * z, z);
      }
      return;
    }
    // a small hop now and then, so it reads as something to hit
    const hop = Math.sin(now / 260 + st.x) > 0.97 ? 1 : 0;
    c.save();
    c.translate(Math.round(X), Math.round(Y - hop * z));
    if (q.rot) c.rotate(q.rot);
    c.scale(q.sxk, q.syk);
    drawGift(c, st.paper ?? 0, 0, 0, z * 1.6);
    c.restore();
    const g = (now / 1400 + st.x * 0.01) % 1;
    if (g < 0.12) {
      c.fillStyle = '#ffffff';
      const gx = Math.round(X + 5 * z);
      const gy = Math.round(Y - 17 * z);
      c.fillRect(gx - z, gy, 3 * z, z);
      c.fillRect(gx, gy - z, z, 3 * z);
    }
  }
  /** An ore vein: shakes under each hit, crumbles to rubble on the last, and grows back much later. */
  private drawVein(c: Ctx, i: number, X: number, Y: number, z: number, now: number, lights: { x: number; y: number; r: number; c: string; k: number }[]) {
    const st = this.smash[i];
    const q = this.squash(st, now);
    if (q.broken) {
      for (const [dx, dy, w, h, col] of [[-12, -4, 6, 4, '#3b3544'], [-5, -6, 8, 6, '#4a4458'], [4, -4, 7, 4, '#3b3544'], [-2, -2, 4, 2, '#ffd24a'], [9, -2, 3, 2, '#6a6480']] as [number, number, number, number, string][]) {
        c.fillStyle = col;
        c.fillRect(Math.round(X + dx * z), Math.round(Y + dy * z), w * z, h * z);
      }
      return;
    }
    // a hit shakes it side to side (no transform, so its glow stays put)
    const jx = q.rot ? Math.round(q.rot * 14 * z) : 0;
    this.drawStruct(c, 'ore-vein', X + jx, Y, z, now, lights);
    // cracks show how close it is to breaking
    const dmg = st.maxHp - st.hp;
    if (dmg > 0) {
      c.fillStyle = '#16121c';
      for (let k = 0; k < dmg; k++) c.fillRect(Math.round(X + (-10 + k * 5) * z), Math.round(Y - (8 + (k % 2) * 5) * z), z, 4 * z);
    }
  }
  /** Land a swing on a smashable: chips fly, and the last hit breaks it. Breaking heals; an ore vein pays XP. */
  private smashHit(i: number, dir: number) {
    const st = this.smash[i];
    const now = Date.now();
    if (st.broke > 0 && now < st.broke + st.back) return;
    const x = st.x;
    const y = st.y - 2;
    const cols = st.kind === 'gift' ? ['#d8283a', '#3a9c4a', '#ffd24a', '#3a7cff', '#f6f2ea'] : st.kind === 'bush' ? ['#3f8a3a', '#5aa84a', '#2e6a2c', '#ff6a8a'] : st.kind === 'stone' || st.kind === 'boulder' ? ['#8a8a96', '#6a6a76', '#a8a8b2'] : st.kind === 'vein' ? ['#ffd24a', '#f2a020', '#4a4458', '#6a6480'] : SMASH_COLORS[st.kind];
    st.hitAt = now;
    st.dir = dir;
    st.hp--;
    this.fx.impact(x, y - 6, now, st.kind === 'vein' ? '#ffd24a' : '#ffe9a0', 0.8);
    if (st.hp > 0) {
      this.parts.burst('chip', x, y - 4, 5, 22, 18, cols, 0.5);
      if (st.kind === 'vein') this.parts.burst('spark', x, y - 8, 4, 20, 20, ['#ffd24a', '#fff3b0'], 0.4);
      this.emit({ t: 'sfx', name: 'pop' });
      return;
    }
    st.broke = now;
    st.hp = st.maxHp;
    this.parts.burst('chip', x, y - 6, 16, 46, 34, cols, 0.8);
    this.parts.burst(st.kind === 'bush' ? 'leaf' : 'dust', x, y, 8, 22, 10, st.kind === 'bush' ? ['#3f8a3a', '#5aa84a'] : ['#f2e6c8', '#d8c8a8'], 0.6);
    if (st.kind === 'pot' && Math.random() < 0.5) this.parts.burst('coin', x, y - 6, 3, 18, 30, ['#ffd24a', '#ffe27a'], 0.9);
    this.fx.say(x, y - 22, st.kind === 'vein' ? 'CRACKED!' : 'SMASH!', '#ffcf4a', now);
    this.emit({ t: 'smash' });
    if (st.kind === 'gift' && st.gift) {
      // confetti and a puff of snow; the app asks the server for the candy cane
      this.parts.burst('star', x, y - 10, 12, 34, 40, ['#ff4a5a', '#ffd24a', '#7cff6b', '#7fc8ff', '#ffffff'], 1);
      this.parts.burst('dust', x, y - 4, 10, 26, 14, ['#ffffff', '#e8f2ff'], 0.8);
      this.emit({ t: 'gift', id: st.gift });
    }
    if (st.xp) {
      // an ore vein pays a little XP, more often a little than a lot
      const [lo, hi] = st.xp;
      const n = lo + Math.floor(Math.pow(Math.random(), 1.6) * (hi - lo + 1));
      this.parts.burst('gold', x, y - 8, 10, 30, 36, ['#ffd24a', '#ffe27a', '#fff3b0'], 0.9);
      this.fx.say(this.me.x, this.me.y - 50, `+${n} XP`, '#7fe3ff', now + 150);
      this.emit({ t: 'xp', n });
    }
    // breaking it patches you up
    const b = this.snap.brawl;
    if (st.heal && b && b.on && !b.me.ko && b.me.hp < 100) {
      this.fx.say(this.me.x, this.me.y - 44, `+${st.heal} HP`, '#7cff6b', now + 120);
      this.parts.burst('star', this.me.x, this.me.y - 14, 6, 14, 20, ['#7cff6b', '#c8ffb8', '#ffffff'], 0.6);
      this.emit({ t: 'heal', hp: st.heal });
    }
    this.fx.impact(x, y - 6, now + 40, '#ffcf4a', st.kind === 'vein' ? 1.6 : 1.3);
    this.fx.shake(120, st.kind === 'vein' ? 1.8 : 1.2, now);
    this.emit({ t: 'sfx', name: 'pop' });
  }
  private structSprite(kind: string): HTMLCanvasElement {
    const hit = this.structCache.get(kind);
    if (hit) return hit;
    const dims: Record<string, [number, number]> = { arena: FIGHTCLUB ? [STREET_W, STREET_H] : [176, 128], tent: [50, 40], fire: [20, 8], cart: [44, 26], crates: [20, 22], barrel: [14, 18], 'stall-red': [52, 46], 'stall-teal': [52, 46], rack: [36, 24], boulder: [30, 22], 'sol-crystal': SOL_BASE, 'ore-vein': [34, 26], lighthouse: [1, 1] };
    const [w, h] = dims[kind] ?? [16, 16];
    const cv = makeCanvas(w, h);
    const g = ctx2d(cv);
    const P = (x: number, y: number, ww: number, hh: number, col: string) => {
      g.fillStyle = col;
      g.fillRect(x, y, ww, hh);
    };
    if (kind === 'tent') {
      for (let y = 0; y < 34; y++) {
        const hw = Math.round(1 + (y / 33) * 23);
        for (let x = -hw; x < hw; x++) {
          const band = Math.floor((x + 24) / 7) % 2;
          const shade = x > 6 ? 0.82 : 1;
          const base = band ? [244, 234, 219] : [216, 72, 58];
          P(25 + x, 2 + y, 1, 1, `rgb(${Math.round(base[0] * shade)},${Math.round(base[1] * shade)},${Math.round(base[2] * shade)})`);
        }
      }
      P(25, 0, 1, 4, '#5e4126');
      P(25, 0, 6, 3, '#ffd24a');
      for (let y = 0; y < 16; y++) P(25 - Math.round(1 + (y / 15) * 6), 22 + y, Math.round(2 + (y / 15) * 12), 1, '#2a1a10');
      P(2, 36, 46, 2, '#3b6a2a');
    } else if (kind === 'fire') {
      P(3, 3, 14, 3, '#4a331c');
      P(3, 3, 14, 1, '#6b4a2b');
      P(5, 1, 3, 3, '#5e4126');
      P(12, 1, 3, 3, '#5e4126');
      P(1, 5, 18, 3, '#8f887c');
    } else if (kind === 'cart') {
      P(0, 22, 44, 2, '#8a8a96');
      P(6, 6, 32, 14, '#6b4a2b');
      P(6, 6, 32, 2, '#8b6a42');
      P(6, 18, 32, 2, '#4a331c');
      for (let k = 0; k < 9; k++) P(9 + k * 3, 3 + (k % 3), 3, 4, k % 2 ? '#ffd24a' : '#f2a020');
      P(12, 1, 3, 3, '#ffe27a');
      for (const wx of [10, 30]) {
        P(wx, 18, 6, 6, '#26202e');
        P(wx + 2, 20, 2, 2, '#8a8a96');
      }
    } else if (kind === 'crates') {
      P(1, 10, 18, 12, '#a97b48');
      P(1, 10, 18, 2, '#c79a60');
      P(1, 20, 18, 2, '#6e4a26');
      P(9, 10, 2, 12, '#6e4a26');
      P(4, 0, 13, 11, '#b78049');
      P(4, 0, 13, 2, '#d8a468');
      P(10, 0, 1, 11, '#6e4a26');
    } else if (kind === 'barrel') {
      P(1, 2, 12, 15, '#7a5330');
      P(2, 0, 10, 3, '#8f6a3e');
      P(1, 5, 12, 1, '#3b2a18');
      P(1, 12, 12, 1, '#3b2a18');
      P(3, 3, 2, 13, '#9a7040');
      P(0, 16, 14, 2, 'rgba(0,0,0,0.25)');
    } else if (kind === 'stall-red' || kind === 'stall-teal') {
      const c1 = kind === 'stall-red' ? '#d8483a' : '#2f9a8a';
      for (let x = 0; x < 52; x += 6) {
        P(x, 8, 6, 12, (x / 6) % 2 ? '#f4eadb' : c1);
        P(x, 20, 6, 3, (x / 6) % 2 ? c1 : '#f4eadb');
      }
      P(-0, 6, 52, 2, '#5e4126');
      P(2, 22, 3, 22, '#5e4126');
      P(47, 22, 3, 22, '#5e4126');
      P(4, 30, 44, 14, '#8a6238');
      P(4, 30, 44, 2, '#a97b48');
      const gem = ['#3de0c8', '#ff4fd8', '#ffd24a', '#8fb8ff', '#c7f284', '#ff6a4f'];
      for (let k = 0; k < 8; k++) {
        P(8 + k * 5, 25, 3, 5, gem[(k + (kind === 'stall-red' ? 0 : 2)) % 6]);
        P(8 + k * 5, 25, 3, 1, 'rgba(255,255,255,0.7)');
      }
      P(0, 44, 52, 2, 'rgba(0,0,0,0.22)');
    } else if (kind === 'rack') {
      P(1, 6, 3, 18, '#5e4126');
      P(32, 6, 3, 18, '#5e4126');
      P(0, 4, 36, 3, '#7a5330');
      for (const x of [7, 16, 25]) {
        P(x + 1, 8, 2, 12, '#8b6a42');
        P(x - 3, 8, 10, 2, '#b8c4d6');
        P(x - 3, 10, 2, 2, '#b8c4d6');
        P(x + 5, 10, 2, 2, '#b8c4d6');
      }
    } else if (kind === 'boulder') {
      const sp = sprite('prop-boulder-b-0');
      const r = rect('prop-boulder-b-0');
      if (sp && r) g.drawImage(sp, 0, 0, r[2], r[3], 0, 0, 30, 22);
    } else if (kind === 'sol-crystal') {
      paintSolBase(g);
    } else if (kind === 'arena') {
      if (FIGHTCLUB) paintFightclubStreet(g);
      else paintColosseum(g);
    } else if (kind === 'ore-vein') {
      // a dark rock with warm ore running through it
      for (let y = 0; y < 22; y++) {
        const hw = Math.round(5 + Math.sin((y / 21) * Math.PI) * 11);
        for (let x = -hw; x < hw; x++) P(17 + x, 2 + y, 1, 1, x > 3 ? '#3b3544' : y < 6 ? '#6a6480' : '#4a4458');
      }
      for (const [x, y, c] of [[9, 8, '#ffd24a'], [14, 14, '#f2a020'], [21, 9, '#ffe27a'], [24, 16, '#ffd24a'], [17, 5, '#fff3b0']] as [number, number, string][]) {
        P(x, y, 4, 4, c);
        P(x, y, 4, 1, 'rgba(255,255,255,0.7)');
      }
      P(2, 24, 30, 2, 'rgba(0,0,0,0.25)');
    }
    this.structCache.set(kind, cv);
    return cv;
  }

  private drawStruct(c: Ctx, kind: string, X: number, Y: number, z: number, now: number, lights: { x: number; y: number; r: number; c: string; k: number }[]) {
    if (kind === 'lighthouse') {
      draw(c, 'prop-lighthouse-0', X, Y, z * 2);
      const night = this.sky.night;
      if (night > 0.2) {
        c.fillStyle = '#ffe9a0';
        c.fillRect(X - 3 * z, Y - 56 * z, 6 * z, 5 * z);
        lights.push({ x: X * this.dpr, y: (Y - 52 * z) * this.dpr, r: 60 * z * this.dpr, c: '#ffe9a0', k: 1 });
      }
      return;
    }
    if (kind === 'arena' && FIGHTCLUB) X += FIGHTCLUB_SHIFT * z;
    const sp = this.structSprite(kind);
    const w = sp.width;
    const h = sp.height;
    const scale = kind === 'boulder' ? 1 : 1;
    c.drawImage(sp, 0, 0, w, h, Math.round((X - (w / 2) * z) * this.dpr) / this.dpr, Math.round((Y - h * z) * this.dpr) / this.dpr, w * z * scale, h * z * scale);
    if (kind === 'fire') {
      const f = Math.floor(now / 110) % 3;
      const fl = ['#ff9a3d', '#ffd24a', '#ff6a2a'];
      for (let k = 0; k < 3; k++) {
        const hgt = 7 + ((f + k) % 3) * 3;
        c.fillStyle = fl[(k + f) % 3];
        c.fillRect(X + (-4 + k * 3) * z, Y - (3 + hgt) * z, 3 * z, hgt * z);
      }
      if (Math.random() < 0.2) this.parts.spawn('ember', X / z * 0 + this.cam.x + (X - this.centreX()) / z, this.cam.y + (Y - this.centreY()) / z - 6, { vz: 14, life: 0.8, c: '#ffb347' });
      lights.push({ x: X * this.dpr, y: (Y - 6 * z) * this.dpr, r: 70 * z * this.dpr, c: '#ff9a3d', k: 0.85 + 0.15 * Math.sin(now / 90) });
    } else if (kind === 'stall-red' || kind === 'stall-teal') {
      lights.push({ x: X * this.dpr, y: (Y - 30 * z) * this.dpr, r: 40 * z * this.dpr, c: '#ffcf80', k: 1 });
    } else if (kind === 'sol-crystal') {
      // the Solana logo floats over its pedestal, bobbing, with a glint running across now and then
      const bob = Math.sin(now / 650 + X * 0.01) * 1.6;
      const [lw, lh] = SOL_LOGO;
      const cyc = (now / 2600 + X * 0.0007) % 1;
      const frame = cyc < 0.4 ? Math.floor((cyc / 0.4) * 8) : -1;
      const logo = this.solLogo(frame);
      const ly = Y - (SOL_BASE[1] + 5 + bob + lh) * z;
      // a soft halo behind it
      c.globalAlpha = 0.22 + 0.08 * Math.sin(now / 420 + X);
      c.fillStyle = '#9945ff';
      c.beginPath();
      c.ellipse(X, ly + (lh / 2) * z, (lw / 2 + 5) * z, (lh / 2 + 4) * z, 0, 0, Math.PI * 2);
      c.fill();
      c.globalAlpha = 1;
      c.drawImage(logo, 0, 0, lw, lh, Math.round((X - (lw / 2) * z) * this.dpr) / this.dpr, Math.round(ly * this.dpr) / this.dpr, lw * z, lh * z);
      // a beam of light from the pedestal up into the logo
      c.globalAlpha = 0.18;
      c.fillStyle = '#7ff5c8';
      c.fillRect(X - 7 * z, ly + lh * z, 14 * z, (5 + bob + 1) * z);
      c.globalAlpha = 1;
      const k = 0.8 + 0.2 * Math.sin(now / 420 + X);
      lights.push({ x: X * this.dpr, y: (ly + (lh / 2) * z) * this.dpr, r: 62 * z * this.dpr, c: Math.sin(now / 1300 + X) > 0 ? '#9a6bff' : '#5cf0c0', k });
      for (let i = 0; i < 4; i++) {
        const t = (now / 1800 + i / 4) % 1;
        c.fillStyle = i % 2 ? '#14f195' : '#dc1fff';
        c.globalAlpha = 1 - t;
        c.fillRect(Math.round(X + Math.sin(i * 2.4 + now / 900) * 14 * z), Math.round(ly + (lh - t * (lh + 18)) * z), 2 * z, 2 * z);
      }
      c.globalAlpha = 1;
    } else if (kind === 'arena' && FIGHTCLUB) {
      // the street Fightclub: the neon pulses and now and then flickers, the drum fires dance, the lamps hold steady
      const sp0 = X - (sp.width / 2) * z;
      const sy0 = Y - sp.height * z;
      const flick = Math.floor(now / 90) % 47 === 0 ? 0.25 : 1;
      for (const l of STREET_LIGHTS) {
        const k = l.kind === 'neon' ? (0.85 + 0.15 * Math.sin(now / 900)) * flick : l.kind === 'fire' ? 0.7 + 0.3 * Math.abs(Math.sin(now / 97 + l.x)) : 1;
        lights.push({ x: (sp0 + l.x * z) * this.dpr, y: (sy0 + l.y * z) * this.dpr, r: l.r * z * this.dpr, c: l.c, k });
      }
      // the drum fires: a few live flame tongues over the painted ones
      for (const fx of [88, 200]) {
        for (let i = 0; i < 4; i++) {
          const fh = 3 + Math.abs(Math.sin(now / 80 + i * 1.7 + fx)) * 6;
          c.fillStyle = i % 2 ? '#ffc93c' : '#ff8a30';
          c.fillRect(sp0 + (fx - 5 + i * 3) * z, sy0 + (STREET_H - 8 - 16 - fh - 4) * z, 2 * z, fh * z);
        }
      }
    } else if (kind === 'arena') {
      const sp0 = X - (sp.width / 2) * z;
      const sy0 = Y - sp.height * z;
      // flags on the rim
      for (const [fx, fy] of ARENA_FLAGS) {
        const px = sp0 + (fx + 1) * z;
        const py = sy0 + (fy - 14) * z;
        for (let k = 0; k < 7; k++) {
          const wave = Math.round(Math.sin(now / 160 - k * 0.9 + fx) * 1.2);
          c.fillStyle = k < 2 ? '#ffd24a' : fx === 88 ? '#3de0c8' : '#c8323a';
          c.fillRect(px + k * z, py + wave * z, z, 4 * z);
        }
      }
      // torches by the gate
      const f = Math.floor(now / 100) % 3;
      for (const [tx, ty] of ARENA_TORCHES) {
        const px = sp0 + tx * z;
        const py = sy0 + ty * z;
        const fl = ['#ff9a3d', '#ffd24a', '#ff6a2a'];
        for (let k = 0; k < 3; k++) {
          const hgt = 3 + ((f + k) % 3) * 1.5;
          c.fillStyle = fl[(k + f) % 3];
          c.fillRect(px + (-1.5 + k) * z, py - (2 + hgt) * z, z, hgt * z);
        }
        lights.push({ x: (px + 0.5 * z) * this.dpr, y: (py - 4 * z) * this.dpr, r: 46 * z * this.dpr, c: '#ff9a3d', k: 0.85 + 0.15 * Math.sin(now / 90 + tx) });
      }
      // the warm glow of the arena inside the gate
      lights.push({ x: X * this.dpr, y: (Y - 14 * z) * this.dpr, r: 40 * z * this.dpr, c: '#ffb870', k: 0.8 });
    } else if (kind === 'ore-vein') {
      lights.push({ x: X * this.dpr, y: (Y - 12 * z) * this.dpr, r: 34 * z * this.dpr, c: '#ffcf60', k: 0.7 + 0.3 * Math.sin(now / 300 + Y) });
    } else if (kind === 'tent') {
      lights.push({ x: X * this.dpr, y: (Y - 8 * z) * this.dpr, r: 26 * z * this.dpr, c: '#ffb870', k: 0.9 });
    }
  }

  private lampPost(c: Ctx, X: number, Y: number, z: number, now: number) {
    const u = Math.max(1, Math.round(z));
    c.fillStyle = '#3b3544';
    c.fillRect(X - u, Y - 20 * u, 2 * u, 20 * u);
    c.fillRect(X - 3 * u, Y - 2 * u, 6 * u, 2 * u);
    c.fillStyle = '#26202e';
    c.fillRect(X - 3 * u, Y - 25 * u, 6 * u, 1 * u);
    c.fillStyle = this.sky.night > 0.2 ? '#ffe6a0' : '#d8c890';
    c.fillRect(X - 2 * u, Y - 24 * u, 4 * u, 4 * u);
    c.fillStyle = '#26202e';
    c.fillRect(X - 3 * u, Y - 20 * u, 6 * u, 1 * u);
    c.fillRect(X - 1 * u, Y - 27 * u, 2 * u, 2 * u);
    void now;
  }

  private spout(c: Ctx, X: number, Y: number, z: number, now: number) {
    const u = Math.max(1, Math.round(z));
    c.fillStyle = '#e6f6ff';
    for (let k = 0; k < 14; k++) {
      const t = ((now / 900 + k / 14) % 1);
      const a = (k / 14) * Math.PI * 2;
      const r = Math.sin(t * Math.PI) * 0 + t * 15;
      const h = Math.sin(t * Math.PI) * 17;
      c.globalAlpha = 0.9 - t * 0.4;
      c.fillRect(Math.round(X + Math.cos(a) * r * z), Math.round(Y - 8 * z - h * z + t * 4 * z), u * 1.5, u * 1.5);
    }
    c.globalAlpha = 1;
    // the top jet
    for (let k = 0; k < 5; k++) {
      const t = ((now / 700 + k / 5) % 1);
      c.fillStyle = '#ffffff';
      c.fillRect(Math.round(X - u / 2), Math.round(Y - 10 * z - (t < 0.5 ? t : 1 - t) * 30 * z), u, u * 2);
    }
    // ripples on the basin
    c.strokeStyle = 'rgba(255,255,255,0.45)';
    c.lineWidth = Math.max(1, z * 0.5);
    for (let k = 0; k < 2; k++) {
      const t = ((now / 1500 + k / 2) % 1);
      c.beginPath();
      c.ellipse(X, Y + 1 * z, (6 + t * 14) * z, (4.6 + t * 10) * z * 0.78, 0, 0, Math.PI * 2);
      c.globalAlpha = 1 - t;
      c.stroke();
    }
    c.globalAlpha = 1;
  }

  private furniture(c: Ctx, kind: string, X: number, Y: number, z: number) {
    const u = Math.max(1, Math.round(z));
    if (kind === 'board') {
      c.fillStyle = '#5e4126';
      c.fillRect(X - 14 * u, Y - 22 * u, 2 * u, 22 * u);
      c.fillRect(X + 12 * u, Y - 22 * u, 2 * u, 22 * u);
      c.fillStyle = '#8a6238';
      c.fillRect(X - 16 * u, Y - 28 * u, 32 * u, 18 * u);
      c.fillStyle = '#c79a60';
      c.fillRect(X - 14 * u, Y - 26 * u, 28 * u, 14 * u);
      for (const [px, py, col] of [[-12, -25, '#fff6d8'], [-3, -25, '#ffe9a6'], [6, -24, '#d8f0ff'], [-9, -18, '#ffd8e6'], [2, -18, '#fff6d8']] as [number, number, string][]) {
        c.fillStyle = col;
        c.fillRect(X + px * u, Y + py * u, 7 * u, 5 * u);
        c.fillStyle = '#d8483a';
        c.fillRect(X + (px + 3) * u, Y + (py - 1) * u, u, u);
      }
    } else {
      c.fillStyle = '#5e4126';
      c.fillRect(X - 14 * u, Y - 4 * u, 2 * u, 5 * u);
      c.fillRect(X + 12 * u, Y - 4 * u, 2 * u, 5 * u);
      c.fillStyle = '#a97b48';
      c.fillRect(X - 15 * u, Y - 8 * u, 30 * u, 4 * u);
      c.fillStyle = '#c79a60';
      c.fillRect(X - 15 * u, Y - 8 * u, 30 * u, u);
      c.fillStyle = '#8a6238';
      c.fillRect(X - 15 * u, Y - 14 * u, 30 * u, 3 * u);
    }
  }

  /** A name, and what someone just said, above their head. */
  private tag(c: Ctx, name: string, say: string | null, emoji: string | null, emojiAge: number, X: number, Y: number, z: number, mine: boolean, o1 = false) {
    const fs = Math.max(1, Math.round(1.6 * this.dpr) / this.dpr);
    const w = textWidth(name) * fs;
    const padX = 3 * fs;
    let y = Y - 9 * fs;
    // the "Own at least 1 ORE" badge: a gold pill after the name, the pair centred over the miner
    const BADGE = 'OWN 1 ORE';
    const bw = o1 ? textWidth(BADGE) * fs + padX * 2 : 0;
    const gap = o1 ? 2 * fs : 0;
    const nx = X - (bw + gap) / 2;
    c.fillStyle = mine ? 'rgba(60,40,0,0.78)' : 'rgba(7,13,32,0.72)';
    c.fillRect(Math.round(nx - w / 2 - padX), Math.round(y - 2 * fs), Math.round(w + padX * 2), Math.round(9 * fs));
    text(c, name, Math.round(nx - w / 2), Math.round(y), fs, mine ? '#ffd24a' : '#ffffff');
    if (o1) {
      const bx = nx + w / 2 + padX + gap;
      c.fillStyle = '#2a1400';
      c.fillRect(Math.round(bx - fs), Math.round(y - 3 * fs), Math.round(bw + 2 * fs), Math.round(11 * fs));
      c.fillStyle = '#ffcf4a';
      c.fillRect(Math.round(bx), Math.round(y - 2 * fs), Math.round(bw), Math.round(9 * fs));
      text(c, BADGE, Math.round(bx + padX), Math.round(y), fs, '#070d20');
    }
    if (say) {
      const lines = wrap(say.toUpperCase(), 20);
      const lw = Math.max(...lines.map((l) => textWidth(l))) * fs;
      const lh = 8 * fs;
      const bw = lw + 8 * fs;
      const bh = lines.length * lh + 6 * fs;
      const bx = Math.round(X - bw / 2);
      const by = Math.round(y - 6 * fs - bh);
      c.fillStyle = '#ffffff';
      c.fillRect(bx, by, Math.round(bw), Math.round(bh));
      c.fillStyle = '#1a1a2e';
      c.fillRect(bx, by, Math.round(bw), Math.round(fs));
      c.fillRect(bx, by + Math.round(bh) - Math.round(fs), Math.round(bw), Math.round(fs));
      c.fillRect(bx, by, Math.round(fs), Math.round(bh));
      c.fillRect(bx + Math.round(bw) - Math.round(fs), by, Math.round(fs), Math.round(bh));
      // the little tail
      c.fillStyle = '#ffffff';
      c.fillRect(Math.round(X - 2 * fs), by + Math.round(bh), Math.round(4 * fs), Math.round(3 * fs));
      c.fillStyle = '#1a1a2e';
      c.fillRect(Math.round(X - 2 * fs), by + Math.round(bh), Math.round(fs), Math.round(3 * fs));
      c.fillRect(Math.round(X + fs), by + Math.round(bh), Math.round(fs), Math.round(3 * fs));
      lines.forEach((l, i) => text(c, l, Math.round(X - (textWidth(l) * fs) / 2), by + Math.round(3 * fs + i * lh), fs, '#1a1a2e'));
      y = by - 6 * fs;
    }
    if (emoji) {
      const ic = sprite(`ui-${emoji}`);
      if (ic) {
        // a pixel icon, a whole number of device pixels per art pixel so it stays crisp
        const s = Math.max(1, Math.round(Math.max(1.6, z * 0.9) * this.dpr)) / this.dpr;
        const bob = Math.min(10, emojiAge / 160) * fs;
        c.globalAlpha = Math.max(0, 1 - emojiAge / 3000);
        c.drawImage(ic, Math.round(X - 8 * s), Math.round(y - 4 * fs - bob - 8 * s), 16 * s, 16 * s);
        c.globalAlpha = 1;
      }
    }
  }

  /** The signs over the three doors, and an arrow at the screen edge for any that are out of view. */
  private doorSigns(c: Ctx, sx: (x: number) => number, sy: (y: number) => number, z: number, now: number) {
    const fs = Math.max(1, Math.round(1.7 * this.dpr) / this.dpr);
    const { W, H } = this;
    const top = this.opts.top + 6;
    const bottom = H - this.opts.bottom - 6;
    for (const d of DOORS) {
      const wx = (d.x + d.w / 2) * LT;
      const wy = d.id === 'cave' ? d.y * LT - 20 : d.id === 'market' ? d.y * LT - 66 : d.id === 'tunnel' || d.id === 'pot' || d.id === 'crash' ? d.y * LT - 4 * LT - 22 : d.id === 'arena' ? d.y * LT - (FIGHTCLUB ? 224 : 136) : d.y * LT - 34;
      const X = sx(wx);
      const Y = sy(wy) + Math.sin(now / 420 + d.x) * 2;
      const near = Math.hypot(this.me.x - wx, this.me.y - d.y * LT) < 110;
      const col = DOOR_COLOR[d.id];
      if (X > 24 && X < W - 24 && Y > top && Y < bottom) {
        // ORE Island carries ORE's mark: a ring with a slash through it
        const logo = d.id === 'island' ? 14 * fs : 0;
        const tw = Math.max(textWidth(d.label), textWidth(d.sub) * 0.6) * fs;
        const bw = tw + 12 * fs + logo;
        const bh = 20 * fs;
        const bx = Math.round(X - bw / 2);
        const by = Math.round(Y - bh);
        c.fillStyle = 'rgba(7,13,32,0.86)';
        c.fillRect(bx, by, Math.round(bw), Math.round(bh));
        c.fillStyle = col;
        c.fillRect(bx, by, Math.round(bw), Math.round(2 * fs));
        c.fillRect(bx, by + Math.round(bh - fs), Math.round(bw), Math.round(fs));
        textCentered(c, d.label, X + logo / 2, by + 5 * fs, fs, near ? '#ffffff' : col);
        textCentered(c, d.sub.toUpperCase(), X + logo / 2, by + 13 * fs, fs * 0.6 < 1 ? 1 : fs * 0.6, '#c9d4ff');
        if (logo) {
          const lx = bx + 6 * fs + 4 * fs;
          const ly = by + bh / 2 + fs * 0.5;
          c.fillStyle = '#0a0a14';
          c.fillRect(Math.round(lx - 6 * fs), Math.round(by + 3 * fs), Math.round(12 * fs), Math.round(bh - 5 * fs));
          c.strokeStyle = '#ffffff';
          c.lineWidth = Math.max(1.5, 1.7 * fs);
          c.beginPath();
          c.arc(lx, ly, 3.4 * fs, 0, Math.PI * 2);
          c.stroke();
          c.lineCap = 'butt';
          c.beginPath();
          c.moveTo(lx - 5.2 * fs, ly + 5.2 * fs);
          c.lineTo(lx - 2.2 * fs, ly + 2.2 * fs);
          c.moveTo(lx + 2.2 * fs, ly - 2.2 * fs);
          c.lineTo(lx + 5.2 * fs, ly - 5.2 * fs);
          c.stroke();
        }
        // an arrow pointing down at the door
        c.fillStyle = col;
        const ay = by + Math.round(bh) + 2;
        c.fillRect(Math.round(X - 3 * fs), ay, Math.round(6 * fs), Math.round(fs));
        c.fillRect(Math.round(X - 2 * fs), ay + Math.round(fs), Math.round(4 * fs), Math.round(fs));
        c.fillRect(Math.round(X - fs), ay + Math.round(2 * fs), Math.round(2 * fs), Math.round(fs));
      } else {
        // off screen: a coloured dot on the edge, pointing the way
        const ex = Math.max(18, Math.min(W - 18, X));
        const ey = Math.max(top + 12, Math.min(bottom - 12, Y));
        c.fillStyle = 'rgba(7,13,32,0.86)';
        c.beginPath();
        c.arc(ex, ey, 11, 0, Math.PI * 2);
        c.fill();
        c.strokeStyle = col;
        c.lineWidth = 2;
        c.stroke();
        textCentered(c, ({ island: 'I', cave: 'C', market: 'M', tunnel: 'T', pot: 'G', crash: 'X', arena: 'A' } as Record<DoorId, string>)[d.id], ex, ey - 3 * fs, fs, col);
      }
    }
  }

  private drawStick(c: Ctx) {
    if (this.leaving) return;
    const b = this.stickBase();
    const on = Boolean(this.stick);
    c.globalAlpha = on ? 0.95 : 0.7;
    c.fillStyle = 'rgba(7,13,32,0.55)';
    c.beginPath();
    c.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = '#ffd24a';
    c.lineWidth = 2;
    c.stroke();
    c.fillStyle = 'rgba(255,210,74,0.55)';
    for (const [ax, ay] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
      c.beginPath();
      c.moveTo(b.x + ax * (b.r - 7) - ay * 6, b.y + ay * (b.r - 7) + ax * 6);
      c.lineTo(b.x + ax * (b.r - 7) + ay * 6, b.y + ay * (b.r - 7) - ax * 6);
      c.lineTo(b.x + ax * (b.r - 16), b.y + ay * (b.r - 16));
      c.fill();
    }
    const kx = b.x + (this.stick ? this.stick.dx : 0) * b.r * 0.62;
    const ky = b.y + (this.stick ? this.stick.dy : 0) * b.r * 0.62;
    c.fillStyle = on ? '#ffd24a' : '#e6b83a';
    c.beginPath();
    c.arc(kx, ky, 21, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#fff1a8';
    c.beginPath();
    c.arc(kx - 5, ky - 6, 7, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = '#8a4b0a';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(kx, ky, 21, 0, Math.PI * 2);
    c.stroke();
    c.globalAlpha = 1;
  }

  private minimap(c: Ctx, W: number, now: number) {
    if (!this.mini) return;
    const k = 2;
    const w = Math.round(LCOLS * k);
    const h = Math.round(LROWS * k);
    const x = W - (this.opts.right ?? 0) - w - 10;
    const y = this.opts.top + 6;
    this.minimapRect = { x, y, w, h };
    c.globalAlpha = 0.92;
    c.fillStyle = '#070d20';
    c.fillRect(x - 2, y - 2, w + 4, h + 4);
    c.drawImage(this.mini, x, y, w, h);
    c.globalAlpha = 1;
    c.strokeStyle = '#ffd24a';
    c.lineWidth = 1;
    c.strokeRect(x - 1.5, y - 1.5, w + 3, h + 3);
    const to = (wx: number, wy: number): [number, number] => [x + (wx / LW) * w, y + (wy / LH) * h];
    // landmarks: a pixel icon and a name for every place worth walking to
    const marks: [number, number, string, string, string][] = [
      [15.5, 8.2, 'ui-pick', 'CAVE', DOOR_COLOR.cave],
      [52.5, 7.4, 'ui-gift', 'MARKET', DOOR_COLOR.market],
      [64, 26.5, 'ui-gem', 'ISLAND', DOOR_COLOR.island],
      [36.5, 39.6, 'ui-cart', 'GAMES', DOOR_COLOR.pot],
      [36.5, 25.2, 'ui-star', 'PLAZA', '#ffe27a'],
      [8.5, 17.5, 'ui-fire', 'CAMP', '#ff9a3d'],
      [8.5, 26, 'ui-trophy', FIGHTCLUB ? 'FIGHTCLUB' : 'ARENA', DOOR_COLOR.arena],
    ];
    const ms = 10;
    for (const [tx, ty, icon, label, col] of marks) {
      const [dx, dy] = to(tx * LT, ty * LT);
      const sp = sprite(icon);
      const ix = Math.round(dx - ms / 2);
      const iy = Math.round(dy - ms / 2);
      c.fillStyle = 'rgba(7,13,32,0.78)';
      c.fillRect(ix - 1, iy - 1, ms + 2, ms + 2);
      if (sp) c.drawImage(sp, ix, iy, ms, ms);
      const lw = textWidth(label);
      const lx = Math.round(dx - lw / 2);
      const ly = iy + ms + 2;
      c.fillStyle = 'rgba(7,13,32,0.78)';
      c.fillRect(lx - 1, ly - 1, lw + 2, 7);
      text(c, label, lx, ly, 1, col);
    }
    c.fillStyle = '#ffffff';
    for (const p of this.peers.values()) {
      const [px, py] = to(p.x, p.y);
      c.fillRect(Math.round(px) - 1, Math.round(py) - 1, 2, 2);
    }
    const [mx, my] = to(this.me.x, this.me.y);
    const blink = Math.floor(now / 350) % 2 === 0;
    c.fillStyle = '#070d20';
    c.fillRect(Math.round(mx) - 3, Math.round(my) - 3, 6, 6);
    c.fillStyle = blink ? '#ffd24a' : '#ffffff';
    c.fillRect(Math.round(mx) - 2, Math.round(my) - 2, 4, 4);
  }
}

/** Break a line of chat into lines of at most `n` characters, on spaces where possible. */
function wrap(s: string, n: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of s.split(' ')) {
    if (word.length > n) {
      if (line) out.push(line);
      for (let i = 0; i < word.length; i += n) out.push(word.slice(i, i + n));
      line = '';
      continue;
    }
    if ((line + ' ' + word).trim().length > n) {
      out.push(line);
      line = word;
    } else line = (line + ' ' + word).trim();
  }
  if (line) out.push(line);
  return out.slice(0, 4);
}

// keep these imported helpers referenced for tree-shaking-safe builds
void GRASS;
void standable;
void tileOf;
