/**
 * The lobby on screen: the header, the name prompt, the chat and the buttons.
 *
 * The town itself is a canvas (pixel/LobbyView). This file opens it, hands it your miner and
 * the other players, and turns what it reports into app actions: walking through the island
 * door switches to the island, the cave door opens Cave Run.
 * It also holds the "back to lobby" pills the other screens use.
 */
import { txCard } from '../game/txNotice';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useMarket } from '../game/market';
import { type ComponentProps, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FlatList, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS, levelFromXp, xpForLevel } from '../game/constants';
import { useCave } from '../game/caveStore';
import { loadChain } from '../chain/lazy';
import { needPass, onPlayPass, playRename, playWallet } from '../game/play';
import { TIP_LIMITS, TIP_SKR_MINT, short } from '../chain/light';
import { announce, joinChat, joinLobby, leaveLobby, LOBBY_EMOTES, publishLobbyMe, sendSnowball, useLobby, type LobbyMsg } from '../game/lobby';
import { onSnowball } from '../game/snowball';
import { saveLobbySpot, takeBootSpot } from '../game/lastSpot';
import { onRideBumped, parkAtDoor, rideMoved, startRides, stopRides, useRides } from '../game/rides';
import { visible as visibleRides } from '../game/rideRules';
import type { RideView } from '../engine/types';
import { chatWords, cleanName, LOBBY_CAP, LROWS, STICKERS, stickerOf, type DoorId } from '../game/lobbyMap';
import { isOnChain, useGame, useLevelXp } from '../game/store';
import { play } from '../game/sfx';
import { EMOTES, useWorld } from '../game/world';
import { brawlSnap, heal, jump, sendThrow, setMyPos, swing, throwHit, useBrawl } from '../game/brawl';
import { useName, useRename } from '../game/username';
import type { LobbyEvent, LobbyPeerView, LobbySnap } from '../engine/lobby';
import { atlasSource } from '../pixel/atlasSource';
import LobbyView, { type LobbyRef } from '../pixel/LobbyView';
import { islandFight, islandGrab, islandJump, islandRide, islandSkill, myLook } from '../pixel/PixelMine';
import { useIslandRides } from '../game/islandRides';
import { useArena } from '../game/arena';
import { BRAWLORE } from './BrawlOre';
import { useView } from '../pixel/view';
import { Bar, Btn, Choice, F, FocusRing, Frame, IconBtn, INPUT, Kbd, MapButton, PixelBox, Scrim, ScrimMark, T, Tip, U, Window } from './kit';
import { GUTTER, LANDSCAPE_APP, PHONE_APP, RAIL_W, TOP_H, layoutNow, sideWidth, useChrome, useLayout } from './layout';
import { BAR_H, TabBar, type SheetTab } from './TabBar';
import { useNftGear } from '../game/nftGear';
import { loadCandies, smashGift, useCandies } from '../game/candies';
import { isXmas, useXmasSwitch } from '../game/xmas';
import { CandyBadge } from './XmasClaim';
import { CANDY_NEED, CANDY_PER_DAY } from '../game/xmasGifts';
import { Arcade } from './Arcade';
import { AnnounceBanner } from './Announce';
import { PixIcon } from './PixIcon';
import { PhoneTop, DisconnectBtn, TopBar } from './Hud';
import { DeskHowTo } from './HowTo';
import { fx } from '../pixel/fx';
import { DANCES } from '../game/dances';
import { loadPotw, usePotw } from '../game/ranks';
import { InboxBtn } from './Dm';
import { dmReady, openDm } from '../game/dm';
import { useHelp } from '../game/help';
import { isHidden, openReport, useReport } from '../game/reports';
import { ReportHost } from './ReportPlayer';
import { Sticker } from './Sticker';
import { useTutorial } from '../game/tutorial';
import { useCoach } from '../game/coach';
import { FightPad, type PadSkill } from './ActionPad';
import { LobbyMinePanel, MAIN_KEY_W, MainKey, useMinePanel } from './MineAnywhere';
import { TouchZone, useDomZones, zoneEvent } from './zones';
import type { PixName } from './pixIcons';
import { GAME_IDS, GAME_META, useArcade, type GameId } from '../game/arcade';
import { HollowBadge } from './Season';
import { fireSkill, SKILL_KEYS, useSkillCd, WORLD_CD_MS, WORLD_MOVE, type WorldMove } from '../game/skillWorld';
import { onRemoteSkill } from '../game/skillFx';
import { isSkill } from '../game/brawl2/sim';
import { fightLoadout, useSkills } from '../game/skills';
import { SKILL_INFO } from '../game/brawl2/specials';
import { SKILL_ICON } from './SkillShop';
import { OneOreBadge } from './OneOreBadge';
import { hasOneOre, meHasOneOre, useOneOre } from '../game/oneOre';

const GAME_SHORT: Record<GameId, string> = { tunnel: 'TUNNEL', pot: 'GOLD RUSH', crash: 'CRASH CART' };

const DOOR_UI: { id: DoorId; label: string; sub: string; color: string }[] = [
  { id: 'island', label: 'ISLAND', sub: 'Mine ORE', color: '#3de0c8' },
  { id: 'cave', label: 'CAVE', sub: 'Dig for XP', color: '#ff9a3d' },
  { id: 'market', label: 'MARKET', sub: 'Gear 555', color: '#b86bff' },
  { id: 'arena', label: 'FIGHTCLUB', sub: 'Fight', color: '#ff4f5e' },
];
const EMOTE_NAME: Record<string, string> = { wave: 'Wave', laugh: 'Laugh', heart: 'Love', fire: 'Fire', pick: 'Pickaxe', gem: 'Gem' };

/** The spot a Cave Run from the lobby opens under: the one you are mining, else one you picked. */
function homeSpot(): number {
  const g = useGame.getState();
  if (g.pending) for (let i = 0; i < 25; i++) if (g.pending.mask & (1 << i)) return i;
  return g.selected[0] ?? useCave.getState().spot;
}

/** An upright phone: the stick, the wheel and the small buttons all stand this far above the bottom bar, where thumbs rest. */
const UP_BASE = 48;

export function LobbyScreen({ sheet, onTab }: { sheet: SheetTab | null; onTab: (t: SheetTab | null) => void }) {
  const insets = useSafeAreaInsets();
  const where = useLobby((s) => s.where);
  if (where !== 'lobby') return null;
  return <LobbyInner top={insets.top} bottomInset={insets.bottom} sheet={sheet} onTab={onTab} />;
}

