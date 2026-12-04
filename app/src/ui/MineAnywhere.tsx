/**
 * Mining, from anywhere: off the island (the lobby, the cave, the arena) a small live chip shows the ORE round, the
 * time left and how you are in it. Tap it and the same round card and DEPLOY panel the island has slide in, so you
 * can deploy, claim, or start and stop a run or autopilot without walking back. LITE covers the whole board and PRO
 * picks its spots at random here; ISLAND takes you there to pick spots by hand.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { PAD_SIDE } from '../game/gamepad';
import { useEffect, type ReactNode } from 'react';
import { create } from 'zustand';
import { Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { oreLive } from '../chain/light';
import { COLORS } from '../game/constants';
import { useLobby } from '../game/lobby';
import { play } from '../game/sfx';
import { isLive, roundEndsAt, useGame } from '../game/store';
import { Dock } from './Dock';
import { MineColumn } from './Side';
import { RoundCard } from './Hud';
import { FocusRing, IconBtn, Kbd, PixelBox, T, TONE, U, useScrims } from './kit';
import { GUTTER, LANDSCAPE_APP, PHONE_APP, RAIL_W, TOP_H, useLayout } from './layout';
import { PixIcon } from './PixIcon';
import type { PixName } from './pixIcons';
import { BAR_H } from './TabBar';
import { alpha, Led, useTick } from './tech';

const isWeb = Platform.OS === 'web';
const HIDE_KEY = 'gali:mine-hidden';

/**
 * The mining panel's state, shared by every place it shows: `hidden` (the miner tucked it away; remembered on this
 * device) and `open` (the drawer is out).
 */
export const useMinePanel = create<{ hidden: boolean; open: boolean; setHidden: (v: boolean) => void; setOpen: (v: boolean) => void }>((set) => ({
  hidden: false,
  open: false,
  setHidden: (hidden) => {
    set(hidden ? { hidden, open: false } : { hidden });
    AsyncStorage.setItem(HIDE_KEY, hidden ? '1' : '0').catch(() => undefined);
  },
  setOpen: (open) => set({ open }),
}));
AsyncStorage.getItem(HIDE_KEY).then(
  (v) => {
    if (v === '1') useMinePanel.setState({ hidden: true });
  },
  () => undefined,
);

/** The tucked-away panel: a small pickaxe tab with a live light. Tap it to bring the panel back. */
export function MineTab({ style }: { style?: object }) {
  const live = useGame(isLive);
  return (
    <Pressable
      onPress={() => {
        play('select');
        useMinePanel.getState().setHidden(false);
      }}
      accessibilityRole="button"
      accessibilityLabel="Show the mining panel"
      style={style}
    >
      {(st) => (
        <PixelBox fill={(st as { hovered?: boolean }).hovered ? 'rgba(22,34,74,0.96)' : 'rgba(8,13,32,0.9)'} hi={COLORS.trim} lo="#04060f" shadow={1} style={styles.tab}>
          <PixIcon name="pick" size={20} />
          <View style={styles.row}>
            <Led color={live ? COLORS.red : COLORS.gold} blink size={3} />
            <T v="tiny" style={{ fontSize: 8, letterSpacing: 1, color: COLORS.muted }}>
              MINE
            </T>
          </View>
        </PixelBox>
      )}
    </Pressable>
  );
}

