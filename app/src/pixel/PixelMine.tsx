/**
 * The island, as the app sees it: a bridge between the game state and the
 * canvas engine.
 *
 * Ten times a second this reads the store and the live world, packs what the
 * picture needs into a Snapshot and pushes it if anything changed. The engine
 * sends back taps, sounds and where your miner is. Nothing here draws.
 */
import { onRemoteSkill } from '../game/skillFx';
import { WORLD_MOVE } from '../game/skillWorld';
import { isSkill } from '../game/brawl2/sim';
import { SKILL_INFO } from '../game/brawl2/specials';
import { useTutorial } from '../game/tutorial';
import { useName } from '../game/username';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { BLOCKS, CAVE_IN_EVERY, GEAR, LOCK_MS, gearByKey, levelFromXp, type Gear } from '../game/constants';
import { mayWear } from '../game/nftGear';
import { play, playDirt, type Sound } from '../game/sfx';
import { oreLive } from '../chain/light';
import { isLive, isOnChain, levelXpNow, LIVE_LOCK_MS, roundEndsAt, soloOf, useGame } from '../game/store';
import { clearBots, ensureBots, EMOTES, publishMe, startWorld, stopWorld, thinkBots, useWorld, type Avatar } from '../game/world';
import { CLAIMS, openSpot } from '../engine/island';
import { useDomZones, zoneEvent } from '../ui/zones';
import type { EngineEvent, Look, PeerView, Snapshot } from '../engine/types';
import { fx } from './fx';
import { GUTTER, layoutNow, PHONE_APP, TOP_H } from '../ui/layout';
import { atlasSource } from './atlasSource';
import { hasOneOre, meHasOneOre, useOneOre } from '../game/oneOre';
import GameView, { type GameRef } from './GameView';
import { useView } from './view';
import { islandRideMoved, startIslandRides, stopIslandRides, useIslandRides } from '../game/islandRides';
import { chadAt, nearChad, openUni } from '../ui/University';
import { useLobby } from '../game/lobby';
import { brawlSnap, enterScope, heal, initBrawl, jump, npcHit, sendThrow, setMyPos, swing, throwHit } from '../game/brawl';
import { initArena, useArena } from '../game/arena';
import { useMarket } from '../game/market';
import { initFightHooks } from '../game/fightHooks';

const STANDS = CLAIMS.map((c) => c.stand as unknown as [number, number]);
const GLOW: Record<Gear['rarity'], Look['glow']> = { common: 'none', rare: 'rare', epic: 'epic', legendary: 'legendary' };
const byColor = (kind: Gear['kind'], color: string | null | undefined) => (color ? GEAR.find((g) => g.kind === kind && g.color.toLowerCase() === color.toLowerCase()) : undefined);
const pickByAccent = (color: string) => GEAR.find((g) => g.kind === 'pickaxe' && g.accent.toLowerCase() === color.toLowerCase());

/** The panel height when a claim is open; set by ClaimPanel. */
export const closeupView = { top: 160, bottom: 260 };

function lookOfPeer(p: Avatar): Look {
  const pick = pickByAccent(p.pick);
  return {
    hat: p.hk ?? byColor('helmet', p.hat)?.key ?? 'hat-yellow',
    fit: p.fit,
    pick: p.pick,
    handle: pick?.color ?? '#6b4a32',
    pet: p.pk ?? (p.pet ? byColor('pet', p.pet)?.key ?? 'pet-mole' : null),
    glow: pick ? GLOW[pick.rarity] : 'none',
    sex: p.sx === 'f' ? 'f' : 'm',
  };
}

function myGear() {
  const st = useGame.getState();
  const pick = gearByKey(st.save.pickaxe) ?? GEAR[0];
  const hat = (mayWear(st.save.helmet, st.wallet.owner) ? gearByKey(st.save.helmet) : null) ?? GEAR[6];
  const fit = gearByKey(st.save.outfit) ?? GEAR[12];
  const pet = gearByKey(st.save.pet) ?? null;
  return { pick, hat, fit, pet };
}

/** Your miner as the canvas draws it, for anything else that shows the same miner. */
export function myLook(): Look {
  const { pick, hat, fit, pet } = myGear();
  return { hat: hat.key, fit: fit.color, pick: pick.accent, handle: pick.color, pet: pet?.key ?? null, glow: GLOW[pick.rarity], sex: useName.getState().sex };
}

/** The band of screen the map may use. A desktop browser has a rail on the left and the round panel on the right. */
function viewBand(focus: number): Snapshot['view'] {
  const L = layoutNow();
  if (L.desktop) {
    const left = L.rail + GUTTER;
    if (focus >= 0) return { top: closeupView.top, bottom: closeupView.bottom, left, right: L.side + GUTTER * 2 };
    return { top: TOP_H + GUTTER, bottom: GUTTER, left, right: L.side + GUTTER * 2 };
  }
  return focus >= 0 ? { top: closeupView.top, bottom: closeupView.bottom } : { top: fx.viewTop, bottom: fx.viewBottom };
}