function LobbyInner({ top, bottomInset, sheet, onTab }: { top: number; bottomInset: number; sheet: SheetTab | null; onTab: (t: SheetTab | null) => void }) {
  const ref = useRef<LobbyRef>(null);
  const restRef = useRef(false);
  const mineOpen = useMinePanel((s) => s.open && !s.hidden);
  // Android: the lobby hears fingers on HIT and JUMP itself, so they work while a thumb holds the stick
  const zw = useDomZones('lobby', (z) => ref.current?.zones?.(z));
  const [atlas, setAtlas] = useState<string | null>(null);
  const spawn = useRef(useLobby.getState().spawn).current;
  // web: back on the spot you were on before a refresh
  const bootAt = useRef(spawn === 'start' ? takeBootSpot() : null).current;
  const name = useName((s) => s.name);
  const nameReady = useName((s) => s.ready);
  const status = useLobby((s) => s.status);
  const count = useLobby((s) => Object.keys(s.peers).length + 1);
  const lvl = levelFromXp(useLevelXp());
  const sol = useGame((s) => (isOnChain(s) ? s.wallet.sol + s.wallet.sessionSol : s.save.practiceSol));
  const [navOpen, setNavOpen] = useState(false);
  const [danceOpen, setDanceOpen] = useState(false);
  const brawlOn = useBrawl((b) => !b.off);
  const riding = useRides((r) => r.mine !== null);
  /** a pot, crate or barrel in reach (GRAB), or in our hands (THROW) */
  const [carry, setCarry] = useState<'near' | 'held' | null>(null);
  const nearRide = useRides((r) => r.near !== null);
  const myDance = useLobby((s) => s.myDance);
  const [howTo, setHowTo] = useState(false);
  const [tipTo, setTipTo] = useState<{ id: string; name: string; wallet: string } | null>(null);
  const sex = useName((s) => s.sex);
  // gear changes show at once (a new hat from the BAG, or the Santa Hat NFT read landing)
  const gearKey = useGame((s) => `${s.save.helmet}|${s.save.outfit}|${s.save.pickaxe}|${s.save.pet}`);
  const heldGear = useNftGear((s) => `${s.wallet}|${s.checked}|${s.held.join(',')}`);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const look = useMemo(() => ({ ...myLook(), sex }), [sex, gearKey, heldGear]);
  const lvlRef = useRef(lvl);
  lvlRef.current = lvl;

  useEffect(() => {
    atlasSource().then(setAtlas, () => setAtlas('/pixel/atlas.png'));
  }, []);

  // first visit: show how to play once, after the player has picked a name
  useEffect(() => {
    if (!name) return;
    AsyncStorage.getItem(HOWTO_KEY).then(
      (v) => {
        // a computer gets the step-by-step coach instead (ui/Coach.tsx)
        if (!v && !(layoutNow().desktop && !LANDSCAPE_APP)) setHowTo(true);
      },
      () => undefined,
    );
  }, [name]);
  const closeHowTo = () => {
    setHowTo(false);
    AsyncStorage.setItem(HOWTO_KEY, '1').catch(() => undefined);
  };

  // join the room while the lobby is on screen; leave it when you go to the island
  useEffect(() => {
    joinLobby();
    startRides();
    onRideBumped(() => useGame.getState().toast('Someone hopped on that ride first', 'info'));
    return () => {
      onRideBumped(null);
      stopRides();
      leaveLobby();
    };
  }, []);

  // push the crowd to the canvas ten times a second, only when something changed
  useEffect(() => {
    let sent = '';
    let n = 0;
    const id = setInterval(() => {
      // resting behind a full screen: once a second keeps it current
      if (restRef.current && ++n % 10) return;
      const s = useLobby.getState();
      const now = Date.now();
      const oneOre = useOneOre.getState();
      const peers: LobbyPeerView[] = Object.values(s.peers).map((p) => ({
        id: p.id,
        name: p.name,
        x: Math.round(p.x),
        y: Math.round(p.y),
        tx: Math.round(p.tx),
        ty: Math.round(p.ty),
        f: p.facing,
        p: p.pose,
        look: p.look,
        say: p.say && now - p.say.at < 6000 ? chatWords(p.say.t) : null,
        emoji: p.emoji && now - p.emojiAt < 3000 ? p.emoji : null,
        rd: p.rd,
        o1: hasOneOre(oneOre, p.wallet),
      }));
      const R = useRides.getState();
      const rides: RideView[] = visibleRides(R.rides, peers.length + 1).map((r) => ({ id: r.id, k: r.kind, x: Math.round(r.x), y: Math.round(r.y), f: r.f, rider: r.rider === s.me ? 'me' : r.rider }));
      const snap: LobbySnap = {
        peers,
        meO1: meHasOneOre(oneOre, useGame.getState().wallet.owner),
        say: s.mySay && now - s.mySay.at < 6000 ? chatWords(s.mySay.t) : null,
        emoji: s.myEmoji && now - s.myEmoji.at < 3000 ? s.myEmoji.e : null,
        dance: s.myDance,
        brawl: brawlSnap(now),
        potw: usePotw.getState().potw,
        rides,
        myRide: R.mine,
        nearRide: R.near,
      };
      void loadPotw();
      const json = JSON.stringify(snap);
      // On Android the ref's methods only exist once the WebView has loaded.
      const push = ref.current?.push;
      if (json !== sent && typeof push === 'function') {
        sent = json;
        push(snap);
      }
    }, 100);
    return () => clearInterval(id);
  }, []);

  const L = useLayout();
  // the landscape app opens chat on demand: the map gets the whole width
  const chatHidden = useLobby((s) => s.chatHidden);
  const chatW = L.desktop && !LANDSCAPE_APP && !chatHidden ? sideWidth(L.w) : 0;
  const bottom = L.desktop ? 96 : bottomInset + BAR_H + (PHONE_APP ? UP_BASE : 150);
  const topH = L.desktop ? TOP_H + GUTTER : top + 104;
  const left = L.desktop ? RAIL_W : 0;
  const right = L.desktop ? chatW + GUTTER * 2 : 0;
  const touch = !L.mouse;
  // another screen over the lobby: the lobby stops hearing keys, so they cannot walk the miner into a door
  const arenaOpen = useArena((s) => s.open);
  const caveOpen = useCave((s) => s.open);
  const arcadeOpen = useArcade((s) => !!s.game);
  const marketOpen = useMarket((s) => s.open);
  const away = arenaOpen || caveOpen || arcadeOpen || marketOpen;
  // the Fight Club, Cave Run and Market fill the screen: on a phone the lobby behind them rests
  const rest = PHONE_APP && (arenaOpen || caveOpen || marketOpen);
  restRef.current = rest;
  const awayRef = useRef(away);
  awayRef.current = away;
  const lobbySkill = useCallback((i: number) => skillAt(i, (m, c) => ref.current?.skill?.(m, c)), []);
  // other miners' skills: the flourish on them, in our canvas
  useEffect(() => onRemoteSkill('lobby', (id, k) => { if (isSkill(k)) ref.current?.peerSkill?.(id, WORLD_MOVE[k], SKILL_INFO[k].color); }), []);
  useEffect(() => {
    const f = ref.current?.opts;
    if (typeof f === 'function') f({ top: topH, bottom, left, right, touch, away, rest });
  }, [topH, bottom, left, right, touch, away, rest]);

  // Christmas gifts: read the candy count once per signed-in wallet (never polled), and tell the canvas which
  // gifts are still away for this player
  const xmasOn = useXmasSwitch((s) => s.on);
  // Christmas snowball fights (town only): other miners' throws, in our canvas; the button shows while the switch is on
  const snowOn = isXmas();
  useEffect(
    () =>
      onSnowball((s) => {
        const me = useLobby.getState().me;
        ref.current?.peerSnowball?.(s.from, s.x0, s.y0, s.x1, s.y1, s.target === me ? 'me' : s.target);
      }),
    [],
  );
  useEffect(() => {
    if (!isXmas()) return;
    void loadCandies();
    return onPlayPass(() => {
      if (isXmas()) void loadCandies();
    });
  }, [xmasOn]);
  const giftBack = useCandies((s) => s.back);
  useEffect(() => {
    const f = ref.current?.opts;
    if (typeof f === 'function') f({ gifts: giftBack });
  }, [giftBack]);

  // desktop keys: G travel, ? help, 1-6 emotes, 7 dance, Esc closes the top menu
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const travel = () => setNavOpen((v) => !v);
    const help = () => setHowTo(true);
    const esc = () => {
      setNavOpen(false);
      setDanceOpen(false);
      setHowTo(false);
    };
    const key = (e: KeyboardEvent) => {
      if (awayRef.current || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      const n = Number(e.key);
      const sk = skillSlotOf(e.key);
      if (sk >= 0) lobbySkill(sk);
      else if (n >= 1 && n <= LOBBY_EMOTES.length) useLobby.getState().emote(LOBBY_EMOTES[n - 1]);
      else if (n === LOBBY_EMOTES.length + 1 || e.key.toLowerCase() === 'v') setDanceOpen((o) => !o);
    };
    window.addEventListener('gali:travel', travel);
    window.addEventListener('gali:help', help);
    window.addEventListener('gali:escape', esc);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('gali:travel', travel);
      window.removeEventListener('gali:help', help);
      window.removeEventListener('gali:escape', esc);
      window.removeEventListener('keydown', key);
    };
  }, []);

  /** Go through a door: by walking in, or instantly from the travel menu. */
  const enter = useCallback(
    (id: DoorId) => {
      setNavOpen(false);
      if (id === 'island') useLobby.getState().go('island', 'island');
      else if (id === 'tunnel' || id === 'pot' || id === 'crash') {
        // walking into a pavilion: the miner steps back out to its front and the game opens over the lobby
        useLobby.setState({ spawn: id });
        if (!useGame.getState().wallet.owner) useGame.getState().toast('Connect a wallet to play', 'info');
        useArcade.getState().open(id);
      } else if (id === 'cave') {
        useLobby.setState({ spawn: 'cave' });
        useCave.getState().show(homeSpot());
      } else if (id === 'market') {
        // the vending machine: the miner steps back to the square and the Market opens over the lobby
        useLobby.setState({ spawn: 'market' });
        play('door');
        useMarket.getState().show();
      } else if (id === 'arena') {
        useLobby.setState({ spawn: 'arena' });
        if (!useName.getState().name) useGame.getState().toast('Pick a name to fight in the arena', 'info');
        else useArena.getState().show(BRAWLORE);
      }
    },
    [],
  );

  /** The travel buttons: your miner walks to the door, and goes through it on arrival. */
  const walkTo = useCallback((id: DoorId) => {
    setNavOpen(false);
    const go = ref.current?.goTo;
    if (typeof go === 'function') go(id);
    else enter(id);
  }, [enter]);

  /** The game buttons in the travel menu open a game screen over the lobby. */
  const openGame = useCallback((g: GameId) => {
    setNavOpen(false);
    if (!useGame.getState().wallet.owner) useGame.getState().toast('Connect a wallet to play', 'info');
    useArcade.getState().open(g);
  }, []);
  // stakes saved by an earlier visit are settled and paid when the lobby opens again
  useEffect(() => {
    useArcade.getState().resume();
  }, []);

  const onEvent = useCallback((e: LobbyEvent) => {
    if (zoneEvent(e)) return;
    switch (e.t) {
      case 'swing':
        swing('lobby', e.target, e.x, e.y);
        useCoach.getState().did('swing');
        break;
      case 'jump':
        jump('lobby');
        useCoach.getState().did('jump');
        break;
      case 'heal':
        heal(e.hp);
        break;
      case 'throw':
        sendThrow('lobby', e.kind, e.x0, e.y0, e.x1, e.y1);
        break;
      case 'throwHit':
        throwHit('lobby', e.target, e.x, e.y);
        break;
      case 'snowball':
        sendSnowball([e.x0, e.y0, e.x1, e.y1], e.target);
        break;
      case 'carry':
        setCarry(e.held ? 'held' : e.near ? 'near' : null);
        break;
      case 'smash':
        useGame.getState().track('smash');
        break;
      case 'gift':
        void smashGift(e.id).then((n) => {
          if (!n) return;
          if (n.good) {
            play('claim');
            const c = useCandies.getState().candies ?? 0;
            ref.current?.note?.(c >= CANDY_NEED ? 'SANTA HAT UNLOCKED!' : `+1 CANDY CANE ${c}/${CANDY_NEED}`, '#ff6a8a');
            if (c >= CANDY_NEED) useGame.getState().toast(n.text, 'gold');
          } else useGame.getState().toast(n.text, 'info');
        });
        break;
      case 'xp':
        useGame.getState().gainXp(e.n);
        break;
      case 'ride': {
        const was = useRides.getState().mine;
        useRides.getState().toggle();
        const now = useRides.getState().mine;
        if (now !== was) play(now !== null ? 'jump' : 'step');
        if (now !== null) useCoach.getState().did('ride');
        else if (was === null) useGame.getState().toast('Walk up to a cart or scooter to ride it', 'info');
        break;
      }
      case 'me':
        useCoach.getState().moved(e.x, e.y);
        rideMoved(e.x, e.y, e.facing);
        setMyPos('lobby', e.x, e.y);
        saveLobbySpot(e.x, e.y);
        publishLobbyMe({ x: e.x, y: e.y, tx: e.tx, ty: e.ty, facing: e.facing, pose: e.pose, look, lvl: lvlRef.current, wallet: useGame.getState().wallet.owner });
        break;
      case 'peer': {
        const peer = useLobby.getState().peers[e.id];
        const g = useGame.getState();
        if (!peer) break;
        if (!g.wallet.owner) g.toast('Connect a wallet to message or tip players', 'info');
        else if (!peer.wallet) g.toast(`${peer.name}'s profile is hidden`, 'info');
        else if (peer.wallet === g.wallet.owner) g.toast("That's your own wallet", 'info');
        else if (dmReady()) openDm(peer.wallet, peer.name);
        else setTipTo({ id: peer.id, name: peer.name, wallet: peer.wallet });
        break;
      }
      case 'sfx':
        if (e.name === 'door') play('select');
        else if (e.name === 'swing') play('dig');
        else if (e.name === 'pop') play('bonk');
        else if (e.name === 'poof') play('snow_poof');
        else if (e.name === 'toss') play('snow_toss');
        break;
      case 'door':
        parkAtDoor(e.id);
        enter(e.id);
        break;
      case 'dance-off':
        useLobby.getState().setDance(0);
        break;
      default:
        break;
    }
  }, [look, enter]);

  return (
    <View ref={zw.wrap} collapsable={false} onLayout={zw.onLayout} style={styles.root} pointerEvents="box-none">
      {atlas ? (
        <LobbyView
          ref={ref}
          onEvent={onEvent}
          atlas={atlas}
          look={look}
          opts={{ spawn, at: bootAt, top: topH, bottom, left, right, touch, away, rest }}
          dom={{ style: { flex: 1, backgroundColor: '#2f7fc4' }, scrollEnabled: false, nestedScrollEnabled: false, bounces: false, overScrollMode: 'never' } as never}
        />
      ) : null}

      {L.desktop && !LANDSCAPE_APP ? <SharedChat inLobby /> : null}

      {/* header: on a computer the same top bar as ORE Island, titled THE LOBBY */}
      {L.desktop ? (
        <TopBar
          onMenu={() => onTab(sheet === 'me' ? null : 'me')}
          right={right}
          place={{
            title: 'THE LOBBY',
            icon: 'users',
            dot: status === 'online' ? COLORS.green : status === 'full' ? COLORS.red : '#ffb347',
            sub: status === 'full' ? 'Lobby full' : status === 'online' ? `${count} miner${count === 1 ? '' : 's'} online` : status === 'joining' ? 'Joining' : 'Offline',
          }}
        />
      ) : PHONE_APP ? (
        <PhoneTop
          place={status === 'online' ? `LOBBY · ${count}` : status === 'full' ? 'LOBBY FULL' : 'LOBBY'}
          dot={status === 'online' ? COLORS.green : status === 'full' ? COLORS.red : '#ffb347'}
          onMenu={() => onTab(sheet === 'me' ? null : 'me')}
          onHelp={() => setHowTo(true)}
        />
      ) : (
        <View style={[styles.head, { paddingTop: top + 6 }]} pointerEvents="box-none">
          <View style={styles.headRow} pointerEvents="box-none">
            <View style={styles.titleBox}>
              <Image source={require('../../assets/brand/wordmark.png')} style={styles.logo} resizeMode="contain" />
              <T v="display" style={{ fontSize: 15, color: COLORS.gold, letterSpacing: 1, marginTop: -4 }}>
                LOBBY
              </T>
            </View>
            <HollowBadge compact />
            <NameChip name={name} lvl={lvl} status={status} onPress={() => useRename.getState().setOpen(true)} />
          </View>
          <View style={styles.headRow} pointerEvents="box-none">
            <SolChip sol={sol} />
            <View style={{ flexDirection: 'row', gap: 6, flexShrink: 1, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <IconBtn onPress={() => setHowTo(true)} label="How to play">
                <T v="display" style={{ fontSize: 22, color: COLORS.gold }}>
                  ?
                </T>
              </IconBtn>
              <PixelBox fill="rgba(8,13,32,0.86)" hi="rgba(60,86,160,0.5)" lo="#04060f" style={styles.statusChip}>
                <PixIcon name="users" size={16} />
                <T v="display" style={{ fontSize: 16 }}>
                  {status === 'full' ? 'FULL' : status === 'online' ? `${count}` : status === 'joining' ? '...' : 'OFF'}
                </T>
              </PixelBox>
              <InboxBtn />
              <IconBtn onPress={() => onTab(sheet === 'me' ? null : 'me')} label="Profile">
                <PixIcon name="user" size={20} />
              </IconBtn>
              <DisconnectBtn />
            </View>
          </View>
        </View>
      )}

      {/* team announcements from the admin page */}
      <AnnounceBanner top={topH + (PHONE_APP && !L.desktop ? 118 : 4)} left={left ? left + GUTTER : 0} right={right} />
      {/* under the canvas's minimap (engine/lobby.ts minimap: LROWS * 2 tall, 10 px from the right) */}
      <View style={{ position: 'absolute', top: topH + LROWS * 2 + 16, right: (right ?? 0) + 8 }} pointerEvents="box-none">
        <CandyBadge onPress={() => useGame.getState().toast(`Smash the gift boxes around town for candy canes: 1 each, up to ${CANDY_PER_DAY} a day (UTC). ${CANDY_NEED} unlock the Santa Hat in the BAG.`, 'info')} />
      </View>

      {/* bottom: emotes and dances, then the same bar as the island (chat lives in CHAT, not over the stick) */}
      <View style={[styles.bottom, L.desktop ? { bottom: GUTTER, left: RAIL_W + GUTTER, right, alignItems: 'center' } : { bottom: bottomInset + BAR_H + (PHONE_APP ? UP_BASE + 62 : 40) }]} pointerEvents="box-none">
        {status === 'full' ? (
          <PixelBox fill="rgba(60,10,16,0.9)" hi={COLORS.red} lo="#04060f" style={styles.full}>
            <T v="bold" style={{ fontSize: 13, textAlign: 'center' }}>
              The lobby holds {LOBBY_CAP} players and is full. You can still walk in, but nobody will see you until someone leaves. The island is open.
            </T>
          </PixelBox>
        ) : null}
        {danceOpen ? <AuraCard maxWidth={Math.min(620, L.w - 24)} onClose={() => setDanceOpen(false)} onEmote={(e) => useLobby.getState().emote(e)} /> : null}
        {!L.desktop && !PHONE_APP && !riding ? (
          <View style={styles.fightRow} pointerEvents="box-none">
            <TouchSkills group="lobby" onUse={lobbySkill} />
          </View>
        ) : null}
        {!L.desktop && !PHONE_APP ? (
          <View style={styles.fightRow} pointerEvents="box-none">
            <TouchZone group="lobby" onPress={() => ref.current?.jump?.()}>
              {() => <MapButton bare={PHONE_APP} instant label="JUMP" icon={<PixIcon name="jump" size={PHONE_APP ? 26 : 20} />} accessibilityLabel="Jump" onPress={() => ref.current?.jump?.()} />}
            </TouchZone>
            {snowOn ? (
              <TouchZone group="lobby" onPress={() => ref.current?.snowball?.()}>
                {() => <MapButton bare={PHONE_APP} instant label="SNOW" icon={<PixIcon name="snowball" size={PHONE_APP ? 26 : 20} />} accessibilityLabel="Throw a snowball" onPress={() => ref.current?.snowball?.()} />}
              </TouchZone>
            ) : null}
            {riding || nearRide ? (
              <TouchZone group="lobby" onPress={() => ref.current?.ride?.()}>
                {() => <MapButton bare={PHONE_APP} instant tone={riding ? 'gold' : 'dark'} label={riding ? 'GET OFF' : 'RIDE'} icon={<PixIcon name="cart" size={PHONE_APP ? 26 : 20} />} accessibilityLabel={riding ? 'Get off the ride' : 'Ride the cart or scooter'} onPress={() => ref.current?.ride?.()} />}
              </TouchZone>
            ) : null}
            {carry && !riding ? (
              <TouchZone group="lobby" onPress={() => ref.current?.grab?.()}>
                {() => <MapButton bare={PHONE_APP} instant tone={carry === 'held' ? 'gold' : 'dark'} label={carry === 'held' ? 'THROW' : 'GRAB'} icon={<PixIcon name="pot" size={PHONE_APP ? 26 : 20} />} accessibilityLabel={carry === 'held' ? 'Throw it' : 'Pick it up'} onPress={() => ref.current?.grab?.()} />}
              </TouchZone>
            ) : null}
            {brawlOn && !riding ? (
              <TouchZone group="lobby" onPress={() => ref.current?.attack?.()}>
                {() => <MapButton bare={PHONE_APP} instant label="HIT" icon={<PixIcon name="fist" size={PHONE_APP ? 26 : 20} />} accessibilityLabel="Hit: swing your pickaxe" onPress={() => ref.current?.attack?.()} />}
              </TouchZone>
            ) : null}
          </View>
        ) : null}
        <PixelBox fill="rgba(8,13,32,0.9)" hi="#2d4282" lo="#04060f" shadow={2} style={[styles.emotes, L.w < 390 && { gap: 3, paddingHorizontal: 6 }, PHONE_APP && !L.desktop && { alignSelf: 'flex-start', marginLeft: 126, paddingHorizontal: 4, paddingVertical: 4 }]}>
          <AuraKey on={Boolean(myDance) || danceOpen} dancing={myDance ? DANCES[myDance - 1] : null} onPress={() => setDanceOpen((o) => !o)} />
          {L.desktop && !LANDSCAPE_APP ? (
            <>
              <View style={styles.emoteSep} />
              <EmoteKey icon="jump" label="Jump" kbd="SPC" onPress={() => ref.current?.jump?.()} />
              {snowOn ? <EmoteKey icon="snowball" label="Snowball (Z): throws where the mouse points" kbd="Z" onPress={() => ref.current?.snowball?.()} /> : null}
              {!riding ? <SkillKeys onUse={lobbySkill} /> : null}
              {brawlOn && !riding ? <EmoteKey icon="fist" label="Hit: left click or F" kbd="LMB" onPress={() => ref.current?.attack?.()} /> : null}
              {riding || nearRide ? <EmoteKey icon="cart" label={riding ? 'Get off (E)' : 'Ride (E)'} kbd="E" onPress={() => ref.current?.ride?.()} /> : null}
              {carry && !riding ? <EmoteKey icon="pot" label={carry === 'held' ? 'Throw (T)' : 'Grab (T)'} kbd="T" on={carry === 'held'} onPress={() => ref.current?.grab?.()} /> : null}
            </>
          ) : null}
        </PixelBox>
      </View>

      {LANDSCAPE_APP ? <MainKey icon="map" title="GO" expanded={navOpen} label="Quick travel: island, cave, market, fight club or games" onPress={() => { onTab(null); setNavOpen((o) => !o); }} /> : null}
      {PHONE_APP && (LANDSCAPE_APP || (!danceOpen && !mineOpen)) ? (
        <SkillPad
          zone="lobby"
          small={!LANDSCAPE_APP}
          upright={!LANDSCAPE_APP}
          right={LANDSCAPE_APP ? right + 14 : 14}
          bottom={LANDSCAPE_APP ? GUTTER + 14 : bottomInset + BAR_H + UP_BASE}
          hit={brawlOn && !riding}
          riding={Boolean(riding)}
          onUse={lobbySkill}
          onHit={() => ref.current?.attack?.()}
          onJump={() => ref.current?.jump?.()}
          extras={[
            ...(snowOn ? [{ key: 'snow', icon: 'snowball' as const, label: 'SNOW', on: false, onPress: () => ref.current?.snowball?.() }] : []),
            ...(riding || nearRide ? [{ key: 'ride', icon: 'cart' as const, label: riding ? 'GET OFF' : 'RIDE', on: Boolean(riding), onPress: () => ref.current?.ride?.() }] : []),
            ...(carry && !riding ? [{ key: 'grab', icon: 'pot' as const, label: carry === 'held' ? 'THROW' : 'GRAB', on: carry === 'held', onPress: () => ref.current?.grab?.() }] : []),
          ]}
        />
      ) : null}

      {navOpen ? (
        <>
          <ScrimMark />
          <Pressable style={styles.navScrim} onPress={() => setNavOpen(false)} accessibilityLabel="Close travel menu" />
          <View style={[styles.navCol, { top: topH, bottom: bottomInset + BAR_H }, L.desktop && { left: RAIL_W + GUTTER, right: right }]} pointerEvents="box-none">
            <Window title="TRAVEL" sub="Your miner walks there and goes in" onClose={() => setNavOpen(false)} width={580}>
              <T v="label">Places</T>
              <View style={styles.nav}>
                {DOOR_UI.map((d) => (
                  <NavTile key={d.id} label={d.label} sub={d.sub} color={d.color} icon={DOOR_ICON[d.id] ?? 'map'} onPress={() => walkTo(d.id)} />
                ))}
              </View>
              <T v="label">Mini games</T>
              <View style={styles.nav}>
                {GAME_IDS.map((g) => (
                  <NavTile key={g} label={GAME_SHORT[g]} sub="ORE · SKR" color={GAME_META[g].color} icon={g === 'tunnel' ? 'tunnel' : g === 'pot' ? 'pot' : 'cart'} onPress={() => walkTo(g)} />
                ))}
              </View>
            </Window>
          </View>
        </>
      ) : null}

      <LobbyMinePanel />
      <TabBar
        active={sheet}
        onTab={(t) => {
          setNavOpen(false);
          onTab(t);
        }}
        lobby={{ navOpen, onNav: () => setNavOpen((v) => !v) }}
      />

      {tipTo ? <TipSheet to={tipTo} onClose={() => setTipTo(null)} /> : null}
      {howTo ? <HowToPlay onClose={closeHowTo} /> : null}
      <Arcade />

      {nameReady && !name ? <NamePrompt first onDone={() => undefined} /> : null}
    </View>
  );
}

const DOOR_ICON: Partial<Record<DoorId, PixName>> = { island: 'ore', cave: 'cave', market: 'bag', arena: 'fist' };

function NameChip({ name, lvl, status, onPress }: { name: string; lvl: number; status: string; onPress: () => void }) {
  return (
    <IconBtn onPress={onPress} label="Change your name">
      <View style={[styles.headRow, { paddingHorizontal: 10 }]}>
        <View style={[styles.dot, { backgroundColor: status === 'online' ? COLORS.green : status === 'full' ? COLORS.red : '#ffb347' }]} />
        <T v="display" style={{ fontSize: 18 }} numberOfLines={1}>
          {name || 'PICK A NAME'}
        </T>
        <XpBar lvl={lvl} />
      </View>
    </IconBtn>
  );
}

/** The island's XP bar, in the lobby too: level badge plus progress to the next level. */
function XpBar({ lvl }: { lvl: number }) {
  const xp = useLevelXp();
  const pct = Math.max(0, Math.min(100, ((xp - xpForLevel(lvl)) / (xpForLevel(lvl + 1) - xpForLevel(lvl))) * 100));
  return (
    <View style={styles.xp} accessible accessibilityLabel={`Level ${lvl}, ${Math.round(pct)}% to level ${lvl + 1}, ${xp.toLocaleString()} XP`}>
      <PixelBox fill={COLORS.teal} hi="#d9fbff" lo="#15809a" edge="#021418" style={styles.xpLvl}>
        <T v="display" style={{ color: '#032026', fontSize: 15, lineHeight: 16 }}>
          {lvl}
        </T>
      </PixelBox>
      <View style={{ width: 64 }}>
        <Bar pct={pct} colors={['#15809a', COLORS.teal]} height={6} />
      </View>
    </View>
  );
}

function SolChip({ sol }: { sol: number }) {
  return (
    <PixelBox fill="rgba(8,13,32,0.86)" hi="rgba(60,86,160,0.5)" lo="#04060f" style={styles.statusChip}>
      <PixIcon name="sol" size={18} />
      <T v="display" style={{ fontSize: 18 }}>
        {sol.toFixed(sol >= 100 ? 1 : 3)}
      </T>
      <T v="display" style={{ fontSize: 15, color: COLORS.muted }}>
        SOL
      </T>
    </PixelBox>
  );
}

/** AURA FARMING: the dances and emotes card, the same in the lobby and on ORE Island. */
function AuraCard({ maxWidth, onClose, onEmote }: { maxWidth: number; onClose: () => void; onEmote: (e: (typeof LOBBY_EMOTES)[number]) => void }) {
  const myDance = useLobby((s) => s.myDance);
  return (
    <Frame style={[styles.danceCard, { maxWidth }]}>
      <View style={styles.auraHead}>
        <PixIcon name="sparkle" size={22} />
        <T v="display" style={{ fontSize: 20, lineHeight: 22, color: COLORS.gold, flex: 1 }}>
          EMOTES
        </T>
        <IconBtn onPress={() => onClose()} label="Close" kbd="ESC">
          <PixIcon name="close" size={16} />
        </IconBtn>
      </View>
      <T v="label">Dances · walk to stop</T>
      <View style={styles.auraGrid}>
        {DANCES.map((name, i) => {
          const n = i + 1;
          return (
            <Choice
              key={name}
              grow={false}
              label={name}
              on={myDance === n}
              onPress={() => {
                useLobby.getState().setDance(myDance === n ? 0 : n);
                onClose();
              }}
            />
          );
        })}
      </View>
      <T v="label">Emotes</T>
      <View style={styles.auraGrid}>
        {LOBBY_EMOTES.map((e, i) => (
          <EmoteKey key={e} icon={e} label={`Emote ${EMOTE_NAME[e] ?? e}`} kbd={String(i + 1)} onPress={() => onEmote(e)} />
        ))}
      </View>
      {myDance ? (
        <Btn
          small
          kind="red"
          label={`STOP ${DANCES[myDance - 1]}`}
          onPress={() => {
            useLobby.getState().setDance(0);
            onClose();
          }}
        />
      ) : null}
    </Frame>
  );
}

/** Lobby emote icons as the island's emoji, so both places share one emote row. */
const ISLAND_EMOJI: Record<(typeof LOBBY_EMOTES)[number], (typeof EMOTES)[number]> = { wave: '👋', laugh: '😂', heart: '❤️', fire: '🔥', pick: '⛏️', gem: '💎' };
const islandEmote = (e: (typeof LOBBY_EMOTES)[number]) => {
  useWorld.getState().emote(ISLAND_EMOJI[e]);
  useGame.getState().doEmote();
};

/** On ORE Island (computer): the lobby's bottom bar, AURA FARMING, JUMP and HIT, with the same keys (V, 1-6). */
function IslandAuraBar({ left, right, bottom }: { left: number; right: number; bottom: number }) {
  const [open, setOpen] = useState(false);
  const carry = useView((v) => v.carry);
  const iRiding = useIslandRides((r) => r.mine !== null);
  const iNear = useIslandRides((r) => r.near !== null);
  const myDance = useLobby((s) => s.myDance);
  const brawlOn = useBrawl((b) => !b.off);
  const { w } = useLayout();
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const key = (e: KeyboardEvent) => {
      if (useLobby.getState().where !== 'island' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      const n = Number(e.key);
      const sk = skillSlotOf(e.key);
      if (sk >= 0) skillAt(sk, islandSkill);
      else if (n >= 1 && n <= LOBBY_EMOTES.length) islandEmote(LOBBY_EMOTES[n - 1]);
      else if (n === LOBBY_EMOTES.length + 1 || e.key.toLowerCase() === 'v') setOpen((o) => !o);
      else if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return (
    <View style={[styles.bottom, { bottom, left, right, alignItems: 'center' }]} pointerEvents="box-none">
      {open ? <AuraCard maxWidth={Math.min(620, w - left - right - 24)} onClose={() => setOpen(false)} onEmote={islandEmote} /> : null}
      <PixelBox fill="rgba(8,13,32,0.9)" hi="#2d4282" lo="#04060f" shadow={2} style={styles.emotes}>
        <AuraKey on={Boolean(myDance) || open} dancing={myDance ? DANCES[myDance - 1] : null} onPress={() => setOpen((o) => !o)} />
        <View style={styles.emoteSep} />
        <EmoteKey icon="jump" label="Jump" kbd="SPC" onPress={islandJump} />
        {!iRiding ? <SkillKeys onUse={(i) => skillAt(i, islandSkill)} /> : null}
        {brawlOn ? <EmoteKey icon="fist" label="Hit: left click or F" kbd="LMB" onPress={islandFight} /> : null}
        {carry && !iRiding ? <EmoteKey icon="pot" label={carry === 'held' ? 'Throw (T)' : 'Grab (T)'} kbd="T" on={carry === 'held'} onPress={islandGrab} /> : null}
        {iRiding || iNear ? <EmoteKey icon="cart" label={iRiding ? 'Get off (E)' : 'Ride (E)'} kbd="E" on={iRiding} onPress={islandRide} /> : null}
      </PixelBox>
    </View>
  );
}

/** One key of the emote bar: a pixel icon on a key cap that dips when pressed. */
/** The bar's one button: dances and emotes live behind it. */
function AuraKey({ on, dancing, onPress }: { on: boolean; dancing: string | null; onPress: () => void }) {
  return (
    <Tip text={dancing ? `Emotes (V). Dancing: ${dancing}` : 'Emotes: dances and reactions (V)'} side="top" width={190}>
      <Pressable onPressIn={onPress} accessibilityRole="button" accessibilityLabel="Emotes: dances and reactions">
        {(st) => {
          const { hovered, pressed } = st as { hovered?: boolean; pressed: boolean };
          return (
            <PixelBox fill={on ? 'rgba(255,201,60,0.22)' : hovered ? '#22346a' : '#0e1838'} hi={on ? COLORS.gold : '#2d4282'} lo="#04060f" style={[styles.emote, { transform: [{ translateY: pressed ? U : hovered ? -U : 0 }] }]}>
              <PixIcon name={dancing ? 'dance' : 'sparkle'} size={30} />
              <Kbd k="V" style={styles.emoteKbd} />
            </PixelBox>
          );
        }}
      </Pressable>
    </Tip>
  );
}

/** Q, R or X: your three Fight Club skills, out in the world (game/skillWorld.ts). -1 for any other key. */
function skillSlotOf(key: string): number {
  return SKILL_KEYS.indexOf(key.toUpperCase() as (typeof SKILL_KEYS)[number]);
}
function skillAt(slot: number, play: (move: WorldMove, color: string) => void) {
  const r = fireSkill(slot);
  if (r) play(r.move, r.color);
}

/** Your picked skills with their recharge, redrawn while one is recharging. */
function useWorldSkills(onUse: (slot: number) => void): PadSkill[] {
  useSkills((s) => s.loadout);
  useSkills((s) => s.owned);
  const until = useSkillCd((s) => s.until);
  const [, tick] = useState(0);
  const busy = until.some((u) => u > Date.now());
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(() => tick((t) => t + 1), 250);
    return () => clearInterval(id);
  }, [busy]);
  return fightLoadout().flatMap((k, i) => (k ? [{ key: `${i}-${k}`, icon: SKILL_ICON[k], label: SKILL_INFO[k].name, color: SKILL_INFO[k].color, left: Math.max(0, until[i] - Date.now()), total: WORLD_CD_MS, onPress: () => onUse(i) }] : []));
}
/** The phone app's wheel with the player's skills in it (none while riding). */
function SkillPad({ onUse, riding, ...pad }: Omit<ComponentProps<typeof FightPad>, 'skills'> & { onUse: (slot: number) => void; riding: boolean }) {
  const skills = useWorldSkills(onUse);
  return <FightPad {...pad} skills={riding ? [] : skills} />;
}

/** A narrow browser window: your skills as big thumb buttons (lobby and ORE Island), the seconds left while one recharges. */
function TouchSkills({ group, onUse }: { group: 'lobby' | 'island'; onUse: (slot: number) => void }) {
  useSkills((s) => s.loadout);
  useSkills((s) => s.owned);
  const until = useSkillCd((s) => s.until);
  const [, tick] = useState(0);
  const busy = until.some((u) => u > Date.now());
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(() => tick((t) => t + 1), 250);
    return () => clearInterval(id);
  }, [busy]);
  const lo = fightLoadout();
  if (!lo.some(Boolean)) return null;
  return (
    <>
      {lo.map((k, i) => {
        if (!k) return null;
        const left = Math.max(0, until[i] - Date.now());
        const info = SKILL_INFO[k];
        return (
          <TouchZone key={i} group={group} onPress={() => onUse(i)}>
            {() => <MapButton bare={PHONE_APP} instant tone={left ? 'dark' : 'gold'} label={PHONE_APP ? info.name : left ? `${Math.ceil(left / 1000)}s` : info.name.split(' ')[0]} over={left ? String(Math.ceil(left / 1000)) : undefined} icon={<PixIcon name={SKILL_ICON[k]} size={PHONE_APP ? 26 : 20} />} accessibilityLabel={`Skill ${info.name}${left ? `, ready in ${Math.ceil(left / 1000)} seconds` : ''}`} onPress={() => onUse(i)} />}
          </TouchZone>
        );
      })}
    </>
  );
}