/** A small "hide" button that sits beside the chip or in the panel's header. */
export function HideBtn({ label = 'HIDE', compact = false }: { label?: string; compact?: boolean }) {
  return (
    <Pressable
      onPress={() => {
        play('deselect');
        useMinePanel.getState().setHidden(true);
      }}
      accessibilityRole="button"
      accessibilityLabel="Hide the mining panel"
    >
      {(st) => (
        <View style={[styles.hideBtn, { borderColor: (st as { hovered?: boolean }).hovered ? COLORS.muted : 'rgba(142,162,204,0.35)' }]}>
          <PixIcon name="eye" size={14} style={{ opacity: 0.8 }} />
          {compact ? null : (
            <T v="tiny" style={{ fontSize: 8, letterSpacing: 1, color: COLORS.muted }}>
              {label}
            </T>
          )}
        </View>
      )}
    </Pressable>
  );
}
const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** What the chip says about you this round. */
function useMyLine(): { text: string; color: string } {
  const run = useGame((s) => s.run);
  const pending = useGame((s) => s.pending);
  const roundId = useGame((s) => s.roundId);
  if (run) {
    const done = Math.min(run.total, Math.max(0, run.total - run.left));
    return { text: `${run.automated ? 'AUTOPILOT' : run.kind.toUpperCase()} ${done}/${run.total}`, color: COLORS.green };
  }
  if (pending && pending.roundId === roundId) {
    const spots = pending.mask.toString(2).split('1').length - 1;
    return { text: `IN · ${spots} SPOT${spots === 1 ? '' : 'S'}`, color: COLORS.teal };
  }
  return { text: 'DEPLOY', color: COLORS.muted };
}

function Chip({ onPress, open }: { onPress: () => void; open: boolean }) {
  useTick(500);
  const roundId = useGame((s) => s.roundId);
  const now = Date.now();
  const live = useGame(isLive);
  const liveClock = useGame((s) => s.liveClock);
  const liveClockError = useGame((s) => s.liveClockError);
  const phase = useGame((s) => s.phase);
  const endsAt = useGame(roundEndsAt);
  const me = useMyLine();
  const syncing = live && !liveClock;
  const idle = live && Boolean(liveClock) && phase === 'mining' && liveClock?.phase !== 'mining';
  const left = endsAt - now;
  const time = liveClockError ? 'OFFLINE' : syncing ? 'SYNC' : idle ? 'WAITING' : mmss(left);
  const hot = !syncing && !idle && left > 0 && left < 10_000;
  return (
    <Pressable
      onPress={() => {
        play('select');
        onPress();
      }}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={`ORE round ${roundId % 100000}, ${time} left. ${me.text}. Open the mining panel`}
    >
      {(st) => {
        const { hovered, pressed, focused } = st as { hovered?: boolean; pressed: boolean; focused?: boolean };
        return (
          <PixelBox
            fill={hovered || open ? 'rgba(22,34,74,0.96)' : 'rgba(8,13,32,0.92)'}
            hi={open ? COLORS.teal : COLORS.trim}
            lo="#04060f"
            shadow={1}
            style={[styles.chip, { transform: [{ translateY: pressed ? U : 0 }] }]}
          >
            <PixIcon name="pick" size={22} />
            <View style={{ gap: 1 }}>
              <View style={styles.row}>
                <Led color={live ? COLORS.red : COLORS.gold} blink size={4} />
                <T v="tiny" style={{ fontSize: 9, letterSpacing: 1, color: COLORS.muted }}>
                  {live ? 'LIVE' : 'PRACTICE'} · #{(roundId % 100000).toLocaleString()}
                </T>
              </View>
              <View style={styles.row}>
                <T v="display" style={{ fontSize: 22, lineHeight: 22, letterSpacing: 1, color: hot ? COLORS.red : COLORS.text }}>
                  {time}
                </T>
                <T v="display" numberOfLines={1} style={{ fontSize: 14, lineHeight: 15, letterSpacing: 0.6, color: me.color }}>
                  {me.text}
                </T>
              </View>
            </View>
            {isWeb && !LANDSCAPE_APP ? <Kbd k="M" /> : null}
            {focused && isWeb ? <FocusRing /> : null}
          </PixelBox>
        );
      }}
    </Pressable>
  );
}