/** The island's scooters and carts, for the canvas: where they are, who is on them ('me' for us). */
function islandRideSnap() {
  const R = useIslandRides.getState();
  const myId = useWorld.getState().me;
  return {
    rides: R.rides.map((r) => ({ id: r.id, k: r.kind, x: Math.round(r.x), y: Math.round(r.y), f: r.f, rider: r.rider === myId ? 'me' : r.rider })),
    myRide: R.mine,
    nearRide: R.near,
  };
}

/** The phone app in the lobby: the lobby fills the screen over the island. */
const islandCovered = () =>
  PHONE_APP && (useMarket.getState().open || (useLobby.getState().where === 'lobby' && !(oreLive && !useGame.getState().wallet.owner)));

function snapshot(): Snapshot {
  const st = useGame.getState();
  const world = useWorld.getState();
  const now = Date.now();
  const oneOre = useOneOre.getState();
  const { pick, hat, fit, pet } = myGear();
  const potNow = st.pot.roundId === st.roundId ? st.pot : null;
  const pend = st.pending;
  const mine = Array.from({ length: BLOCKS }, (_, i) => (pend && pend.mask & (1 << i) ? pend.perBlock : 0));
  const emo = (id: string) => {
    const e = world.emotes[id];
    return e && now - e.at < 2500 ? e.emoji : null;
  };
  const focus = useView.getState().focus;
  const peers: PeerView[] = Object.values(world.peers).map((p) => ({
    id: p.id,
    name: p.name,
    x: Math.round(p.x * 10) / 10,
    y: Math.round(p.y * 10) / 10,
    tx: p.tx,
    ty: p.ty,
    facing: p.facing,
    pose: p.pose,
    look: lookOfPeer(p),
    tone: p.bot ? 'bot' : p.wallet ? 'verified' : 'guest',
    emoji: emo(p.id),
    dance: p.dance ?? 0,
    ore1: hasOneOre(oneOre, p.wallet),
  }));
  return {
    view: viewBand(focus),
    stick: focus < 0 ? fx.stick : null,
    phase: st.phase,
    roundId: st.roundId,
    // a live round waiting for its first deploy has no end yet: hold it a full round away
    roundEndsAt: (roundEndsAt(st) || Date.now() + st.offsetMs + 80_000) - st.offsetMs,
    lockMs: isLive(st) ? LIVE_LOCK_MS : LOCK_MS,
    settleStartAt: st.settleStartAt,
    revealStartAt: st.revealStartAt,
    winner: st.phase === 'reveal' ? st.winning : null,
    motherlode: st.phase === 'reveal' && st.revealMotherlode,
    caveIn: st.roundId % CAVE_IN_EVERY === 0,
    selected: st.selected,
    pending: pend?.mask ?? 0,
    solo: soloOf(st, st.roundId),
    perBlock: potNow ? potNow.perBlock.map((v) => Math.round(v * 1e5) / 1e5) : Array(BLOCKS).fill(0),
    mine,
    me: {
      look: { hat: hat.key, fit: fit.color, pick: pick.accent, handle: pick.color, pet: pet?.key ?? null, glow: GLOW[pick.rarity], sex: useName.getState().sex },
      emoji: emo(world.me),
      emoteAt: st.emote,
      name: 'You',
      dance: useLobby.getState().myDance,
      ore1: meHasOneOre(oneOre, st.wallet.owner),
    },
    peers,
    practice: !isOnChain(st),
    quality: 1,
    amounts: st.dockTab === 'pro',
    claimedAt: st.claimedAt,
    covered: islandCovered(),
    onIsland: useLobby.getState().where === 'island',
    mapView: useView.getState().mapView,
    ...islandRideSnap(),
    brawl: brawlSnap(now),
    guide: useTutorial.getState().step === 1 && !useTutorial.getState().desk,
  };
}

/** Other miners walk toward where they said they were going; bots decide where next. */
function stepPeers(dt: number) {
  const st = useGame.getState();
  const world = useWorld.getState();
  if (oreLive && !st.wallet.owner) {
    clearBots();
    return;
  }
  const practice = !isOnChain(st);
  if (practice && world.status !== 'online') {
    ensureBots(STANDS);
    thinkBots(STANDS, () => openSpot());
  } else clearBots();
  for (const p of Object.values(useWorld.getState().peers)) {
    const dx = p.tx - p.x;
    const dy = p.ty - p.y;
    const d = Math.hypot(dx, dy);
    if (d < 0.3) {
      if (p.bot && p.pose === 'walk') p.pose = 'idle';
      continue;
    }
    if (Math.abs(dx) > 0.5) p.facing = dx > 0 ? 1 : -1;
    const k = Math.min(1, ((p.bot ? 34 : 52) * dt) / d);
    p.x += dx * k;
    p.y += dy * k;
  }
}