/** The bar's three skill keys: the skill's icon in its colour, dimmed with the seconds left while it recharges. */
function SkillKeys({ onUse }: { onUse: (slot: number) => void }) {
  useSkills((s) => s.loadout);
  useSkills((s) => s.owned);
  const until = useSkillCd((s) => s.until);
  const [, tick] = useState(0);
  const busy = until.some((u) => u > Date.now());
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(() => tick((t) => t + 1), 250);
    return () => clearInterval(id);
  }, [busy]);
  const lo = fightLoadout();
  if (!lo.some(Boolean)) return null;
  return (
    <>
      <View style={styles.emoteSep} />
      {lo.map((k, i) => {
        if (!k) return null;
        const left = Math.max(0, until[i] - Date.now());
        const info = SKILL_INFO[k];
        return (
          <Tip key={i} text={`${info.name}: ${info.line} (${SKILL_KEYS[i]})`} side="top" width={200}>
            <Pressable onPressIn={() => onUse(i)} accessibilityRole="button" accessibilityLabel={`Skill ${info.name}, key ${SKILL_KEYS[i]}${left ? `, ready in ${Math.ceil(left / 1000)} seconds` : ''}`}>
              {(st) => {
                const { hovered, pressed } = st as { hovered?: boolean; pressed: boolean };
                return (
                  <PixelBox fill={hovered && !left ? '#22346a' : '#0e1838'} hi={left ? '#2d4282' : info.color} lo="#04060f" style={[styles.emote, { transform: [{ translateY: pressed ? U : hovered ? -U : 0 }] }]}>
                    <View style={{ opacity: left ? 0.35 : 1 }}>
                      <PixIcon name={SKILL_ICON[k]} size={30} />
                    </View>
                    {left ? (
                      <View style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
                        <T v="display" style={{ fontSize: 20, color: '#fff' }}>{Math.ceil(left / 1000)}</T>
                      </View>
                    ) : null}
                    <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, backgroundColor: info.color, opacity: left ? 0.25 : 1, transform: [{ scaleX: left ? 1 - left / WORLD_CD_MS : 1 }] }} />
                    <Kbd k={SKILL_KEYS[i]} style={styles.emoteKbd} />
                  </PixelBox>
                );
              }}
            </Pressable>
          </Tip>
        );
      })}
    </>
  );
}