/** The small gold key of a phone held sideways, bottom left on the map, apart from the menu: GO in the lobby, MINE on the island. */
export const MAIN_KEY_W = 52;
export function MainKey({ icon, title, teal, label, expanded, onPress }: { icon: PixName; title: string; teal?: boolean; label: string; expanded: boolean; onPress: () => void }) {
  const t = teal ? TONE.teal : TONE.gold;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ expanded }} accessibilityLabel={label} style={[styles.keyAt, { left: RAIL_W + GUTTER, bottom: GUTTER }]}>
      {(st) => {
        const down = (st as { pressed: boolean }).pressed;
        return (
          <PixelBox fill={t.fill} hi="#ffffff" lo={t.lo} edge={t.edge} shadow={down ? 0 : 2} style={[styles.key, { transform: [{ translateY: down ? U : 0 }] }]}>
            <PixIcon name={icon} size={24} />
            <T v="display" numberOfLines={1} style={{ fontSize: 13, lineHeight: 13, letterSpacing: 0.5, color: '#1c1000' }}>
              {title}
            </T>
          </PixelBox>
        );
      }}
    </Pressable>
  );
}

/**
 * ORE Island on a phone held sideways: the gold MINE key (LOBBY and MAP sit to its right), with
 * the round's time and how you are in it. It opens and closes the panel in the middle.
 */
export function MineKey() {
  useTick(500);
  const open = useMinePanel((s) => s.open);
  const live = useGame(isLive);
  const liveClock = useGame((s) => s.liveClock);
  const liveClockError = useGame((s) => s.liveClockError);
  const phase = useGame((s) => s.phase);
  const endsAt = useGame(roundEndsAt);
  const picked = useGame((s) => (s.dockTab === 'lite' && s.liteMode === 'all' ? 0 : s.selected.length));
  const running = useGame((s) => Boolean(s.run || s.pending));
  const me = useMyLine();
  const idle = live && Boolean(liveClock) && phase === 'mining' && liveClock?.phase !== 'mining';
  const time = liveClockError ? 'OFFLINE' : live && !liveClock ? 'SYNC' : idle ? 'WAITING' : mmss(endsAt - Date.now());
  const line = running ? me.text : picked > 0 ? `${picked} SPOT${picked === 1 ? '' : 'S'} PICKED` : time;
  return (
    <MainKey
      icon="pick"
      title="MINE"
      teal={running}
      expanded={open}
      label={`${open ? 'Close' : 'Open'} the mining panel. ${line}`}
      onPress={() => {
        play(open ? 'deselect' : 'select');
        useMinePanel.getState().setOpen(!open);
      }}
    />
  );
}

/** The mining panel as a pop-up in the middle of a phone held sideways. No backdrop: you can still walk and see the map. */
export function MinePop({ extra }: { extra?: ReactNode }) {
  const open = useMinePanel((s) => s.open);
  const onIsland = useLobby((s) => s.where === 'island');
  if (!open) return null;
  return (
    <View style={[styles.popAt, { left: RAIL_W + GUTTER }]} pointerEvents="box-none">
      <View style={styles.pop}>
        <MineColumn
          hint={onIsland ? 'Tap spots on the map' : 'LITE covers every spot'}
          extra={
            <>
              {extra}
              <IconBtn onPress={() => useMinePanel.getState().setOpen(false)} label="Hide the mining panel">
                <PixIcon name="eye" size={18} />
              </IconBtn>
            </>
          }
        />
      </View>
    </View>
  );
}

/** The phone app upright, off the island: exactly what ORE Island shows, the round on top and its panel on the bottom bar. */
function AwayPanel({ barH, onClose, style }: { barH: number; onClose: () => void; style?: object }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.away, style]} pointerEvents="box-none">
      <RoundCard />
      <Dock
        away={{
          bottom: insets.bottom + barH,
          onClose,
          onPick: () => {
            onClose();
            useLobby.getState().go('island');
            useGame.getState().setDockOpen(true);
          },
        }}
      />
    </View>
  );
}

