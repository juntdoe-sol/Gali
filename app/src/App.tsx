import { useBrawl, _test } from './game/brawl';
import { useAppFonts } from './fonts';
import { NavigationBar } from 'expo-navigation-bar';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState, type ReactNode } from 'react';
import { SidePanel } from './ui/Side';
import { LANDSCAPE_APP, layoutNow, useLayout, PHONE_APP } from './ui/layout';
import { TAB_KEY } from './ui/TabBar';
import { useView } from './pixel/view';
import { BLOCKS } from './game/constants';
import { AppState, Platform, StyleSheet, View } from 'react-native';
import { MobileGate, MOBILE_BROWSER } from './ui/MobileGate';
import { TvLinkSheet } from './ui/TvLink';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS } from './game/constants';
import { oreLive } from './chain/light';
import { initAudio } from './game/sfx';
import { startSoundscape } from './game/soundscape';
import { useGame } from './game/store';
import { fetchMiner, reportMiner } from './game/ranks';
import { useName } from './game/username';
import { levelFromXp } from './game/constants';
import PixelMine from './pixel/PixelMine';
import { useWorld } from './game/world';
import { TabBar, type SheetTab } from './ui/TabBar';
import { Dock } from './ui/Dock';
import { fromPad, onPad, startGamepad } from './game/gamepad';
import { txCard } from './game/txNotice';
import { TxNotice } from './ui/TxNotice';
import { RoundCard, Toasts, TopBar } from './ui/Hud';
import { DmSheet } from './ui/Dm';
import { Busy, GearReveal, LevelUp, LiveNotice, Onboarding, ResultPop, WalletGate, WalletPicker } from './ui/Modals';
import { Sheet } from './ui/Sheet';
import { MarketWindow } from './ui/Market';
import { useMinePanel, MineAnywhere } from './ui/MineAnywhere';
import { MotherlodeAlert } from './ui/MotherlodeAlert';
import { NugsWelcome } from './ui/NugsWelcome';
import './game/referrals'; // keeps a ?ref= invite code until sign-in, then links it
import './game/nugsShop'; // a paid NUGS order not credited yet is sent again at sign-in
import './game/cardShop'; // a paid Mining Card without its code yet is asked for again at sign-in
import { GlobalHosts } from './ui/Lobby';
import { CardHosts } from './ui/MiningCards';
import { watchCardRun } from './game/cardRun';
import { Coach } from './ui/Coach';
import { CertClaimPopup } from './ui/CertClaim';
import { XmasClaimPopup } from './ui/XmasClaim';
import { RewardsPopup } from './ui/Rewards';
import { OneOrePopup } from './ui/OneOre';
import { useNft } from './game/nft';
import { loadHeldGear } from './game/nftGear';
import { useMarket } from './game/market';
import { ClaimPanel } from './ui/ClaimPanel';
import { MapHint } from './ui/MapHint';
import { MineTutorial } from './ui/MineTutorial';
import { useTut } from './game/tutTargets';
import { useTutorial } from './game/tutorial';
import { Splash } from './ui/Splash';
import { PeerCard } from './ui/World';
import { CaveScreen } from './ui/Cave';
import { ArenaScreen } from './ui/Arena';
import { BRAWLORE, BrawlOreScreen, CalloutPopup } from './ui/BrawlOre';
import { ChadChat, University } from './ui/University';
import { readFightLink, useCallout } from './game/brawl2/callout';
import { useArena } from './game/arena';
import { LobbyBack, LobbyScreen, SharedChat } from './ui/Lobby';
import { useLobby } from './game/lobby';
import { useCave } from './game/caveStore';
import { useArcade } from './game/arcade';
import { HollowSplash } from './ui/Season';
import { EmailHost } from './chain/nativeEmail';
import { appActive } from './game/appActive';
import { startOneOre } from './game/oneOre';