function EmoteKey({ icon, label, onPress, kbd, on }: { icon: PixName; label: string; onPress: () => void; kbd: string; on?: boolean }) {
  const narrow = useLayout().w < 390;
  return (
    <Pressable onPressIn={onPress} accessibilityRole="button" accessibilityLabel={label}>
      {(st) => {
        const { hovered, pressed, focused } = st as { hovered?: boolean; pressed: boolean; focused?: boolean };
        return (
          <PixelBox fill={on ? 'rgba(255,201,60,0.22)' : hovered ? '#22346a' : '#0e1838'} hi={on ? COLORS.gold : '#2d4282'} lo="#04060f" style={[styles.emote, narrow && { width: 38, height: 40 }, { transform: [{ translateY: pressed ? U : hovered ? -U : 0 }] }]}>
            <PixIcon name={icon} size={32} />
            <Kbd k={kbd} style={styles.emoteKbd} />
            {focused ? <FocusRing /> : null}
          </PixelBox>
        );
      }}
    </Pressable>
  );
}

function NavTile({ label, sub, color, icon, onPress }: { label: string; sub: string; color: string; icon: PixName; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`Go to ${label}`} style={styles.navTileWrap}>
      {(st) => {
        const { hovered, pressed, focused } = st as { hovered?: boolean; pressed: boolean; focused?: boolean };
        return (
          <PixelBox fill={hovered ? '#1d2d5e' : '#0b1430'} hi={hovered ? color : '#2d4282'} lo="#04060f" shadow={pressed ? 0 : 1} style={[styles.navTile, { transform: [{ translateY: pressed ? U : 0 }] }]}>
            <View style={[styles.navAccent, { backgroundColor: color }]} />
            <PixIcon name={icon} size={28} />
            <View style={styles.navTxt}>
              <T v="display" style={{ fontSize: 18, lineHeight: 19, color, letterSpacing: 0.5 }} numberOfLines={1}>
                {label}
              </T>
              <T v="muted" style={{ fontSize: 12 }} numberOfLines={1}>
                {sub}
              </T>
            </View>
            {focused ? <FocusRing /> : null}
          </PixelBox>
        );
      }}
    </Pressable>
  );
}