/** The lobby draws it itself, under its bottom bar, so the GO button stays whole. */
export function LobbyMinePanel() {
  const guest = useGame((s) => oreLive && !s.wallet.owner);
  const { desktop } = useLayout();
  const open = useMinePanel((s) => s.open && !s.hidden);
  if (!PHONE_APP || desktop || guest || !open) return null;
  return <AwayPanel barH={BAR_H} onClose={() => useMinePanel.getState().setOpen(false)} style={{ zIndex: 0 }} />;
}

function Drawer({ onClose, deskTop, barH }: { onClose: () => void; deskTop: number; /** the bottom bar's height here (0: none) */ barH: number }) {
  const { desktop, side, h } = useLayout();
  const insets = useSafeAreaInsets();
  const toIsland = () => {
    onClose();
    useLobby.getState().go('island');
  };
  const islandBtn = (
    <Pressable onPress={toIsland} accessibilityRole="button" accessibilityLabel="Go to ORE Island to pick spots on the map">
          {(st) => (
            <View style={[styles.islandBtn, { borderColor: (st as { hovered?: boolean }).hovered ? COLORS.teal : alpha(COLORS.teal, 0.5) }]}>
              <PixIcon name="map" size={16} />
              {LANDSCAPE_APP ? null : (<T v="display" style={{ fontSize: 15, lineHeight: 16, color: COLORS.teal, letterSpacing: 1 }}>
                ISLAND
              </T>)}
            </View>
          )}
        </Pressable>
  );
  const body = (
    <>
      <View style={styles.drawHead}>
        <View style={{ flex: 1, gap: 2 }}>
          <T v="display" style={{ fontSize: 22, lineHeight: 23, color: COLORS.gold, letterSpacing: 1 }}>
            MINING
          </T>
          <T v="label" style={{ fontSize: 12 }}>
            Deploy from anywhere
          </T>
        </View>
        {islandBtn}
        <HideBtn compact />
        <IconBtn onPress={onClose} label="Close the mining panel" kbd="ESC">
          <PixIcon name="close" size={16} />
        </IconBtn>
      </View>
      <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 10, paddingBottom: 6 }} showsVerticalScrollIndicator>
        <RoundCard embedded />
        <PixelBox fill="rgba(15,23,52,0.95)" hi="#33498c" lo="#0c1430" style={{ paddingTop: 8 }}>
          <View style={styles.dockHead}>
            <T v="display" style={{ fontSize: 20, lineHeight: 22, color: COLORS.gold, letterSpacing: 1 }}>
              DEPLOY
            </T>
            <T v="label" style={{ fontSize: 11 }}>
              LITE covers every spot
            </T>
          </View>
          <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12 }}>
            <Dock embedded />
          </View>
        </PixelBox>
      </ScrollView>
    </>
  );
  if (LANDSCAPE_APP) return <MinePop extra={islandBtn} />;
  if (PHONE_APP && !desktop) return <AwayPanel barH={barH} onClose={onClose} />;
  if (desktop) {
    // the same column as ORE Island, under this screen's own top bar
    return (
      <View {...PAD_SIDE} style={[styles.deskDrawer, { width: side, right: GUTTER, top: deskTop, bottom: GUTTER }]} pointerEvents="box-none">
        <MineColumn
          hint="LITE covers every spot"
          extra={
            <>
              {islandBtn}
              <IconBtn onPress={onClose} label="Close the mining panel" kbd={LANDSCAPE_APP ? undefined : 'ESC'}>
                <PixIcon name="close" size={16} />
              </IconBtn>
            </>
          }
        />
      </View>
    );
  }
  return (
    <View style={[styles.phoneDrawer, { bottom: insets.bottom + 72, maxHeight: Math.round(h * 0.8) }]}>
      <PixelBox fill="rgba(10,16,38,0.97)" hi={COLORS.trim} lo="#04060f" shadow={2} style={styles.drawBox}>
        {body}
      </PixelBox>
    </View>
  );
}