// lets browser tests watch the game state
// a ?fight=CODE link (a Fightclub callout) opened the game
readFightLink();
if (Platform.OS === 'web') Object.assign(globalThis, { __gali: useGame, __galiWorld: useWorld, __galiLobbyStore: useLobby, __galiCaveStore: useCave, __galiArcadeStore: useArcade, __galiBrawl: useBrawl, __galiBrawlTest: _test, __galiArenaStore: useArena, __galiMarket: useMarket, __galiNft: useNft, __galiName: useName, __galiTutorial: useTutorial, __galiCallout: useCallout, __galiTx: txCard });
// pixel art in the interface (gear icons) stays crisp when the browser scales it
if (Platform.OS === 'web' && typeof document !== 'undefined' && !document.getElementById('gali-pixel-css')) {
  const el = document.createElement('style');
  el.id = 'gali-pixel-css';
  el.textContent = '[data-pixelart], [data-pixelart] * { image-rendering: pixelated; image-rendering: crisp-edges; }';
  document.head.appendChild(el);
}

// expo-notifications stays out of the web startup bundle; loaded on first use.
let notificationsP: Promise<typeof import('expo-notifications')> | null = null;
const loadNotifications = () =>
  (notificationsP ??= import('expo-notifications').then((N) => {
    N.setNotificationHandler({
      handleNotification: async () => ({ shouldPlaySound: false, shouldSetBadge: false, shouldShowBanner: true, shouldShowList: true }),
    });
    return N;
  }));
if (Platform.OS !== 'web') void loadNotifications().catch(() => undefined);

async function scheduleDailyReminder() {
  try {
    const Notifications = await loadNotifications();
    const perm = await Notifications.requestPermissionsAsync();
    if (!perm.granted) return;
    await Notifications.cancelAllScheduledNotificationsAsync();
    await Notifications.scheduleNotificationAsync({
      content: { title: '⛏ The mine is open', body: 'A new round every minute. Keep your streak alive and mine some ORE.' },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DAILY, hour: 9, minute: 0 },
    });
  } catch {
    /* notifications unavailable */
  }
}

export default function App() {
  // a phone or tablet browser: Gali plays on a computer (or in the Android app)
  if (MOBILE_BROWSER) return <MobileGate />;
  return <Game />;
}

/** set only by the localhost __sheet preview hook */
let previewNoGate = false;

function Game() {
  const fontsLoaded = useAppFonts();
  const [sheet, setSheet] = useState<SheetTab | null>(null);
  const [, setPeek] = useState(0);
  // local preview only (localhost): window.__sheet('rounds') opens a sheet without a wallet
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !/^(localhost|127\.0\.0\.1)$/.test(window.location?.hostname ?? '')) return;
    (window as unknown as { __sheet: (t: SheetTab | null) => void }).__sheet = (t) => { previewNoGate = true; setPeek((n) => n + 1); setSheet(t); };
  }, []);
  const onboarded = useGame((s) => s.save.onboarded);
  const signedIn = useGame((s) => Boolean(s.wallet.owner));
  // the mining tutorial's last step opens Quests
  const questsAt = useTut((s) => s.questsAt);
  useEffect(() => {
    if (questsAt) setSheet('quests');
  }, [questsAt]);
  // "Own at least 1 ORE" campaign: switch and badge list
  useEffect(() => startOneOre(), []);

  useEffect(() => {
    // Web: sound files wait for the first touch (browsers won't play before one
    // anyway), so they don't compete with the island for the first download.
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const unlock = () => {
        initAudio();
        window.removeEventListener('pointerdown', unlock, true);
        window.removeEventListener('keydown', unlock, true);
      };
      window.addEventListener('pointerdown', unlock, true);
      window.addEventListener('keydown', unlock, true);
    } else initAudio();
    void useGame.getState().boot().then(() => startSoundscape());
    watchCardRun();
    // Check this wallet in on the miner ranks whenever its level, XP or points change (throttled)
    const checkIn = () => {
      const g = useGame.getState();
      const owner = g.wallet.owner;
      if (!owner) return;
      const xp = g.wallet.player ? g.wallet.player.xp + g.save.bonusXp : g.save.xp;
      const points = g.wallet.player ? g.wallet.player.points : g.save.points;
      reportMiner({ wallet: owner, name: useName.getState().name, level: levelFromXp(xp), xp, points });
    };
    // a wallet connected on a second device (web after the app, or the other way) brings its level with it
    let pulled = '';
    const pull = () => {
      const owner = useGame.getState().wallet.owner;
      if (!owner || owner === pulled) return;
      pulled = owner;
      void fetchMiner(owner).then((m) => {
        if (!m) return;
        useGame.getState().mergeProgress(m);
        // the wallet's name lives on the server (renames there are limited): use it on this device too
        if (m.name && m.name !== useName.getState().name) useName.getState().set(m.name);
      });
    };
    pull();
    const unGame = useGame.subscribe(() => {
      pull();
      checkIn();
    });
    const unName = useName.subscribe(checkIn);
    const seenId = setInterval(() => appActive() && checkIn(), 60_000);
    // the Explorer achievement: each place counts once
    const track = useGame.getState().track;
    const unWhere = useLobby.subscribe((s, p) => {
      if (s.where === 'island' && p.where !== 'island') track('visit-island');
    });
    const unCave = useCave.subscribe((s, p) => {
      if (s.open && !p.open) track('visit-cave');
    });
    const unArena = useArena.subscribe((s, p) => {
      if (s.open && !p.open) track('visit-arena');
    });
    const unGames = useArcade.subscribe((s, p) => {
      if (s.game && !p.game) track('visit-games');
    });
    const id = setInterval(() => useGame.getState().tick(), 100);
    // Back from a wallet approval or the home screen: re-read the live board and wallet at once.
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') useGame.getState().resumeLive();
    });
    return () => {
      clearInterval(id);
      clearInterval(seenId);
      unWhere();
      unCave();
      unArena();
      unGames();
      unGame();
      unName();
      sub.remove();
    };
  }, []);

  useEffect(() => {
  }, [sheet]);

  useEffect(() => {
    // the phone app asks about notifications once you are signed in, not over the start card
    if (onboarded && (!PHONE_APP || signedIn)) void scheduleDailyReminder();
  }, [onboarded, signedIn]);

  // The island draws straight away; the interface waits for its fonts.
  return (
    <SafeAreaProvider>
      <EmailHost>
      <View style={styles.root}>
        <StatusBar style="light" hidden={LANDSCAPE_APP} />
        {/* Android's back, home and recents bar: a swipe from the edge brings it back for a moment */}
        {Platform.OS === 'android' ? <NavigationBar hidden /> : null}
        <Edges>
          <PixelMine />
          {fontsLoaded ? <Ui sheet={sheet} setSheet={setSheet} /> : null}
        </Edges>
        <Splash fontsLoaded={fontsLoaded} />
      </View>
      </EmailHost>
    </SafeAreaProvider>
  );
}