const HOWTO_KEY = 'gali-lobby-howto-v2';

const HOWTO: { icon: PixName; title: string; body: string }[] = [
  { icon: 'star', title: 'Walk around', body: 'Joystick or tap on a phone. WASD, the arrow keys or a click on a computer. Scroll or pinch to zoom. Every miner you see is a real player. The board by the fountain points the way to every place.' },
  { icon: 'chat', title: 'Chat and stickers', body: 'Pick a name, then open CHAT to talk to everyone in the lobby and on the island. Tap a sticker to post it: GM, LFG, LET\'S MINE and more. On a computer, C shows or hides the chat.' },
  { icon: 'fist', title: 'Brawl', body: 'HIT (F or a left click) swings at the miner next to you. JUMP (Space) dodges. At 0 HP a miner is knocked down, then stands up with full HP and a shield. A KO gives XP. Nothing real is lost. Turn Brawl off in PROFILE.' },
  { icon: 'gem', title: 'Smash things', body: 'Hit pots, crates, barrels, bushes and stones to smash them. Breaking one heals you, up to 15 HP. Pick up a pot, crate or barrel with GRAB (T) and throw it: it smashes where it lands and hits a miner it lands on. Crack a dark ore vein with 5 hits for 1 to 10 XP. Everything grows back.' },
  { icon: 'ore', title: 'ORE Island: mine ORE', body: 'Walk down the pier, or tap GO then ORE ISLAND. Pick spots, deploy SOL, and win ORE when your spot is the gold one. Your wallet approves every deploy. Only play with SOL you can afford to lose.' },
  { icon: 'fire', title: 'Autopilot', body: 'On the island, open MINE, then PRO, and set Rounds above 1. One approval funds ORE automation, and your rounds deploy by themselves even with the app closed. STOP returns the unused SOL.' },
  { icon: 'trophy', title: 'Gali Fightclub', body: 'The mine door west of the plaza. Knock miners out of the ring, 1v1 or free for all, online or against bots. Fill your meter and fire your weapon’s special. Online matches move your Fightclub rank.' },
  { icon: 'pick', title: 'Cave Run', body: 'Walk into the cave in the north west. Dig down, dodge the rocks, and earn XP. It never spends SOL.' },
  { icon: 'cart', title: 'Mini games', body: 'Three pavilions south of the plaza: Tunnel Collapse, Gold Rush Pot and Crash Cart. Stake ORE or SKR, with a new round every 40 seconds. 1% house fee. 18+ only, stake only what you can afford to lose.' },
  { icon: 'quest', title: 'Quests and ranks', body: 'QUEST has nine daily quests across the whole game, plus achievements. Claim each one for XP. RANKS shows miners by level, ORE mined on chain and Brawl points, for today, this month, this year or all time. Start or join a clan in CLANS.' },
  { icon: 'bag', title: 'Gear Market', body: 'The vending machine in front of the market hall, north east of the plaza. Browse all 555 pieces of gear coming in the first drop. BAG shows the Gali NFTs your wallet holds.' },
  { icon: 'cart', title: 'Carts and scooters', body: 'Mine carts and scooters stand all over the lobby, and anyone can take one. Walk up and press E, or tap RIDE. You roll about twice as fast. Press E again to get off: it stays where you left it for everyone. A hit knocks you off, and you cannot swing while riding.' },
  { icon: 'user', title: 'Profile and wallet', body: 'PROFILE holds your wallet, gear and settings. The power button next to it disconnects your wallet from any screen.' },
  { icon: 'wave', title: 'Back to the lobby', body: 'Every place has a LOBBY button. GO jumps straight to the island, cave, market, arena or games.' },
];