const SFX: Record<string, Sound> = { hit: 'hit', pop: 'pop', crack: 'crack', select: 'select', deselect: 'deselect', whoosh: 'dig', bonk: 'bonk' };

let fightFn: (() => void) | null = null;
let jumpFn: (() => void) | null = null;
let grabFn: (() => void) | null = null;
let rideFn: (() => void) | null = null;
let skillFn: ((move: 'jump' | 'dash' | 'burst' | 'guard', color: string) => void) | null = null;
/** One of your skills out on the island (the SKILLS keys). */
export const islandSkill = (move: 'jump' | 'dash' | 'burst' | 'guard', color: string) => skillFn?.(move, color);
/** The island's RIDE / GET OFF button. */
export const islandRide = () => rideFn?.();
/** The island's GRAB / THROW button. */
export const islandGrab = () => grabFn?.();
/** The island's FIGHT button: swing at whoever is in reach. */
export const islandFight = () => fightFn?.();
/** The island's JUMP button. */
export const islandJump = () => jumpFn?.();

export default function PixelMine() {
  const ref = useRef<GameRef>(null);
  // Android: the island hears fingers on HIT and JUMP itself, so they work while a thumb holds the stick
  const zw = useDomZones('island', (z) => ref.current?.zones?.(z));
  const request = useView((s) => s.request);
  const [atlas, setAtlas] = useState<string | null>(null);
  useEffect(() => {
    atlasSource().then(setAtlas, () => setAtlas('/pixel/atlas.png'));
  }, []);

  // Brawl: wire it once, and start fresh (with a shield) every time you change rooms
  useEffect(() => {
    initBrawl({
      busy: () => Boolean(useGame.getState().wallet.busy),
      level: () => {
        const g = useGame.getState();
        return levelFromXp(levelXpNow());
      },
      canFight: (scope) => {
        if (scope === 'lobby') return useLobby.getState().status === 'online' && Boolean(useName.getState().name);
        if (scope === 'arena') {
          const a = useArena.getState();
          return a.open && a.match.phase === 'fight' && a.match.fighters.includes(a.me) && !a.spectator;
        }
        return useWorld.getState().status === 'online' && (!oreLive || Boolean(useGame.getState().wallet.owner));
      },
      gainXp: (n) => useGame.getState().gainXp(n),
    });
    initArena({
      level: () => {
        const g = useGame.getState();
        return levelFromXp(levelXpNow());
      },
      look: myLook,
      wallet: () => useGame.getState().wallet.owner,
      gainXp: (n) => useGame.getState().gainXp(n),
    });
    initFightHooks(() => useName.getState().name);
    enterScope(useLobby.getState().where);
    let where = useLobby.getState().where;
    const unA = useArena.subscribe((a, prev) => {
      // leaving the arena puts Brawl back in the room you came from
      if (prev.open && !a.open) enterScope(useLobby.getState().where);
    });
    const unL = useLobby.subscribe((l) => {
      if (l.where !== where) {
        where = l.where;
        if (!useArena.getState().open) enterScope(where);
      }
    });
    return () => {
      unA();
      unL();
    };
  }, []);
  // F on the keyboard is handled inside the canvas; the FIGHT button calls islandFight
  useEffect(() => {
    fightFn = () => ref.current?.attack?.();
    skillFn = (m, c) => ref.current?.skill?.(m, c);
    const offSkills = onRemoteSkill('island', (id, k) => { if (isSkill(k)) ref.current?.peerSkill?.(id, WORLD_MOVE[k], SKILL_INFO[k].color); });
    jumpFn = () => ref.current?.jump?.();
    grabFn = () => ref.current?.grab?.();
    rideFn = () => ref.current?.ride?.();
    return () => {
      fightFn = null;
      skillFn = null;
      offSkills();
      jumpFn = null;
      grabFn = null;
      rideFn = null;
    };
  }, []);

  useEffect(() => {
    startWorld();
    startIslandRides();
    let last = Date.now();
    let sent = '';
    let wasCovered = false;
    let n = 0;
    const id = setInterval(() => {
      const now = Date.now();
      stepPeers(Math.min(0.3, (now - last) / 1000));
      last = now;
      // everyone keeps walking; only the drawing rests
      const covered = islandCovered();
      if (covered && wasCovered && ++n % 5) return;
      wasCovered = covered;
      const snap = snapshot();
      const json = JSON.stringify(snap);
      // On Android the ref is a proxy whose methods only exist once the WebView has
      // loaded and registered them. Calling push before that crashed the app on start.
      const push = ref.current?.push;
      if (json !== sent && typeof push === 'function') {
        sent = json;
        push(snap);
      }
    }, 100);
    return () => {
      clearInterval(id);
      stopIslandRides();
      stopWorld();
    };
  }, []);

  useEffect(() => {
    if (request === null) return;
    const focus = ref.current?.focus;
    if (typeof focus === 'function') focus(request);
    useView.setState({ request: null });
  }, [request]);

  const onEvent = useCallback((e: EngineEvent) => {
    if (zoneEvent(e)) return;
    const st = useGame.getState();
    switch (e.t) {
      case 'ready':
        useView.setState({ ready: true });
        break;
      case 'focus':
        useView.setState({ focus: e.claim });
        break;
      case 'toggle':
        st.toggleBlock(e.claim); // plays its own select / deselect sound; in LITE it switches to Pick
        break;
      case 'bonk':
        st.bonkMole();
        break;
      case 'sfx':
        if (e.name === 'soil') playDirt();
        else if (SFX[e.name]) play(SFX[e.name]);
        break;
      case 'peer':
        useWorld.getState().setFocus(e.id);
        break;
      case 'emote':
        st.doEmote();
        useWorld.getState().emote(EMOTES[Math.floor(Math.random() * EMOTES.length)]);
        break;
      case 'swing':
        swing('island', e.target, e.x, e.y);
        break;
      case 'jump':
        jump('island');
        break;
      case 'arrived':
        useTutorial.getState().arrived();
        break;
      case 'uni':
        openUni(0, e.tab ?? 'lessons');
        break;
      case 'chad':
        nearChad(e.near);
        break;
      case 'chadAt':
        chadAt(e.x, e.y);
        break;
      case 'heal':
        heal(e.hp);
        break;
      case 'smash':
        st.track('smash');
        break;
      case 'throw':
        sendThrow('island', e.kind, e.x0, e.y0, e.x1, e.y1);
        break;
      case 'throwHit':
        throwHit('island', e.target, e.x, e.y);
        break;
      case 'ride': {
        const was = useIslandRides.getState().mine;
        useIslandRides.getState().toggle();
        const now = useIslandRides.getState().mine;
        if (now !== was) play(now !== null ? 'jump' : 'step');
        else if (was === null) st.toast('Walk up to a scooter or cart by the helipad to ride it', 'info');
        break;
      }
      case 'npcHit':
        npcHit('island', e.dmg, e.x, e.y, 'Hardhat Chad');
        break;
      case 'carry':
        useView.setState({ carry: e.held ? 'held' : e.near ? 'near' : null });
        break;
      case 'me': {
        setMyPos('island', e.x, e.y);
        islandRideMoved(e.x, e.y, e.facing);
        if (oreLive && !st.wallet.owner) break;
        const { pick, hat, fit, pet } = myGear();
        const session = st.session();
        const player = st.wallet.player;
        const lvl = levelFromXp(levelXpNow());
        const pose = e.pose === 'walk' || e.pose === 'swing' ? e.pose : 'idle';
        // walking or swinging stops a dance, as in the lobby
        if (pose !== 'idle' && useLobby.getState().myDance) useLobby.getState().setDance(0);
        const dance = useLobby.getState().myDance;
        publishMe(
          { x: e.x, y: e.y, tx: e.tx, ty: e.ty, facing: e.facing, pose, hat: hat.color, fit: fit.color, pick: pick.accent, pet: pet?.color ?? null, lvl, hk: hat.key, pk: pet?.key ?? null, sx: useName.getState().sex, dance },
          { wallet: st.wallet.owner, session, sessionValid: Boolean(player && session && player.session === session.publicKey.toBase58() && player.sessionExpires * 1000 > Date.now()) },
        );
        break;
      }
      default:
        break;
    }
  }, []);

  return (
    <View ref={zw.wrap} collapsable={false} onLayout={zw.onLayout} style={[StyleSheet.absoluteFill, { backgroundColor: '#123a6b' }]}>
      {/* nestedScrollEnabled off: with it on, Android's WebView tells the app to stop watching a finger that
          lands on the map, so the HIT and JUMP buttons went dead while the other thumb held the stick */}
      {atlas ? <GameView ref={ref} onEvent={onEvent} atlas={atlas} dom={{ style: { flex: 1, backgroundColor: '#123a6b' }, scrollEnabled: false, nestedScrollEnabled: false, bounces: false, overScrollMode: 'never' } as never} /> : null}
      <RevealSounds />
    </View>
  );
}

function RevealSounds() {
  const phase = useGame((s) => s.phase);
  useEffect(() => {
    if (phase !== 'reveal') return;
    const ids = [0, 200, 400, 600, 800].map((d) => setTimeout(() => play('crack'), d));
    return () => ids.forEach(clearTimeout);
  }, [phase]);
  return null;
}