/**
 * The chip and its drawer. `at` says where it is mounted, which decides where the chip sits: under the lobby's
 * header, or under the cave or arena's own top bar.
 */
export function MineAnywhere({ at = 'lobby' }: { at?: 'lobby' | 'cave' | 'arena' }) {
  const guest = useGame((s) => oreLive && !s.wallet.owner);
  const { desktop } = useLayout();
  const insets = useSafeAreaInsets();
  const open = useMinePanel((s) => s.open);
  const hidden = useMinePanel((s) => s.hidden);
  // on a phone, a window over the lobby (name, how to play, travel) would sit under the chip
  const covered = useScrims((s) => PHONE_APP && s.n > 0);
  // so does the chat, which opens over the same corner
  const chat = useLobby((s) => LANDSCAPE_APP && s.chatOpen);
  const setOpen = (v: boolean | ((o: boolean) => boolean)) => {
    const st = useMinePanel.getState();
    st.setOpen(typeof v === 'function' ? v(st.open) : v);
  };
  useEffect(() => {
    if (!isWeb || typeof window === 'undefined') return;
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (e.key === 'Escape' && open) {
        e.stopPropagation();
        setOpen(false);
      } else if (e.key.toLowerCase() === 'm' && !LANDSCAPE_APP) {
        const st = useMinePanel.getState();
        if (st.hidden) st.setHidden(false);
        else setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  if (guest || covered || chat) return null;
  const top = desktop ? (at === 'lobby' ? TOP_H + GUTTER : GUTTER + 56) : insets.top + (at === 'lobby' ? 108 : 64);
  const left = desktop ? (at === 'lobby' ? RAIL_W + GUTTER : GUTTER) : 12;
  return (
    <>
      {PHONE_APP && open && !hidden ? null : (
      <View style={[styles.chipWrap, { top, left }]} pointerEvents="box-none">
        {hidden ? (
          <MineTab />
        ) : (
          <View style={styles.row}>
            <Chip open={open} onPress={() => setOpen((o) => !o)} />
            {PHONE_APP && !desktop ? null : <HideBtn compact={!desktop} />}
          </View>
        )}
      </View>
      )}
      {open && !hidden && !(PHONE_APP && !desktop && at === 'lobby') ? <Drawer onClose={() => setOpen(false)} barH={0} deskTop={at === 'lobby' ? TOP_H + GUTTER : GUTTER + 56} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  keyAt: { position: 'absolute', zIndex: 16 },
  key: { alignItems: 'center', justifyContent: 'center', gap: 1, height: 52, width: MAIN_KEY_W },
  popAt: { position: 'absolute', right: GUTTER, top: GUTTER, bottom: GUTTER, zIndex: 46, alignItems: 'center', justifyContent: 'center' },
  pop: { width: 340, maxWidth: '100%', maxHeight: '100%' },
  chipWrap: { position: 'absolute', zIndex: 45 },
  tab: { alignItems: 'center', gap: 3, paddingHorizontal: 8, paddingVertical: 6 },
  hideBtn: { height: 30, paddingHorizontal: 7, flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: U, backgroundColor: 'rgba(8,13,32,0.85)' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10, paddingVertical: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  deskDrawer: { position: 'absolute', zIndex: 46, gap: 12 },
  away: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, zIndex: 46 },
  phoneDrawer: { position: 'absolute', left: 8, right: 8, zIndex: 46 },
  drawBox: { flexShrink: 1, minHeight: 0, padding: 10, gap: 8 },
  drawHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 },
  islandBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: 10, borderWidth: U, backgroundColor: alpha(COLORS.teal, 0.08) },
  dockHead: { paddingHorizontal: 14, paddingBottom: 6, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', borderBottomWidth: U, borderColor: '#22356f', marginHorizontal: U * 2 },
});