/** A short guide for new players, shown once and always one tap away from the lobby header. */
function HowToPlay({ onClose }: { onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { desktop } = useLayout();
  const replay = () => {
    // the whole first-time tour again: walk, jump, swing, ride, then LITE mining and each place
    useTutorial.setState({ deskDone: false, step: -1 });
    useCoach.getState().replay();
    onClose();
    useLobby.getState().go('lobby');
  };
  // a computer gets topics with pictures; phones keep this list
  if (desktop) return <DeskHowTo items={HOWTO} onClose={onClose} onReplay={replay} />;
  return (
    <Scrim onPress={onClose}>
      <Window title="HOW TO PLAY" onClose={onClose} width={desktop ? 860 : 520} style={{ maxHeight: '88%', marginTop: insets.top }}>
        <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={[styles.howGrid, desktop && { flexDirection: 'row', flexWrap: 'wrap' }]} showsVerticalScrollIndicator>
          {HOWTO.map((h) => (
            <View key={h.title} style={[styles.howRow, desktop && { width: '48.5%' }]}>
              <PixelBox fill="#0b1430" hi="#2d4282" lo="#04060f" style={styles.howIcon}>
                <PixIcon name={h.icon} size={32} />
              </PixelBox>
              <View style={{ flex: 1 }}>
                <T v="display" style={{ fontSize: 19, lineHeight: 20, color: COLORS.gold }}>
                  {h.title}
                </T>
                <T v="body" style={{ fontSize: 14, lineHeight: 19 }}>
                  {h.body}
                </T>
              </View>
            </View>
          ))}
        </ScrollView>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Btn
            kind="ghost"
            label="REPLAY MINING TUTORIAL"
            onPress={() => {
              useTutorial.setState({ done: false, step: -1 });
              onClose();
              useLobby.getState().go('island');
            }}
            style={{ flex: 1 }}
          />
          <Btn kind="gold" label="GOT IT" onPress={onClose} style={{ flex: 1 }} />
        </View>
      </Window>
    </Scrim>
  );
}

/* ---------------- tipping ---------------- */
type TipToken = 'SOL' | 'ORE' | 'SKR';
export function TipSheet({ to, onClose }: { to: { id: string; name: string; wallet: string }; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const sol = useGame((s) => s.wallet.sol);
  const ore = useGame((s) => s.wallet.ore);
  const tokens: TipToken[] = TIP_SKR_MINT ? ['ORE', 'SKR', 'SOL'] : ['ORE', 'SOL'];
  const [token, setToken] = useState<TipToken>('ORE');
  const [amount, setAmount] = useState<number>(TIP_LIMITS.ORE[1]);
  const [busy, setBusy] = useState(false);
  const pick = (t: TipToken) => {
    setToken(t);
    setAmount(TIP_LIMITS[t][1]);
  };
  const FEE = 0.003; // network fee, plus ~0.002 SOL if the other player has no account for the token yet
  const short_ = token === 'SOL' ? sol < amount + FEE : token === 'ORE' ? ore < amount || sol < FEE : sol < FEE;
  const send = async () => {
    if (busy) return;
    const g = useGame.getState();
    if (short_ && txCard('Tip', new Error('insufficient balance'))) return;
    if (short_) return g.toast(token === 'SOL' ? `Not enough SOL (you have ${sol.toFixed(4)})` : token === 'ORE' && ore < amount ? `Not enough ORE (you have ${ore.toFixed(4)})` : 'Keep about 0.003 SOL for the network fee', 'bad');
    setBusy(true);
    try {
      const chain = await loadChain();
      await chain.sendTip(token, new chain.PublicKey(to.wallet), amount);
      announce({ k: 'tip', to: to.id, tn: to.name, a: amount, tk: token });
      g.toast(`Sent ${amount} ${token} to ${to.name}`, 'good');
      g.track('tip');
      void g.refreshWallet();
      onClose();
    } catch (e) {
      const m = String((e as Error)?.message ?? e);
      if (!txCard('Tip', e)) g.toast(/declined|cancel|rejected/i.test(m) ? 'Cancelled in wallet' : m.slice(0, 140), /declined|cancel|rejected/i.test(m) ? 'info' : 'bad');
      setBusy(false);
    }
  };
  return (
    <Scrim onPress={busy ? undefined : onClose}>
      <Window title={`TIP ${to.name.toUpperCase()}`} sub={`To wallet ${short(to.wallet)}. Check it matches theirs: a player can claim any name.`} onClose={busy ? undefined : onClose} width={440} style={{ marginTop: insets.top }}>
        <View style={styles.tipRow}>
          {tokens.map((t) => (
            <Choice key={t} label={t} on={token === t} onPress={() => pick(t)} icon={<PixIcon name={t === 'SOL' ? 'sol' : t === 'ORE' ? 'ore' : 'skr'} size={18} />} />
          ))}
        </View>
        <View style={styles.tipRow}>
          {TIP_LIMITS[token].map((a) => (
            <Choice key={a} label={String(a)} on={amount === a} onPress={() => setAmount(a)} />
          ))}
        </View>
        <T v="muted" style={{ fontSize: 12, textAlign: 'center' }}>
          You approve it in your wallet. The network fee is about 0.0001 SOL{token === 'SOL' ? '.' : `, plus about 0.002 SOL if they have no ${token} account yet.`}
        </T>
        <Btn kind="gold" label={busy ? 'WAITING FOR WALLET' : `SEND ${amount} ${token}`} disabled={busy} onPress={send} />
        <Btn kind="ghost" label="CANCEL" disabled={busy} onPress={onClose} />
      </Window>
    </Scrim>
  );
}

/**
 * The one chat box. The lobby and the island's CHAT tab both open this sheet, and it shows the same room,
 * so a message sent from the island appears in the lobby and the other way round.
 */
export function SharedChat({ inLobby }: { inLobby?: boolean } = {}) {
  const insets = useSafeAreaInsets();
  const open = useLobby((s) => s.chatOpen);
  const msgs = useLobby((s) => s.msgs);
  const chatStatus = useLobby((s) => s.chatStatus);
  const where = useLobby((s) => s.where);
  const L = useLayout();
  const name = useName((s) => s.name);
  const [text, setText] = useState('');
  const [draftName, setDraftName] = useState('');
  const [nameErr, setNameErr] = useState('');
  const [tray, setTray] = useState(false);
  const hiddenIds = useReport((s) => s.hidden);
  const shown = hiddenIds.length ? msgs.filter((m) => m.mine || !isHidden(m.from, hiddenIds)) : msgs;
  const list = useRef<FlatList<LobbyMsg>>(null);
  useEffect(() => {
    joinChat();
  }, []);
  useEffect(() => {
    if (open) setTimeout(() => list.current?.scrollToEnd({ animated: false }), 50);
  }, [open, msgs.length]);
  // a desktop lobby keeps the chat docked down the right side; everywhere else it opens on demand
  const hidden = useLobby((s) => s.chatHidden);
  const docked = L.desktop && !LANDSCAPE_APP && where === 'lobby';
  // the docked lobby chat is drawn by the lobby itself, under its menus and dialogs
  if (docked !== Boolean(inLobby)) return null;
  if (!open && !docked) return null;
  if (docked && hidden) return null;
  const close = () => useLobby.getState().setChatOpen(false);
  const send = () => {
    if (!text.trim()) return;
    if (useLobby.getState().say(text)) setText('');
  };
  const status = chatStatus === 'online' ? 'Global room · lobby and island' : chatStatus === 'joining' ? 'Connecting' : 'Chat server not connected yet';
  const body = (
    <>
      <View style={cs.head}>
        <PixIcon name="chat" size={28} />
        <View style={{ flex: 1 }}>
          <T v="display" style={{ fontSize: 24, lineHeight: 26, letterSpacing: 1 }}>
            MINERS CHAT
          </T>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View style={[cs.dot, { backgroundColor: chatStatus === 'online' ? COLORS.green : chatStatus === 'joining' ? '#ffb347' : COLORS.red }]} />
            <T v="muted" style={{ fontSize: 12 }}>
              {status}
            </T>
          </View>
        </View>
        {docked ? (
          <IconBtn onPress={() => useLobby.getState().toggleChat(true)} label="Hide chat" kbd="C">
            <PixIcon name="close" size={18} />
          </IconBtn>
        ) : (
          <IconBtn onPress={close} label="Close chat" kbd="ESC">
            <PixIcon name="close" size={18} />
          </IconBtn>
        )}
      </View>
          <FlatList
            ref={list}
            data={shown}
            keyExtractor={(m) => String(m.id)}
            style={{ flex: 1 }}
            contentContainerStyle={PHONE_APP ? { paddingVertical: 6 } : { gap: 8, paddingVertical: 8 }}
            ListEmptyComponent={
              <View style={cs.empty}>
                <PixIcon name="pick" size={48} />
                <T v="bold" style={{ textAlign: 'center' }}>
                  No messages yet. Say hi to the other miners.
                </T>
              </View>
            }
            renderItem={({ item: m, index }) => {
              if (PHONE_APP) return <ChatLine m={m} prev={shown[index - 1]} />;
              const time = new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
              return (
                <View style={[cs.bubbleRow, m.mine && { justifyContent: 'flex-end' }]}>
                  <PixelBox fill={m.mine ? COLORS.gold : 'rgba(14,24,56,0.95)'} hi={m.mine ? '#fff1a6' : '#2d4282'} lo={m.mine ? '#d27a12' : '#04060f'} edge={m.mine ? '#2a1400' : '#04060f'} style={cs.bubble}>
                    {!m.mine ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                        <ReportName m={m}>
                          <T v="black" style={{ fontSize: 12, color: COLORS.gold }}>
                            {m.name}
                          </T>
                        </ReportName>
                        <OneOreBadge id={m.from} size={10} />
                      </View>
                    ) : null}
                    {stickerOf(m.text) ? <Sticker id={stickerOf(m.text) as string} size={96} /> : <T style={{ color: m.mine ? '#2b1600' : COLORS.text }}>{m.text}</T>}
                    <T v="muted" style={{ fontSize: 11, alignSelf: 'flex-end', color: m.mine ? '#6b3a00' : COLORS.muted }}>
                      {time}
                    </T>
                  </PixelBox>
                </View>
              );
            }}
          />
          {/* stickers: tap one to post it to the room */}
          {PHONE_APP && !tray ? null : (
          <ScrollView horizontal={!PHONE_APP} showsHorizontalScrollIndicator={false} contentContainerStyle={PHONE_APP ? cs.tray : cs.stickerRow} style={PHONE_APP ? cs.trayBox : { flexGrow: 0 }}>
            {STICKERS.map((s) => (
              <Pressable
                key={s.id}
                onPress={() => {
                  if (name && useLobby.getState().say(`[s:${s.id}]`)) {
                    useGame.getState().track('sticker');
                    setTray(false);
                  }
                }}
                disabled={!name || chatStatus !== 'online'}
                accessibilityRole="button"
                accessibilityLabel={`Send the ${s.caption} sticker`}
                style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [cs.stickerKey, { transform: [{ translateY: pressed ? 2 : hovered ? -2 : 0 }], opacity: !name || chatStatus !== 'online' ? 0.45 : 1 }]}
              >
                <Sticker id={s.id} size={PHONE_APP ? 60 : 48} still />
              </Pressable>
            ))}
          </ScrollView>
          )}
          {name ? (
            <View style={cs.inputRow}>
              {PHONE_APP ? (
                <IconBtn onPress={() => setTray((v) => !v)} label={tray ? 'Close the stickers' : 'Stickers'}>
                  <PixIcon name={tray ? 'close' : 'laugh'} size={22} />
                </IconBtn>
              ) : null}
              <TextInput
                value={text}
                onChangeText={setText}
                onSubmitEditing={send}
                placeholder={chatStatus === 'online' ? 'Message the mine…' : 'Chat is offline'}
                placeholderTextColor={COLORS.muted}
                editable={chatStatus === 'online'}
                maxLength={80}
                returnKeyType="send"
                style={[INPUT, { flex: 1 }, LANDSCAPE_APP && { minWidth: 0 }]}
              />
              <Btn kind="gold" small label="Send" disabled={chatStatus !== 'online' || !text.trim()} onPress={send} />
            </View>
          ) : (
            <View style={{ gap: 6 }}>
              <T v="muted">Pick a name so other miners know who is talking. It is only a label and does not touch your wallet.</T>
              <View style={cs.inputRow}>
                <TextInput
                  value={draftName}
                  onChangeText={(t) => {
                    setDraftName(t);
                    setNameErr('');
                  }}
                  placeholder="Your name"
                  placeholderTextColor={COLORS.muted}
                  maxLength={14}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[INPUT, { flex: 1 }]}
                />
                <Btn
                  kind="gold"
                  small
                  label="Save"
                  onPress={() => {
                    if (!cleanName(draftName)) setNameErr('Use 2 to 14 letters, numbers, spaces, dots, dashes or underscores.');
                    else useName.getState().set(draftName);
                  }}
                />
              </View>
              {nameErr ? (
                <T v="bold" style={{ color: COLORS.red, fontSize: 12 }}>
                  {nameErr}
                </T>
              ) : null}
            </View>
          )}
    </>
  );
  if (docked) {
    return (
      <View style={[cs.dock, { width: sideWidth(L.w), right: GUTTER, top: GUTTER, bottom: GUTTER }]}>
        <Frame style={{ flex: 1, padding: 14, gap: 8 }}>{body}</Frame>
      </View>
    );
  }
  if (L.desktop) {
    // the island on a desktop: a window over the bottom left of the map, the round panel stays in view
    return (
      <View style={[cs.float, { left: RAIL_W + GUTTER, bottom: GUTTER }, LANDSCAPE_APP && { top: Math.round(L.h * 0.16), height: 'auto', width: Math.min(330, L.w - 300) }]}>
        <Frame style={LANDSCAPE_APP ? { flex: 1, padding: 10, gap: 6 } : { flex: 1, padding: 14, gap: 8 }}>{body}</Frame>
      </View>
    );
  }
  return (
    <Modal transparent visible animationType="slide" onRequestClose={close}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <Pressable style={cs.backdrop} onPress={close} />
        <View style={[cs.sheet, { paddingBottom: insets.bottom + 10 }]}>
          <View pointerEvents="none" style={cs.sheetBg}>
            <View style={cs.sheetEdge} />
            <View style={cs.sheetHi} />
          </View>
          {body}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** Opens Report for the player who wrote this line. */
function ReportName({ m, children }: { m: LobbyMsg; children: ReactNode }) {
  return (
    <Pressable onPress={() => openReport({ place: 'chat', name: m.name, id: m.from, mid: m.mid })} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Report ${m.name}`}>
      {children}
    </Pressable>
  );
}

/** One chat message in the phone app: the name and time once per run of messages, yours on the right, stickers with no box. */
function ChatLine({ m, prev }: { m: LobbyMsg; prev?: LobbyMsg }) {
  const first = !prev || prev.name !== m.name || Boolean(prev.mine) !== Boolean(m.mine) || m.at - prev.at > 300_000;
  const sticker = stickerOf(m.text);
  return (
    <View style={{ alignItems: m.mine ? 'flex-end' : 'flex-start', marginTop: first ? 10 : 3 }}>
      {first ? (
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, marginBottom: 3 }}>
          <T v="black" numberOfLines={1} style={{ fontSize: 13, color: m.mine ? COLORS.teal : COLORS.gold }}>
            {m.mine ? 'You' : m.name}
          </T>
          <OneOreBadge id={m.from} size={10} />
          <T v="muted" style={{ fontSize: 11 }}>
            {new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </T>
          {m.mine ? null : (
            <ReportName m={m}>
              <T v="muted" style={{ fontSize: 11, textDecorationLine: 'underline' }}>
                Report
              </T>
            </ReportName>
          )}
        </View>
      ) : null}
      {sticker ? (
        <Sticker id={sticker} size={72} />
      ) : (
        <View style={[cs.line, m.mine ? { backgroundColor: 'rgba(61,224,200,0.14)', borderRightWidth: U, borderColor: COLORS.teal } : { backgroundColor: 'rgba(9,14,34,0.85)', borderLeftWidth: U, borderColor: COLORS.gold }]}>
          <T style={{ fontSize: 15, lineHeight: 20 }}>{m.text}</T>
        </View>
      )}
    </View>
  );
}

const cs = StyleSheet.create({
  line: { maxWidth: '84%', paddingHorizontal: 10, paddingVertical: 6 },
  trayBox: { flexGrow: 0, maxHeight: 150, borderTopWidth: U, borderColor: '#22356f' },
  tray: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, paddingVertical: 8 },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(4,6,15,0.55)' },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '78%', paddingHorizontal: 14, paddingTop: 16, gap: 8 },
  sheetBg: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(15,23,52,0.97)' },
  sheetEdge: { position: 'absolute', left: 0, right: 0, top: 0, height: U, backgroundColor: '#04060f' },
  sheetHi: { position: 'absolute', left: 0, right: 0, top: U, height: U, backgroundColor: COLORS.trim },
  dock: { position: 'absolute' },
  float: { position: 'absolute', width: 380, height: 460, zIndex: 40 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 10, borderBottomWidth: U, borderColor: '#22356f' },
  dot: { width: U * 3, height: U * 3 },
  empty: { alignItems: 'center', gap: 8, padding: 30 },
  bubbleRow: { flexDirection: 'row' },
  bubble: { maxWidth: '86%', paddingHorizontal: 12, paddingVertical: 7 },
  emoteRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 4, marginVertical: 4 },
  stickerRow: { gap: 6, paddingVertical: 4 },
  stickerKey: { borderRadius: 8 },
  inputRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
});

/**
 * Every screen: the rename window (opened from the top bar's name) and, off the lobby, How to play (the ?
 * button or key). The lobby shows its own How to play.
 */
export function GlobalHosts() {
  const renaming = useRename((r) => r.open);
  const nameReady = useName((n) => n.ready);
  const name = useName((n) => n.name);
  const [help, setHelp] = useState(false);
  const nativeHelp = useHelp((h) => h.open);
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const on = () => {
      if (useLobby.getState().where !== 'lobby') setHelp(true);
    };
    const esc = () => setHelp(false);
    window.addEventListener('gali:help', on);
    window.addEventListener('gali:escape', esc);
    return () => {
      window.removeEventListener('gali:help', on);
      window.removeEventListener('gali:escape', esc);
    };
  }, []);
  return (
    <>
      {nameReady && name && renaming ? (
        // its own modal, so it opens above the Profile sheet (a modal too) when Change name is tapped there
        <Modal transparent visible animationType="fade" onRequestClose={() => useRename.getState().setOpen(false)}>
          <NamePrompt first={false} onDone={() => useRename.getState().setOpen(false)} />
        </Modal>
      ) : null}
      {help || nativeHelp ? <HowToPlay onClose={() => { setHelp(false); useHelp.setState({ open: false }); }} /> : null}
      <ReportHost />
    </>
  );
}

function NamePrompt({ first, onDone }: { first: boolean; onDone: () => void }) {
  const [v, setV] = useState(useName.getState().name);
  const [err, setErr] = useState('');
  const [sex, setSex] = useState<'m' | 'f'>(useName.getState().sex);
  const [busy, setBusy] = useState('');
  /** the server wants 0.1 SOL for this rename (changed in the last 30 days); `next` is when it is free again */
  const [pay, setPay] = useState<{ lamports: number; next: string | null } | null>(null);
  const owner = useGame((s) => s.wallet.owner);
  const finish = (name: string) => {
    useName.getState().set(name);
    useName.getState().setSex(sex);
    onDone();
  };
  /** A connected wallet's name lives on the server: renames are free once every 30 days, sooner cost 0.1 SOL. */
  const rename = async (name: string, sig?: string) => {
    const r = await playRename(name, sig);
    if ('ok' in r) return finish(r.name);
    if ('pay' in r) return setPay({ lamports: r.lamports, next: r.next });
    setErr(r.error);
  };
  const save = async () => {
    if (busy) return;
    const name = cleanName(v);
    if (!name) {
      setErr('Use 2 to 14 letters, numbers, spaces, dots, dashes or underscores.');
      return;
    }
    // first name, the same name (only the miner changed), or no wallet: nothing for the server to decide
    if (first || name === useName.getState().name || !owner) return finish(name);
    setBusy('Saving…');
    try {
      const no = await needPass();
      if (no || playWallet() !== owner) return setErr(no ?? 'Sign in with the connected wallet, then try again.');
      await rename(name);
    } finally {
      setBusy('');
    }
  };
  const payAndRename = async () => {
    if (busy || !pay || !owner) return;
    setErr('');
    setBusy('Waiting for your wallet…');
    try {
      const chain = await loadChain();
      const sig = await chain.payNameChange(pay.lamports, owner);
      setBusy('Saving…');
      await rename(cleanName(v), sig);
    } catch (e) {
      setErr(txCard('Rename', e) ?? (e instanceof Error ? e.message : 'Payment did not go through.'));
    } finally {
      setBusy('');
    }
  };
  return (
    <Scrim>
      <Window title={first ? 'WELCOME, MINER' : 'CHANGE YOUR NAME'} sub="Pick the name other miners will see. It is only a label: it does not touch your wallet." width={420} accent={first ? COLORS.gold : undefined}>
        <TextInput
          value={v}
          onChangeText={(t) => {
            setV(t);
            setErr('');
            setPay(null);
          }}
          onSubmitEditing={() => void save()}
          placeholder="Your name"
          placeholderTextColor={COLORS.muted}
          maxLength={14}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          style={[INPUT, { width: '100%', fontSize: 20, textAlign: 'center', fontFamily: F.display }]}
        />
        <T v="label" style={{ textAlign: 'center' }}>
          Your miner
        </T>
        <View style={styles.tipRow}>
          {([['m', 'user', 'BOY'], ['f', 'girl', 'GIRL']] as const).map(([k, icon, label]) => (
            <Choice key={k} label={label} on={sex === k} onPress={() => setSex(k)} icon={<PixIcon name={icon} size={32} />} />
          ))}
        </View>
        {err ? (
          <T v="bold" style={{ color: COLORS.red, fontSize: 12, textAlign: 'center' }}>
            {err}
          </T>
        ) : null}
        {pay ? (
          <>
            <T style={{ textAlign: 'center', fontSize: 13, lineHeight: 19 }}>
              You changed your name in the last 30 days.{pay.next ? ` It is free again on ${new Date(pay.next).toLocaleDateString()}.` : ''} Change it now for {pay.lamports / 1e9} SOL?
            </T>
            <Btn kind="gold" label={busy || `PAY ${pay.lamports / 1e9} SOL & RENAME`} disabled={Boolean(busy)} onPress={() => void payAndRename()} />
          </>
        ) : (
          <Btn kind="gold" label={busy || (first ? 'ENTER THE LOBBY' : 'SAVE NAME')} disabled={Boolean(busy)} onPress={() => void save()} />
        )}
        {!first ? (
          <>
            {!pay ? (
              <T v="muted" style={{ textAlign: 'center', fontSize: 12 }}>
                Free once every 30 days. Sooner costs 0.1 SOL.
              </T>
            ) : null}
            <Btn kind="ghost" small label="Cancel" onPress={onDone} />
          </>
        ) : null}
      </Window>
    </Scrim>
  );
}

/** the island's walking stick radius, CSS px (engine/engine.ts draws it the same size) */
const STICK_R = 50;

/** "Back to lobby" on the island. Hidden while a panel has the screen. */
export function LobbyBack() {
  const insets = useSafeAreaInsets();
  const dockOpen = useGame((s) => s.dockOpen);
  const inside = useView((s) => s.focus >= 0);
  const where = useLobby((s) => s.where);
  const ch = useChrome(insets);
  const carry = useView((v) => v.carry);
  const iRiding = useIslandRides((r) => r.mine !== null);
  const iNear = useIslandRides((r) => r.near !== null);
  const brawlOn = useBrawl((b) => !b.off);
  const bottom = ch.desktop ? ch.bottom : insets.bottom + BAR_H + (PHONE_APP ? UP_BASE : 46);
  // a touch screen gets a walking stick bottom left, above the LOBBY pill (the canvas draws it)
  const touch = !ch.desktop || LANDSCAPE_APP;
  const shown = where === 'island' && !(dockOpen && !ch.desktop) && !inside;
  fx.stick = touch && shown ? { left: ch.left + 22 + STICK_R, bottom: bottom + (PHONE_APP && !ch.desktop ? 0 : 64) + STICK_R } : null;
  useEffect(() => () => void (fx.stick = null), []);
  if (!shown) return null;
  const fight = brawlOn ? <MapButton bare={PHONE_APP} instant label="HIT" kbd={ch.desktop ? 'LMB' : undefined} icon={<PixIcon name="fist" size={PHONE_APP ? 26 : 20} />} accessibilityLabel="Hit: swing your pickaxe" onPress={islandFight} /> : null;
  return (
    <>
      <View style={[styles.backWrap, styles.backRow, { left: ch.left + (LANDSCAPE_APP ? MAIN_KEY_W + 8 : 0), bottom }, PHONE_APP && !ch.desktop && { flexDirection: 'column', left: ch.left + 126 }]} pointerEvents="box-none">
        <BackPill kbd={ch.desktop && !LANDSCAPE_APP ? 'L' : undefined} bare={PHONE_APP} />
        <MapToggle bare={PHONE_APP} />
      </View>
      {ch.desktop && !LANDSCAPE_APP ? <IslandAuraBar left={RAIL_W + GUTTER} right={ch.right} bottom={bottom} /> : null}
      {PHONE_APP ? (
        <SkillPad
          zone="island"
          small
          upright={!LANDSCAPE_APP}
          right={ch.right}
          bottom={bottom + (LANDSCAPE_APP ? 14 : 0)}
          hit={brawlOn && !iRiding}
          riding={iRiding}
          onUse={(i) => skillAt(i, islandSkill)}
          onHit={islandFight}
          onJump={islandJump}
          extras={[
            ...(iRiding || iNear ? [{ key: 'ride', icon: 'cart' as const, label: iRiding ? 'GET OFF' : 'RIDE', on: iRiding, onPress: islandRide }] : []),
            ...(carry && !iRiding ? [{ key: 'grab', icon: 'pot' as const, label: carry === 'held' ? 'THROW' : 'GRAB', on: carry === 'held', onPress: islandGrab }] : []),
          ]}
        />
      ) : null}
      {ch.desktop || PHONE_APP || iRiding ? null : (
        <View style={[styles.actCol, { right: 12, bottom: bottom + 58 + 62 }]} pointerEvents="box-none">
          <TouchSkills group="island" onUse={(i) => skillAt(i, islandSkill)} />
        </View>
      )}
      {ch.desktop || PHONE_APP ? null : (
        // a narrow browser window: the action buttons sit on the right, above CAVE RUN, where a thumb rests
        <View style={[styles.actCol, { right: 12, bottom: bottom + 58 }]} pointerEvents="box-none">
          <TouchZone group="island" onPress={islandJump}>
            {() => <MapButton bare={PHONE_APP} instant label="JUMP" icon={<PixIcon name="jump" size={PHONE_APP ? 26 : 20} />} accessibilityLabel="Jump" onPress={islandJump} />}
          </TouchZone>
          {iRiding || iNear ? (
            <TouchZone group="island" onPress={islandRide}>
              {() => <MapButton bare={PHONE_APP} instant tone={iRiding ? 'gold' : 'dark'} label={iRiding ? 'GET OFF' : 'RIDE'} icon={<PixIcon name="cart" size={PHONE_APP ? 26 : 20} />} accessibilityLabel={iRiding ? 'Get off the ride' : 'Ride the scooter or cart'} onPress={islandRide} />}
            </TouchZone>
          ) : null}
          {carry && !iRiding ? (
            <TouchZone group="island" onPress={islandGrab}>
              {() => <MapButton bare={PHONE_APP} instant tone={carry === 'held' ? 'gold' : 'dark'} label={carry === 'held' ? 'THROW' : 'GRAB'} icon={<PixIcon name="pot" size={PHONE_APP ? 26 : 20} />} accessibilityLabel={carry === 'held' ? 'Throw it' : 'Pick it up'} onPress={islandGrab} />}
            </TouchZone>
          ) : null}
          {fight ? (
            <TouchZone group="island" onPress={islandFight}>
              {() => fight}
            </TouchZone>
          ) : null}
        </View>
      )}
    </>
  );
}

/** ORE Island: MAP shows the whole board (to pick spots and watch the round), FOLLOW goes back to your miner. */
function MapToggle({ bare }: { bare?: boolean }) {
  const on = useView((v) => v.mapView);
  return (
    <MapButton
      bare={bare}
      label={on ? 'FOLLOW' : 'MAP'}
      icon={<PixIcon name={on ? 'user' : 'map'} size={bare ? 26 : 20} />}
      accessibilityLabel={on ? 'Follow your miner' : 'Show the whole board'}
      onPress={() => useView.setState({ mapView: !on })}
    />
  );
}

/** The pill itself, for any screen: closes what is open and puts you back in the lobby, at the door you came out of. */
export function BackPill({ door = 'island', onBefore, kbd, bare }: { door?: DoorId; onBefore?: () => void; kbd?: string; bare?: boolean }) {
  return (
    <MapButton
      bare={bare}
      label="LOBBY"
      kbd={kbd}
      icon={<PixIcon name="back" size={bare ? 26 : 20} />}
      accessibilityLabel="Back to lobby"
      onPress={() => {
        onBefore?.();
        useLobby.getState().go('lobby', door);
      }}
    />
  );
}



const styles = StyleSheet.create({
  tipRow: { flexDirection: 'row', gap: 8, justifyContent: 'center' },
  root: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: '#2f7fc4', zIndex: 30 },
  head: { position: 'absolute', left: 0, right: 0, top: 0, paddingHorizontal: 12, gap: 8 },
  deskHead: { position: 'absolute', top: GUTTER, height: TOP_H - GUTTER, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 },
  xp: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 2 },
  xpLvl: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center' },
  deskTitle: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, height: 44 },
  titleBox: { alignItems: 'center' },
  logo: { width: 90, height: 38 },
  statusChip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingHorizontal: 10 },
  dot: { width: U * 4, height: U * 4 },
  bottom: { position: 'absolute', left: 0, right: 0, paddingHorizontal: 12, gap: 8 },
  navScrim: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(4,6,15,0.35)' },
  navCol: { position: 'absolute', left: 12, right: 12, alignItems: 'center', justifyContent: 'center' },
  nav: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' },
  navTileWrap: { flex: 1 },
  navTile: { height: 54, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, overflow: 'hidden' },
  navAccent: { position: 'absolute', left: U, top: U, bottom: U, width: U * 2 },
  navTxt: { flex: 1, paddingRight: 6, justifyContent: 'center' },
  full: { padding: 10 },
  log: { minHeight: 8, gap: 3 },
  line: { flexDirection: 'row', gap: 6, backgroundColor: 'rgba(7,13,32,0.78)', paddingHorizontal: 8, paddingVertical: 4, borderLeftWidth: U, borderColor: '#2d4282' },
  emotes: { flexDirection: 'row', alignItems: 'center', alignSelf: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 8 },
  emote: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center' },
  emoteKbd: { position: 'absolute', right: -4, bottom: -4 },
  emoteSep: { width: U, height: 30, backgroundColor: '#22356f', marginHorizontal: 2 },
  danceCard: { alignSelf: 'center', gap: 8, padding: 12, alignItems: 'center' },
  danceRow: { flexDirection: 'row', gap: 6 },
  auraHead: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'stretch' },
  auraGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'center' },
  auraKey: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, height: 50 },
  howGrid: { gap: 12, paddingVertical: 4, justifyContent: 'space-between' },
  howRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  howIcon: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center' },
  backWrap: { position: 'absolute', left: 12 },
  backRow: { flexDirection: 'row', gap: 8 },
  fightRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  actCol: { position: 'absolute', flexDirection: 'row', gap: 8 },
});