/**
 * Keyboard shortcuts for a desktop browser. Letters open the pages (the rail shows each one's key),
 * C or Enter the chat, L the lobby, Esc closes whatever is on top. Inside a spot: A and D step
 * between spots and Space picks. Never a key that spends: deploying always takes a click and a
 * wallet approval. Keys typed into a text field are left alone, and so is WASD in the lobby.
 */
function useHotkeys(sheet: SheetTab | null, setSheet: (t: SheetTab | null) => void, on: boolean) {
  useEffect(() => {
    if (!on || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const byKey = Object.fromEntries(Object.entries(TAB_KEY).map(([t, k]) => [k.toLowerCase(), t])) as Record<string, SheetTab | 'chat'>;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || fromPad(e)) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      const k = e.key.toLowerCase();
      const L = useLobby.getState();
      const V = useView.getState();
      if (k === 'escape') {
        if (sheet) setSheet(null);
        else if (L.chatOpen) L.setChatOpen(false);
        else if (V.focus >= 0) V.go(-1);
        else window.dispatchEvent(new CustomEvent('gali:escape'));
        return;
      }
      // anything covering the game (a wallet prompt, a mini game) owns its own keys
      const st = useGame.getState();
      if (st.walletPicker || st.liveNotice || useCave.getState().open || useArcade.getState().game) return;
      if (k === 'enter' && !sheet) {
        L.setChatOpen(true);
        e.preventDefault();
        return;
      }
      if (k === '?' || (k === 'h' && L.where === 'island')) {
        window.dispatchEvent(new CustomEvent('gali:help'));
        return;
      }
      if (L.where === 'lobby') {
        if (k === 'g') window.dispatchEvent(new CustomEvent('gali:travel'));
        // WASD and the arrows walk you; the page letters still work
      } else if (V.focus >= 0) {
        if (k === 'a' || k === 'arrowleft') return V.go((V.focus + BLOCKS - 1) % BLOCKS);
        if (k === 'd' || k === 'arrowright') return V.go((V.focus + 1) % BLOCKS);
        if (k === ' ') {
          e.preventDefault();
          if (st.phase === 'mining' && !st.pending && !st.run) st.toggleBlock(V.focus);
          return;
        }
      } else if (k === 'l' && !sheet) {
        L.go('lobby', 'island');
        return;
      }
      const tab = byKey[k];
      if (!tab) return;
      if (tab === 'chat') {
        setSheet(null);
        L.toggleChat(layoutNow().desktop && !LANDSCAPE_APP && L.where === 'lobby');
      } else setSheet(sheet === tab ? null : tab);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [on, sheet, setSheet]);
}

/** The landscape app keeps clear of a camera cutout or rounded corner on either side. */
function Edges({ children }: { children: ReactNode }) {
  const i = useSafeAreaInsets();
  if (!LANDSCAPE_APP) return <>{children}</>;
  return <View style={{ flex: 1, marginLeft: i.left, marginRight: i.right }}>{children}</View>;
}

/** Off the island (the lobby) the round and DEPLOY panel ride along as a chip and a drawer. */
function MineOffIsland() {
  const where = useLobby((s) => s.where);
  // the cave and the arena carry their own (they open over the lobby)
  const caveOpen = useCave((s) => s.open);
  const arenaOpen = useArena((s) => s.open);
  const covered = caveOpen || arenaOpen;
  return where === 'lobby' && !covered ? <MineAnywhere at="lobby" /> : null;
}

function Ui({ sheet, setSheet }: { sheet: SheetTab | null; setSheet: (t: SheetTab | null) => void }) {
  const guest = useGame((s) => oreLive && !s.wallet.owner) && !previewNoGate;
  const owner = useGame((s) => s.wallet.owner);
  const { desktop } = useLayout();
  useHotkeys(sheet, setSheet, desktop && !guest);
  // a game controller in the computer browser (game/gamepad.ts)
  useEffect(() => {
    if (Platform.OS !== 'web' || PHONE_APP) return;
    startGamepad();
    return onPad((name) => {
      if (name) useGame.getState().toast(`${name} connected. Stick walks, A jumps, X hits, B goes back, Start opens mining.`, 'good');
      else useGame.getState().toast('Controller disconnected', 'info');
    });
  }, []);
  // a page opens over the middle of a phone held sideways, where the mining pop-up is
  useEffect(() => {
    if (LANDSCAPE_APP && sheet) useMinePanel.getState().setOpen(false);
  }, [sheet]);
  // Founding Miner status and the NFT inventory follow the connected wallet
  useEffect(() => {
    void loadHeldGear(owner ?? null);
    if (!oreLive) return;
    const t = setTimeout(() => void useNft.getState().refresh(owner), 4000);
    return () => clearTimeout(t);
  }, [owner]);
  return (
    <>
      {!guest && <>
        <TopBar onMenu={() => setSheet('me')} />
        {desktop ? <SidePanel /> : <RoundCard />}
        {desktop ? null : <Dock />}
        <TabBar active={sheet} onTab={setSheet} />
        <MapHint />
        <LobbyBack />
        <ClaimPanel />
        <PeerCard />
        <ResultPop />
        <LevelUp />
        <GearReveal />
        <SharedChat />
        <LobbyScreen sheet={sheet} onTab={setSheet} />
        {/* after the lobby, so its cards sit on top of it */}
        <Coach />
        <MineTutorial />
        <MineOffIsland />
        <HollowSplash />
        <Sheet tab={sheet} onTab={setSheet} />
        <MarketWindow />
        <CertClaimPopup />
        <XmasClaimPopup />
        <RewardsPopup />
        <OneOrePopup />
      </>}
        <Toasts />
        {PHONE_APP ? <TxNotice /> : null}
        <Busy />
        <TvLinkSheet />
        <WalletGate />
        <Onboarding />
        <WalletPicker />
        <LiveNotice />
        {!guest && <CaveScreen />}
        {BRAWLORE ? <BrawlOreScreen /> : <ArenaScreen />}
        {BRAWLORE ? <CalloutPopup /> : null}
        <ChadChat />
        <University />
        <DmSheet />
        <MotherlodeAlert />
        <NugsWelcome />
        <GlobalHosts />
        <CardHosts />
    </>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  center: { alignItems: 'center', justifyContent: 'center' },
});
