import { LANDSCAPE_APP, layoutNow, PHONE_APP } from './layout';
import { useMinePanel } from './MineAnywhere';
import { Grid, Pager, useFit } from './phone';
import { FEATURE_GALI_PROGRAM } from '../config/features';
import { useEffect, useState, type ReactNode } from 'react';
import { useTut, useTutTarget } from '../game/tutTargets';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CLUSTER, REFINING_FEE, short } from '../chain/light';
import { RedeemCardRow } from './MiningCards';
import { SkipExpensiveRow } from './SkipExpensiveRow';
import { BLOCKS, boostFor, COLORS, pointsFor } from '../game/constants';
import { watchMotion } from '../game/motion';
import { DEFAULT_SMART, fmtSol, liveReturn, maskOf, randomPick, MIN_SOL_PER_BLOCK, SMART_COUNTS } from '../game/pot';
import { isLive, isOnChain, soloOf, useGame, type DockTab, type Preset } from '../game/store';
import { fx } from '../pixel/fx';
import { play } from '../game/sfx';
import { useView } from '../pixel/view';
import { Btn, F, FocusRing, ModalCenter, PixelBox, Scrim, T, Tip, U, Window } from './kit';
import { BAR_H } from './TabBar';
import { PixIcon } from './PixIcon';
import type { PixName } from './pixIcons';
import { useLayout } from './layout';
import { openScanTv, TV_PAIR } from './TvLink';
import { loadRoundNow, type RoundNow } from '../game/aiMining';

const SHAKE_G = 2.1;
const layoutNowDesktop = () => layoutNow().desktop;
const TABS: { id: DockTab; label: string }[] = [
  { id: 'lite', label: 'LITE' },
  { id: 'pro', label: 'PRO' },
];

/** Draws a panel's controls and its deploy button apart, so the button can stay put while the controls scroll. */
type PanelFrame = (controls: ReactNode, button: ReactNode) => ReactNode;

export function Dock({ embedded, noUnclaimed, scroll, slim, away }: { /** the phone app, upright, off the island: the island's own panel, `bottom` px from the screen's edge. `onPick` takes you to the island to tap spots */ away?: { bottom: number; onClose: () => void; onPick: () => void }; embedded?: boolean; noUnclaimed?: boolean; /** a phone held sideways: `extra` beside the tabs, `after` under the controls */ slim?: { extra?: ReactNode; after?: ReactNode }; scroll?: { headStyle?: StyleProp<ViewStyle>; bodyStyle?: StyleProp<ViewStyle> } } = {}) {
  const liteRef = useTutTarget('tab-lite');
  const proRef = useTutTarget('tab-pro');
  const insets = useSafeAreaInsets();
  const tab = useGame((s) => s.dockTab);
  const run = useGame((s) => s.run);
  const setTab = useGame((s) => s.setDockTab);
  const openHere = useGame((s) => s.dockOpen);
  const setHere = useGame((s) => s.setDockOpen);
  const open = away ? true : openHere;
  const setOpen = (v: boolean) => (away ? away.onClose() : setHere(v));
  const compact = false;
  const inside = useView((s) => s.focus >= 0);
  const { height: winH } = useWindowDimensions();

  // shake the phone to Smart-pick a random set of spots
  useEffect(() => {
    let last = 0;
    return watchMotion(({ x, y, z }) => {
      const g = Math.sqrt(x * x + y * y + z * z);
      if (g > SHAKE_G && Date.now() - last > 2500) {
        last = Date.now();
        useGame.getState().shakePick();
      }
    });
  }, []);

  const barTop = away ? away.bottom : BAR_H + insets.bottom;
  // closed: the map frames itself down to the bottom bar
  useEffect(() => {
    if (!open && !embedded) fx.viewBottom = barTop + 6;
  }, [open, barTop, embedded]);
  if (!open && !embedded) return null;

  const head = (
    <View style={[styles.head, slim && { marginBottom: 0 }]}>
      <View style={styles.seg} accessibilityRole="tablist">
        {TABS.map((t) => {
          const on = tab === t.id;
          return (
            <Pressable key={t.id} ref={t.id === 'lite' ? liteRef : proRef} onPress={() => setTab(t.id)} style={styles.segBtn} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={`${t.label} mode`}>
              {(st) => {
                const { hovered, focused } = st as { hovered?: boolean; focused?: boolean };
                return (
                  <>
                    {on ? <PixelBox fill="#2e4d94" hi="#5f86d8" lo="#1b2f63" style={StyleSheet.absoluteFill} /> : hovered ? <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(255,255,255,0.05)' }]} /> : null}
                    <T v="display" style={{ fontSize: 18, lineHeight: 20, letterSpacing: 2, color: on ? COLORS.gold : hovered ? COLORS.text : COLORS.muted }}>
                      {t.label}
                    </T>
                    {run?.kind === t.id ? <View style={styles.runDot} /> : null}
                    {focused ? <FocusRing /> : null}
                  </>
                );
              }}
            </Pressable>
          );
        })}
      </View>
      {embedded ? null : (
        <Pressable onPress={() => setOpen(false)} style={styles.fold} accessibilityRole="button" accessibilityLabel="Close the mine panel">
          <PixelBox fill="rgba(8,13,32,0.9)" hi="#2d4282" lo="#04060f" style={StyleSheet.absoluteFill} />
          <T v="display" style={{ fontSize: 18, color: COLORS.gold, transform: [{ rotate: '90deg' }] }}>
            {'>'}
          </T>
        </Pressable>
      )}
    </View>
  );

  if (embedded && slim) {
    const frame: PanelFrame = (controls, button) => (
      <>
        <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 6 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator>
          {controls}
          {slim.after}
          <RedeemCardRow />
          <SkipExpensiveRow />
        </ScrollView>
        <View style={styles.slimRun}>{button}</View>
      </>
    );
    return (
      <View style={[styles.embedded, { flexShrink: 1, minHeight: 0 }]}>
        <View style={styles.slimHead}>
          <View style={{ flex: 1 }}>{head}</View>
          {slim.extra}
        </View>
        {tab === 'pro' ? <DeskPro frame={frame} /> : <DeskLite frame={frame} />}
      </View>
    );
  }
  if (embedded) {
    const body = (
      <>
        {noUnclaimed ? null : <UnclaimedRow />}
        <RedeemCardRow />
        <SkipExpensiveRow />
        {tab === 'pro' ? <DeskPro /> : <DeskLite />}
      </>
    );
    // scroll: the tabs stay put while the panel under them scrolls
    return scroll ? (
      <View style={[styles.embedded, { flexShrink: 1, minHeight: 0 }]}>
        <View style={scroll.headStyle}>
          {head}
        </View>
        <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={scroll.bodyStyle} showsVerticalScrollIndicator>
          {body}
        </ScrollView>
      </View>
    ) : (
      <View style={styles.embedded}>
        {head}
        {body}
      </View>
    );
  }

  return (
    <View
      style={[styles.dock, { bottom: barTop, paddingBottom: 10 }, inside && !away && { display: 'none' }]}
      onLayout={(e) => {
        if (!away) fx.viewBottom = e.nativeEvent.layout.height + barTop + 10;
      }}
    >
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <View style={[styles.dockFill, { top: 0, left: U, right: U, backgroundColor: '#04060f' }]} />
        <View style={[styles.dockFill, { top: U, left: 0, right: 0, backgroundColor: '#04060f' }]} />
        <View style={[styles.dockFill, { top: U, left: U, right: U, backgroundColor: 'rgba(17,27,60,0.97)' }]} />
        <View style={[styles.dockFill, { top: U, left: U, right: U, height: U, bottom: undefined, backgroundColor: COLORS.trim }]} />
        <View style={[styles.dockFill, { top: U * 2, left: U, right: U, height: U, bottom: undefined, backgroundColor: '#33498c' }]} />
      </View>
      <Pressable onPress={() => setOpen(false)} hitSlop={8} style={styles.handle} accessibilityRole="button" accessibilityLabel="Close the mine panel">
        <View style={styles.handleBar} />
      </Pressable>
      {head}
      <UnclaimedRow />
      <RedeemCardRow />
      <SkipExpensiveRow />
      {tab === 'pro' ? <ProPanel compact={compact} /> : <LitePanel compact={compact} onPick={away?.onPick} />}
    </View>
  );
}

/* ---------------- shared bits ---------------- */
const RETURN_INFO =
  "ORE keeps 1% of every spot and 10% more of spots that miss. The rest of your SOL comes back to claim. Covering all 25 spots means you always hit, so you mine every round, but you pay the 10% on the 24 spots that miss.";

const LIVE_INFO =
  "Only the gold spot mines ORE: split by SOL there, or all to one miner on a ★ solo spot, with odds equal to their share. ORE keeps 1% of every spot and 10% more of spots that miss. The rest of your SOL comes back to claim. One round in 500 also pays ORE's motherlode, split by SOL on the gold spot.";

/** Unclaimed SOL and SKR from finished rounds, each with its own Claim button. */
export function UnclaimedRow({ boxed }: { boxed?: boolean } = {}) {
  const onChain = useGame(isOnChain);
  const sol = useGame((s) => (onChain ? s.wallet.unclaimed.sol : (s.save.practiceUnclaimedSol ?? 0)));
  const unrefined = useGame((s) => (onChain ? s.wallet.unclaimed.unrefined : (s.save.practiceUnclaimedSkr ?? 0)));
  const refined = useGame((s) => (onChain ? s.wallet.unclaimed.refined : (s.save.practiceRefinedSkr ?? 0)));
  const busy = useGame((s) => s.wallet.busy);
  const claim = useGame((s) => s.claimRewards);
  const fee = useGame((s) => (onChain ? s.wallet.unclaimed.fee : (s.save.practiceUnclaimedSkr ?? 0) * REFINING_FEE));
  const holdTipOff = useGame((s) => Boolean(s.save.holdTipOff));
  const [askHold, setAskHold] = useState(false);
  // claiming unrefined ORE pays ORE's 10% to everyone still holding: say so, in a fun way, before it happens
  const claimOre = () => {
    if (unrefined > 0.0000001 && !holdTipOff) {
      play('pop');
      setAskHold(true);
    } else void claim('skr');
  };
  // nothing to claim yet: give the island the room. Any ORE at all shows: one autopilot round can mine well under 0.005
  if (sol < 0.00005 && unrefined + refined <= 0) return null;
  const body = (
    <View style={[styles.unclaimed, boxed && styles.unclaimedBoxed]} accessibilityLabel={`Unclaimed ${sol.toFixed(4)} SOL, ${Math.floor(unrefined)} unrefined ORE, ${Math.floor(refined)} refined ORE`}>
      <View style={styles.uRow}>
        <PixIcon name="gift" size={18} />
        <T v="label" style={{ color: COLORS.gold }}>
          Unclaimed
        </T>
        <Info
          text={`Finished rounds credit your SOL and the ORE you mined here${onChain ? ' (held by ORE for your wallet)' : ''}. SOL claims are free. Unrefined ORE pays ORE's own 10% fee when you claim it, and that fee is shared with everyone still holding theirs, as refined ORE you can claim with no fee. The longer you hold, the more refined ORE you collect.`}
        />
        <T v="num" numberOfLines={1} style={{ flex: 1, fontSize: 16, color: COLORS.sol, textAlign: 'right' }}>
          {fmtSol(sol)} SOL
        </T>
        <Chip label="CLAIM" on={sol > 0} disabled={!(sol > 0) || Boolean(busy)} onPress={() => void claim('sol')} />
      </View>
      <View style={styles.uRow}>
        <T v="num" numberOfLines={1} style={{ flex: 1, fontSize: 14, color: COLORS.muted }}>
          {fmtAmt(unrefined)} unrefined · +{fmtAmt(refined)} refined
          {fee > 0.00005 ? ` · fee ${fmtAmt(fee)}` : ''}
        </T>
        <T v="num" numberOfLines={1} style={{ fontSize: 16, color: COLORS.skr }}>
          {fmtAmt(unrefined - fee + refined)} ORE
        </T>
        <Chip label="CLAIM" on={unrefined + refined > 0} disabled={!(unrefined + refined > 0) || Boolean(busy)} onPress={claimOre} />
      </View>
      {askHold ? <HoldPrompt unrefined={unrefined} refined={refined} fee={fee} onKeep={() => setAskHold(false)} onClaim={() => { setAskHold(false); void claim('skr'); }} /> : null}
    </View>
  );
  if (!boxed) return body;
  // floating on its own over the map (desktop island): give it a panel of its own
  return (
    <PixelBox fill="rgba(15,23,52,0.95)" hi="#33498c" lo="#0c1430" shadow={2} style={{ padding: 8 }}>
      {body}
    </PixelBox>
  );
}

/** "Wait, miner!": ORE's refining fee explained at the moment it would be paid, with the choice to keep holding. */
function HoldPrompt({ unrefined, refined, fee, onKeep, onClaim }: { unrefined: number; refined: number; fee: number; onKeep: () => void; onClaim: () => void }) {
  const off = useGame((s) => Boolean(s.save.holdTipOff));
  const setOff = useGame((s) => s.setHoldTipOff);
  return (
    <Modal transparent visible animationType="fade" onRequestClose={onKeep}>
      <Scrim onPress={onKeep}>
        <ModalCenter>
          <Window title="WAIT, MINER!" sub="Your unrefined ORE is still earning" accent={COLORS.gold} onClose={onKeep} width={440}>
            <View style={{ alignItems: 'center', gap: 8, paddingVertical: 4 }}>
              <PixIcon name="ore" size={56} />
              <T style={{ textAlign: 'center', fontSize: 15, lineHeight: 21 }}>
                Every miner who claims unrefined ORE pays ORE's 10% refining fee. That fee is shared out to everyone still holding, as refined ORE that claims free.
              </T>
              <T v="display" style={{ textAlign: 'center', fontSize: 20, lineHeight: 22, color: COLORS.gold }}>
                Hold, and other miners' claims pay you.
              </T>
            </View>
            <View style={styles.holdRows}>
              <View style={styles.holdRow}>
                <T v="muted">Claim now, refining fee</T>
                <T v="num" style={{ fontSize: 17, color: COLORS.red }}>-{fmtAmt(fee)} ORE</T>
              </View>
              <View style={styles.holdRow}>
                <T v="muted">Refined ORE earned so far</T>
                <T v="num" style={{ fontSize: 17, color: COLORS.skr }}>+{fmtAmt(refined)} ORE</T>
              </View>
              <View style={styles.holdRow}>
                <T v="muted">Unrefined ORE you hold</T>
                <T v="num" style={{ fontSize: 17 }}>{fmtAmt(unrefined)} ORE</T>
              </View>
            </View>
            <Btn kind="gold" label="KEEP HOLDING" sub="Earn from every claim" onPress={onKeep} style={{ marginTop: 12 }} />
            <Btn kind="plain" label="CLAIM ANYWAY" sub={`Pay ${fmtAmt(fee)} ORE now`} onPress={onClaim} style={{ marginTop: 8 }} />
            <Pressable onPress={() => setOff(!off)} accessibilityRole="checkbox" accessibilityState={{ checked: off }} style={styles.holdCheck}>
              <View style={[styles.holdBox, off && { backgroundColor: COLORS.gold }]} />
              <T v="muted" style={{ fontSize: 13 }}>Don't remind me again</T>
            </Pressable>
          </Window>
        </ModalCenter>
      </Scrim>
    </Modal>
  );
}

/** Small ORE amounts keep their decimals; big practice numbers stay whole. */
const fmtAmt = (v: number) => (v >= 100 ? Math.floor(v).toLocaleString() : v.toFixed(v >= 1 ? 2 : v >= 0.01 ? 4 : 6));

/** SOL kept back in live mode for fees and ORE's miner account rent. */
const LIVE_FEE_SOL = 0.008;

function useBalance() {
  const sol = useGame((s) => s.wallet.sol + s.wallet.sessionSol);
  const practice = useGame((s) => s.save.practiceSol);
  const onChain = useGame(isOnChain);
  const live = useGame(isLive);
  // live: what a round can use, after fees
  return { onChain, live, balance: onChain ? Math.max(0, sol - (live ? LIVE_FEE_SOL : 0)) : practice };
}

function Info({ text }: { text: string }) {
  const toast = useGame((s) => s.toast);
  const { mouse } = useLayout();
  const btn = (
    <Pressable onPress={() => toast(text, 'info')} hitSlop={10} accessibilityLabel={`More info: ${text}`} style={styles.info}>
      <PixIcon name="info" size={16} style={{ opacity: 0.85 }} />
    </Pressable>
  );
  return mouse ? (
    <Tip text={text} side="top" width={280}>
      {btn}
    </Tip>
  ) : (
    btn
  );
}

function Row({ icon, label, info, right, last }: { icon: PixName; label: string; info?: string; right: ReactNode; last?: boolean }) {
  return (
    <View style={[styles.line, last && { borderBottomWidth: 0 }]}>
      <View style={styles.lineLeft}>
        <PixIcon name={icon} size={18} />
        <T v="label" style={{ color: COLORS.text }}>
          {label}
        </T>
        {info ? <Info text={info} /> : null}
      </View>
      <View style={styles.lineRight}>{right}</View>
    </View>
  );
}

function Chip({ label, on, onPress, disabled, grow }: { label: string; on?: boolean; onPress: () => void; disabled?: boolean; grow?: boolean }) {
  return (
    <Pressable onPress={() => {
      play('button');
      onPress();
    }} disabled={disabled} accessibilityRole="button" accessibilityState={{ selected: Boolean(on), disabled: Boolean(disabled) }} style={[grow && styles.chipGrow, disabled && { opacity: 0.4 }]}>
      {(st) => {
        const { hovered, pressed, focused } = st as { hovered?: boolean; pressed: boolean; focused?: boolean };
        const hot = hovered && !disabled;
        return (
          <PixelBox
            fill={on ? 'rgba(255,201,60,0.16)' : hot ? '#1a2a58' : '#0b1430'}
            hi={on ? COLORS.gold : hot ? '#4a68b8' : '#22356f'}
            lo={on ? '#7a3d06' : '#04060f'}
            edge={on ? '#2a1400' : '#04060f'}
            style={[styles.chip, { transform: [{ translateY: pressed ? U : 0 }] }]}
          >
            <T v="display" numberOfLines={1} style={{ fontSize: 16, lineHeight: 17, color: on ? COLORS.gold : hot ? COLORS.text : COLORS.muted, textAlign: 'center', letterSpacing: 0.6 }}>
              {label}
            </T>
            {focused ? <FocusRing /> : null}
          </PixelBox>
        );
      }}
    </Pressable>
  );
}

const trim = (v: number) => (v > 0 ? String(Math.floor(v * 1e4) / 1e4) : '');
/** a + b on a typed amount, without float dust (0.1 + 0.01 = 0.11, not 0.11000000000000001) */
const addTo = (cur: string, v: number) => String(Math.round(((Number(cur) || 0) + v) * 1e4) / 1e4);
const cleanAmt = (t: string) => t.replace(',', '.').replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
/** ORE charges each autopilot round its executor's network fee */
const EXEC_FEE = 0.00001;

function RunButton({ ready, label, sub, onStart }: { ready: boolean; label: string; sub?: string; onStart: () => void }) {
  const ref = useTutTarget('deploy');
  const run = useGame((s) => s.run);
  // ready to deploy: read ahead now, so the wallet pops up fast when it is pressed
  useEffect(() => {
    if (!ready) return;
    useGame.getState().prewarmDeploy();
    const id = setInterval(() => useGame.getState().prewarmDeploy(), 15_000);
    return () => clearInterval(id);
  }, [ready]);
  const stop = useGame((s) => s.stopRun);
  const busy = useGame((s) => s.wallet.busy);
  const live = useGame(isLive);
  const autopilot = useGame((s) => s.autopilot);
  // autopilot holds the player's SOL: the main button stops it and returns the balance, so it is never hidden in a row
  if (!run && live && autopilot)
    return (
      <Btn
        kind="red"
        label={busy ?? (autopilot.ai ? 'STOP BOT & WITHDRAW' : 'STOP AUTOPILOT & WITHDRAW')}
        sub={busy ? undefined : `${fmtSol(autopilot.balance)} SOL goes back to your wallet`}
        onPress={() => void useGame.getState().stopAutopilot()}
        disabled={Boolean(busy)}
        style={{ marginTop: LANDSCAPE_APP ? 0 : 10, minHeight: LANDSCAPE_APP ? 44 : 54 }}
      />
    );
  if (run)
    return (
      <Btn
        kind="red"
        label={`STOP · ${run.total - run.left}/${run.total} rounds`}
        sub={`${fmtSol(run.perRound)} SOL a round · ${run.kind.toUpperCase()}`}
        onPress={stop}
        style={{ marginTop: LANDSCAPE_APP ? 0 : 10 }}
      />
    );
  const start = () => {
    onStart();
    // a phone folds the panel away to show the dig; the desktop panel stays where it is
    if (!layoutNowDesktop()) useGame.getState().setDockOpen(false);
    if (PHONE_APP) useMinePanel.getState().setOpen(false);
  };
  return (
    <View ref={ref} collapsable={false} style={{ marginTop: LANDSCAPE_APP ? 0 : 10 }}>
      <Btn kind={ready ? 'gold' : 'plain'} label={busy ?? label} sub={sub} onPress={start} disabled={!ready || Boolean(busy)} style={{ minHeight: LANDSCAPE_APP ? 44 : 54 }} />
    </View>
  );
}

/** ORE-style big amount: type it, or build it with the +0.01 / +0.1 / +1 / MAX chips below. */
function BigAmount({ value, onChange, hint, disabled }: { value: string; onChange: (v: string) => void; hint: string; disabled?: boolean }) {
  const { balance, live, onChain } = useBalance();
  const empty = !(Number(value) > 0);
  const ref = useTutTarget('amount');
  return (
    <View ref={ref} collapsable={false} style={[styles.big, LANDSCAPE_APP && styles.bigSlim]}>
      <TextInput
        value={value}
        onChangeText={(t) => onChange(cleanAmt(t))}
        keyboardType="decimal-pad"
        placeholder="0"
        placeholderTextColor={COLORS.muted}
        editable={!disabled}
        selectTextOnFocus
        style={[styles.bigInput, LANDSCAPE_APP && styles.bigInputSlim, empty && { color: COLORS.muted }]}
        accessibilityLabel={hint}
        numberOfLines={1}
      />
      <View style={styles.bigBal} accessibilityLabel={`Wallet ${balance.toFixed(4)} SOL`}>
        <PixIcon name="sol" size={16} />
        <T v="num" style={{ fontSize: 16, color: COLORS.muted }}>
          {balance.toFixed(4)} {live || onChain ? 'SOL' : 'practice SOL'}
        </T>
      </View>
    </View>
  );
}

function QuickAdd({ onAdd, onMax, disabled }: { onAdd: (v: number) => void; onMax: () => void; disabled?: boolean }) {
  const ref = useTutTarget('quick');
  return (
    <View ref={ref} collapsable={false} style={[styles.lineRight, { marginTop: 4, marginBottom: 4 }]}>
      {[0.01, 0.1, 1].map((v) => (
        <Chip key={v} grow label={`+${v}`} onPress={() => onAdd(v)} disabled={disabled} />
      ))}
      <Chip grow label="MAX" onPress={onMax} disabled={disabled} />
    </View>
  );
}

function Stepper({ value, onMinus, onPlus, disabled, label }: { value: number; onMinus: () => void; onPlus: () => void; disabled?: boolean; label: string }) {
  return (
    <>
      <Chip label="−" onPress={onMinus} disabled={disabled} />
      <View accessible accessibilityLabel={`${value} ${label}`}>
        <T v="num" style={{ fontSize: 18, minWidth: 28, textAlign: 'center' }}>
          {value}
        </T>
      </View>
      <Chip label="+" onPress={onPlus} disabled={disabled} />
    </>
  );
}

function AutopilotRow() {
  const live = useGame(isLive);
  const autopilot = useGame((s) => s.autopilot);
  const busy = useGame((s) => s.wallet.busy);
  const [top, setTop] = useState(false);
  if (!live || !autopilot) return null;
  return (
    <>
      <Row
        icon="bot"
        label={autopilot.ai ? 'Bot on' : 'Autopilot on'}
        info={
          autopilot.ai
            ? "Your SOL sits in ORE's automation. Your bot picks the spots and plays them for you, at most your limit per spot, and can't take the SOL out. Stopping closes it and sends what is left back to your wallet."
            : "Your SOL sits in ORE's automation and is deployed round by round, even with the app closed (0.00001 SOL a round covers the network fee). Stopping closes it and sends what is left back to your wallet."
        }
        right={
          <T v="num" numberOfLines={1} style={{ fontSize: 15, color: COLORS.teal }}>
            {fmtSol(autopilot.balance)} SOL left
          </T>
        }
      />
      {/* its own full-width line, so a narrow phone never pushes it off the screen; STOP is the panel's main button */}
      {autopilot.ai || autopilot.runnable ? (
        <View style={[styles.lineRight, { marginTop: 6, marginBottom: 4 }]}>
          <Chip grow label="TOP UP" onPress={() => setTop(true)} disabled={Boolean(busy)} />
        </View>
      ) : null}
      <TopUpCard open={top} onClose={() => setTop(false)} ai={Boolean(autopilot.ai)} />
    </>
  );
}

/** Add SOL to the running autopilot or bot. It keeps running: no STOP, no new settings. */
function TopUpCard({ open, onClose, ai }: { open: boolean; onClose: () => void; ai: boolean }) {
  const { balance } = useBalance();
  const busy = useGame((s) => s.wallet.busy);
  const [amount, setAmount] = useState('');
  const amt = Number(amount) || 0;
  const ok = amt > 0 && amt <= balance + 1e-9 && !busy;
  return (
    <PopCard title={ai ? 'TOP UP YOUR BOT' : 'TOP UP AUTOPILOT'} open={open} onClose={onClose}>
      <BigAmount value={amount} onChange={setAmount} hint="SOL to add" disabled={Boolean(busy)} />
      <QuickAdd onAdd={(v) => setAmount((c) => addTo(c, v))} onMax={() => setAmount(trim(balance - 0.001))} disabled={Boolean(busy)} />
      <T v="num" style={[styles.evNote, { marginVertical: 6 }]}>
        {ai
          ? 'Adds SOL to your running bot without stopping it. With a run time set, the AI spreads the new total over the rounds left, so each bet grows.'
          : 'Adds whole rounds to your running autopilot without stopping it (the 1% Gali fee on those rounds is paid now, as at start).'}
      </T>
      <Chip
        grow
        label={!amt ? 'ENTER AMOUNT' : amt > balance + 1e-9 ? 'NOT ENOUGH SOL' : `TOP UP · ${fmtSol(amt)} SOL`}
        disabled={!ok}
        onPress={() =>
          void useGame
            .getState()
            .topUpAutopilot(amt)
            .then((done) => {
              if (done) {
                setAmount('');
                onClose();
              }
            })
        }
      />
    </PopCard>
  );
}

/* ---------------- RIGHT BAR (desktop ORE Island) LITE, like ORE: one amount, 0.01 SOL a round on all 25 spots ---------------- */

/** ORE's motherlode, gold when it is big, flashing the new ORE each time it grows. */
const LITE_PER_ROUND = 0.01;

function DeskLite({ frame }: { frame?: PanelFrame } = {}) {
  const compact = false;
  const { balance, live } = useBalance();
  const startRun = useGame((s) => s.startRun);
  const run = useGame((s) => s.run);
  const autopilot = useGame((s) => s.autopilot);
  const busy = useGame((s) => s.wallet.busy);
  const liteMode = useGame((s) => s.liteMode);
  const [amount, setAmount] = useState('');
  // LITE always covers the whole board. Clicking spots on the map (or shaking) means picking tiles: that is PRO.
  useEffect(() => {
    if (run || liteMode === 'all') return;
    const st = useGame.getState();
    const n = st.selected.length;
    if (n > 0) {
      if (liteMode === 'smart') st.editPreset({ blocks: 'smart', smartN: n });
      else st.editPreset({ blocks: 'manual' });
      useGame.setState({ liteMode: 'all', dockTab: 'pro' });
    } else useGame.setState({ liteMode: 'all' });
  }, [liteMode, run]);

  const amt = Number(amount) || 0;
  // the tutorial moves on when there is SOL in, and can empty the box between lessons
  useEffect(() => useTut.setState({ liteAmount: amt }), [amt]);
  const clearAt = useTut((s) => s.clearAt);
  useEffect(() => {
    if (clearAt) setAmount('');
  }, [clearAt]);
  const rounds = Math.floor(amt / LITE_PER_ROUND + 1e-9);
  const total = rounds * LITE_PER_ROUND;
  const need = total + (rounds > 1 ? EXEC_FEE * rounds : 0);
  const enough = need <= balance + 1e-9;
  const ready = rounds > 0 && enough && !(live && autopilot) && !busy;
  const max = () => {
    useTut.setState({ maxAt: Date.now() });
    const room = balance - 0.001 - (live ? EXEC_FEE * Math.floor(balance / LITE_PER_ROUND) : 0);
    setAmount(trim(Math.max(0, Math.floor(room / LITE_PER_ROUND + 1e-9)) * LITE_PER_ROUND));
  };
  const label = !amt
    ? 'ENTER AMOUNT'
    : !rounds
      ? `MIN ${LITE_PER_ROUND} SOL`
      : !enough
        ? 'NOT ENOUGH SOL'
        : `DEPLOY ${fmtSol(total)} SOL`;
  const lock = Boolean(run);
  const controls = (
    <>
      {compact ? null : (
        <>
          <BigAmount value={amount} onChange={setAmount} hint="SOL to mine with" disabled={lock} />
          <QuickAdd onAdd={(v) => setAmount((c) => addTo(c, v))} onMax={max} disabled={lock} />
          <Row
            icon="hourglass"
            label="Rounds"
            info={`LITE splits your SOL into ${LITE_PER_ROUND} SOL rounds on all 25 spots, so you hit the gold spot every round. More than 1 round runs on autopilot: one wallet approval, then rounds deploy by themselves. Stop any time to get the unused SOL back (the Gali fee is paid up front and not refunded).`}
            right={
              <T v="num" style={{ fontSize: 18, color: rounds ? COLORS.text : COLORS.muted }}>
                {rounds}
              </T>
            }
          />
          <Row
            icon="sol"
            label="Per round"
            last
            right={
              <T v="num" style={{ fontSize: 18, color: rounds ? COLORS.sol : COLORS.muted }}>
                {rounds ? LITE_PER_ROUND : 0} SOL
              </T>
            }
          />
          <AutopilotRow />
        </>
      )}
    </>
  );
  const button = (
      <RunButton
        ready={ready}
        label={label}
        sub={ready ? `All 25 spots · ${rounds > 1 ? `${rounds} rounds on autopilot` : 'this round'}` : undefined}
        onStart={() =>
          void startRun({
            kind: 'lite',
            perRound: LITE_PER_ROUND,
            perSpot: LITE_PER_ROUND / BLOCKS,
            blocks: 'all',
            smartN: BLOCKS,
            manualMask: (1 << BLOCKS) - 1,
            total: rounds,
          })
        }
      />
  );
  return frame ? <>{frame(controls, button)}</> : <>{controls}{button}</>;
}

/** Polls `load` every `ms` while shown. */
function usePoll<T>(load: () => Promise<T | null>, ms: number): T | null | 'loading' {
  const [v, setV] = useState<T | null | 'loading'>('loading');
  useEffect(() => {
    let on = true;
    const go = () => void load().then((x) => on && setV((old) => (x === null && old !== 'loading' && old !== null ? old : x)));
    go();
    const id = setInterval(go, ms);
    return () => {
      on = false;
      clearInterval(id);
    };
  }, []);
  return v;
}
const shortWallet = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;

/** Everyone who deployed in the round being played now, biggest first; refreshes every 5 seconds. */
export function RoundNowList({ owner }: { owner: string | null }) {
  const r = usePoll<RoundNow>(() => loadRoundNow(), 5_000);
  const fit = useFit(r && r !== 'loading' ? r.list.length : 0, 33, 58, 2);
  if (r === 'loading') return <T v="num" style={styles.evNote}>Loading…</T>;
  if (!r) return <T v="num" style={styles.evNote}>Could not read the round. Try again in a moment.</T>;
  const secs = Math.round(r.slotsLeft * 0.22);
  return (
    <View>
      <T v="num" style={[styles.evNote, { marginBottom: 6 }]}>
        Round #{r.round} · {r.miners} miners · {r.sol.toFixed(3)} SOL{r.slotsLeft > 0 ? ` · about ${secs}s left` : ' · drawing'}
      </T>
      {!r.list.length ? (
        <T v="num" style={styles.evNote}>
          Nobody has deployed yet.
        </T>
      ) : (
        (PHONE_APP ? (draw: (m: RoundNow['list'][number], i: number) => ReactNode) => <Pager items={r.list} per={fit} gap={0} render={draw} /> : (draw: (m: RoundNow['list'][number], i: number) => ReactNode) => <Grid gap={0}>{r.list.map(draw)}</Grid>)((m, i) => (
          <View key={m.wallet} style={[styles.roundNowRow, i === r.list.length - 1 && { borderBottomWidth: 0 }]}>
            <T v="num" style={{ width: 26, fontSize: 12, color: COLORS.muted }}>
              {i + 1}
            </T>
            <T v="num" numberOfLines={1} style={{ flex: 1, fontSize: 13, color: m.wallet === owner ? COLORS.gold : COLORS.text }}>
              {m.wallet === owner ? 'YOU' : m.name || shortWallet(m.wallet)}
            </T>
            <T v="num" style={{ fontSize: 12, color: COLORS.muted }}>
              {m.spots} spots · {m.perSpot.toFixed(4)}
            </T>
            <T v="num" style={{ width: 70, textAlign: 'right', fontSize: 13, color: COLORS.sol }}>
              {m.sol.toFixed(4)}
            </T>
          </View>
        ))
      )}
    </View>
  );
}

/** A card that pops up over the game. It scrolls inside if long. */
function PopCard({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const { height } = useWindowDimensions();
  if (!open) return null;
  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <Scrim onPress={onClose}>
        <ModalCenter>
          <Window title={title} accent={COLORS.gold} onClose={onClose} width={440}>
            <ScrollView style={{ maxHeight: Math.max(240, height * 0.65) }} showsVerticalScrollIndicator>
              {children}
            </ScrollView>
            <Btn kind="plain" label="CLOSE" onPress={onClose} style={{ marginTop: 10 }} />
          </Window>
        </ModalCenter>
      </Scrim>
    </Modal>
  );
}

/* ---------------- RIGHT BAR PRO, like ORE: SOL a round, how many tiles, how many rounds ---------------- */
function DeskPro({ frame }: { frame?: PanelFrame } = {}) {
  const tilesRef = useTutTarget('pro-tiles');
  const compact = false;
  const { balance, live } = useBalance();
  const presets = useGame((s) => s.save.presets);
  const idx = useGame((s) => s.save.preset);
  const selected = useGame((s) => s.selected);
  const pending = useGame((s) => s.pending);
  const run = useGame((s) => s.run);
  const autopilot = useGame((s) => s.autopilot);
  const busy = useGame((s) => s.wallet.busy);
  const { editPreset, startRun, selectAll, clearSelection } = useGame.getState();
  const p: Preset = presets[idx] ?? presets[0];

  const tiles = p.blocks === 'all' ? BLOCKS : p.blocks === 'smart' ? p.smartN : selected.length;
  // older saves kept SOL per spot: show it as SOL a round
  const perRoundStr = p.perRound ?? (p.perSpot ? trim((Number(p.perSpot) || 0) * Math.max(1, tiles)) : '');
  const per = Number(perRoundStr) || 0;
  const perSpot = tiles ? Math.floor((per / tiles) * 1e9) / 1e9 : 0;
  const rounds = p.rounds;
  const lock = Boolean(run);
  // ALL and random tiles show on the map as soon as PRO opens
  useEffect(() => {
    if (run || pending) return;
    if (p.blocks === 'all' && selected.length !== BLOCKS) selectAll();
    else if (p.blocks === 'smart' && selected.length !== p.smartN) useGame.setState({ selected: randomPick(p.smartN) });
  }, [p.blocks, p.smartN, selected.length, run, pending, selectAll]);

  const setPer = (v: string) => editPreset({ perRound: v });
  const setTiles = (n: number) => {
    const t = Math.max(0, Math.min(BLOCKS, n));
    if (t === BLOCKS) {
      editPreset({ blocks: 'all', smartN: BLOCKS });
      selectAll();
    } else if (t === 0) {
      editPreset({ blocks: 'manual' });
      clearSelection();
    } else {
      // n tiles at random; tap spots on the map to choose them yourself
      editPreset({ blocks: 'smart', smartN: t });
      useGame.setState({ selected: randomPick(t) });
    }
  };
  const max = () => {
    const room = (balance - 0.001 - (live && rounds > 1 ? EXEC_FEE * rounds : 0)) / Math.max(1, rounds);
    setPer(trim(Math.max(0, room)));
  };

  const need = per * rounds + (live && rounds > 1 ? EXEC_FEE * rounds : 0);
  const enough = need <= balance + 1e-9;
  const ready = tiles > 0 && per > 0 && perSpot >= MIN_SOL_PER_BLOCK && enough && !pending && !(live && autopilot) && !busy;
  const label = !per
    ? 'ENTER AMOUNT'
    : !tiles
      ? 'PICK TILES'
      : perSpot < MIN_SOL_PER_BLOCK
        ? `MIN ${trim(MIN_SOL_PER_BLOCK * tiles)} SOL A ROUND`
        : !enough
          ? 'NOT ENOUGH SOL'
          : pending
            ? 'WAIT FOR THIS ROUND'
            : `DEPLOY ${fmtSol(per * rounds)} SOL`;
  const solo = useGame((s) => soloOf(s, s.roundId));
  const picked = p.blocks === 'all' ? [...Array(BLOCKS).keys()] : selected;
  const soloCount = picked.filter((i) => solo & (1 << i)).length;

  const controls = (
    <>
      {compact ? null : (
        <>
          <BigAmount value={perRoundStr} onChange={setPer} hint="SOL a round" disabled={lock} />
          <QuickAdd onAdd={(v) => setPer(addTo(perRoundStr, v))} onMax={max} disabled={lock} />
          <View ref={tilesRef} collapsable={false}>
          <Row
            icon="grid"
            label="Tiles"
            info={`${LIVE_INFO} The SOL a round is split evenly over your tiles. − and + pick tiles at random (new ones every round); tap spots on the map to choose them yourself.`}
            right={
              <>
                <Chip label="ALL" on={p.blocks === 'all'} onPress={() => setTiles(BLOCKS)} disabled={lock} />
                <Stepper value={tiles} label="tiles" onMinus={() => setTiles(tiles - 1)} onPlus={() => setTiles(tiles + 1)} disabled={lock} />
              </>
            }
          />
          </View>
          <Row
            icon="hourglass"
            label="Rounds"
            info={live ? `1 = this round only (you approve in your wallet). More = autopilot: one wallet approval funds ORE's automation for every round, then rounds deploy with no pop-up. Stop it any time to get the unused SOL back (the Gali fee is paid up front and not refunded).` : '1 = this round only. More = autopilot repeats the same setup each round.'}
            right={<Stepper value={rounds} label="rounds" onMinus={() => editPreset({ rounds: Math.max(1, rounds - 1) })} onPlus={() => editPreset({ rounds: Math.min(100, rounds + 1) })} disabled={lock} />}
          />
          <Row
            icon="sol"
            label="Per round"
            last
            right={
              <T v="num" style={{ fontSize: 18, color: per ? COLORS.sol : COLORS.muted }}>
                {per ? fmtSol(per) : 0} SOL
              </T>
            }
          />
          <AutopilotRow />
        </>
      )}
    </>
  );
  const button = (
      <RunButton
        ready={ready}
        label={label}
        sub={
          ready
            ? `${fmtSol(perSpot, 5)} SOL × ${tiles} tile${tiles > 1 ? 's' : ''} · ${Math.round((tiles / BLOCKS) * 100)}% odds${soloCount ? ` · ${soloCount} ★` : ''}${rounds > 1 ? ` · ${rounds} rounds` : ''}`
            : undefined
        }
        onStart={() =>
          void startRun({
            kind: 'pro',
            perRound: per,
            perSpot,
            blocks: p.blocks,
            smartN: p.smartN,
            manualMask: maskOf(selected),
            total: rounds,
          })
        }
      />
  );
  return frame ? <>{frame(controls, button)}</> : <>{controls}{button}</>;
}


/* ---------------- phone / APK panels (unchanged) ---------------- */
function BalanceRow({ onHalf, onAll }: { onHalf?: () => void; onAll?: () => void }) {
  const { balance, onChain, live } = useBalance();
  const refill = useGame((s) => s.refillPractice);
  const airdrop = useGame((s) => s.airdrop);
  return (
    <View style={[styles.lineRight, { justifyContent: 'space-between', marginTop: 10 }]}>
      <View style={styles.lineLeft}>
        <PixIcon name="wallet" size={18} />
        <T v="display" style={{ fontSize: 18 }}>
          {balance.toFixed(4)}
        </T>
        <T v="muted">{live ? 'SOL · mainnet' : onChain ? 'SOL' : 'practice SOL'}</T>
        {!onChain ? <Chip label="Refill" onPress={refill} /> : CLUSTER === 'devnet' ? <Chip label="+1 devnet" onPress={airdrop} /> : null}
      </View>
      {onHalf && onAll ? (
        <View style={styles.lineRight}>
          <Chip label="Half" onPress={onHalf} />
          <Chip label="All" onPress={onAll} />
        </View>
      ) : null}
    </View>
  );
}

function AmountBox({ value, onChange, hint, suffix }: { value: string; onChange: (v: string) => void; hint: string; suffix?: string }) {
  return (
    <PixelBox fill="#050817" hi="#02040c" lo="#22356f" edge="#04060f" style={styles.amount}>
      <View style={styles.token}>
        <PixIcon name="sol" size={22} />
        <T v="display" style={{ fontSize: 20 }}>
          SOL
        </T>
      </View>
      <View style={styles.inputWrap}>
        <TextInput
          value={value}
          onChangeText={(t) => onChange(t.replace(',', '.').replace(/[^0-9.]/g, ''))}
          keyboardType="decimal-pad"
          placeholder="0"
          placeholderTextColor={COLORS.line}
          style={styles.input}
          accessibilityLabel={hint}
          numberOfLines={1}
        />
      </View>
      {suffix ? (
        <T v="display" style={{ marginLeft: 8, fontSize: 15, color: COLORS.muted }}>
          {suffix}
        </T>
      ) : null}
    </PixelBox>
  );
}

const RESERVE = 0.01; // leave room for fees and rent

/** 4 / 8 / 15 / 20: tapping a count, even the one already on, rolls a fresh random set. */
function SmartCounts({ value, onPick, disabled }: { value: number; onPick: (n: number) => void; disabled: boolean }) {
  return (
    <View style={[styles.lineRight, { marginTop: 6 }]}>
      {SMART_COUNTS.map((c) => (
        <Chip key={c} grow label={`${c}`} on={value === c} onPress={() => onPick(c)} disabled={disabled} />
      ))}
    </View>
  );
}

/* LITE: one round; All 25, Smart (random) or spots tapped on the map */
function LitePanel({ compact, onPick }: { compact: boolean; onPick?: () => void }) {
  const { balance, live } = useBalance();
  const startRun = useGame((s) => s.startRun);
  const mode = useGame((s) => s.liteMode);
  const smartN = useGame((s) => s.liteSmart);
  const selected = useGame((s) => s.selected);
  const { setLiteSmart, setLiteMode } = useGame.getState();
  const run = useGame((s) => s.run);
  const [perSpot, setPerSpot] = useState('0.0004');
  const spot = Number(perSpot) || 0;
  const n = mode === 'all' ? BLOCKS : selected.length;
  const per = spot * n; // SOL this round
  const perBlockOk = spot >= MIN_SOL_PER_BLOCK;
  const enough = per <= balance + 1e-9;
  const ready = n > 0 && per > 0 && perBlockOk && enough;
  const mask = mode === 'all' ? (1 << BLOCKS) - 1 : maskOf(selected);
  const label = !n
    ? 'TAP SPOTS ON THE MAP'
    : !per
      ? 'ENTER AMOUNT'
      : !perBlockOk
        ? `MIN ${MIN_SOL_PER_BLOCK} SOL PER SPOT`
        : !enough
          ? 'NOT ENOUGH SOL'
          : `MINE THIS ROUND · ${fmtSol(per)} SOL`;
  const back = n && spot > 0 ? liveReturn(n, spot) : null;
  const hint =
    mode === 'pick' && !n
      ? 'Tap spots on the map to pick them'
      : back
        ? n === BLOCKS
          ? `Always on the gold spot · ${fmtSol(back.strike)} SOL back + ORE`
          : `Strike: ${fmtSol(back.strike)} SOL back + ORE · miss: ${fmtSol(back.miss)} back`
        : mode === 'all'
            ? 'All 25: always on the gold spot'
            : '';
  return (
    <>
      {compact ? null : (
        <>
          <BalanceRow />
          <AmountBox value={perSpot} onChange={setPerSpot} hint="SOL per spot" suffix="per spot" />
          <Row
            icon="grid"
            label="Spots"
            last
            right={
              <T v="num" style={{ fontSize: 18, color: n ? COLORS.text : COLORS.muted }}>
                {n} selected
              </T>
            }
          />
          <View style={[styles.lineRight, { marginTop: 4 }]}>
            <Chip grow label="All 25" on={mode === 'all'} onPress={() => setLiteMode('all')} disabled={Boolean(run)} />
            <Chip grow label="Smart" on={mode === 'smart'} onPress={() => setLiteMode('smart')} disabled={Boolean(run)} />
            <Chip grow label="Pick" on={mode === 'pick'} onPress={() => { setLiteMode('pick'); onPick?.(); }} disabled={Boolean(run)} />
          </View>
          {mode === 'smart' ? <SmartCounts value={smartN} onPick={setLiteSmart} disabled={Boolean(run)} /> : null}
          <T v="muted" style={{ fontSize: 12, textAlign: 'center', marginTop: 10 }}>
            {hint}
          </T>
        </>
      )}
      <RunButton
        ready={ready}
        label={label}
        sub={ready ? `${fmtSol(spot, 5)} SOL × ${n} spots` : undefined}
        onStart={() =>
          void startRun({ kind: 'lite', perRound: per, perSpot: spot, blocks: mode === 'all' ? 'all' : 'manual', smartN: n, manualMask: mode === 'all' ? 0 : mask, total: 1 })
        }
      />
    </>
  );
}

/* PRO: presets, block picking, manual rounds */
function ProPanel({ compact }: { compact: boolean }) {
  const staked = useGame((s) => s.wallet.player?.stakedSkr ?? 0);
  const { balance, live } = useBalance();
  const presets = useGame((s) => s.save.presets);
  const idx = useGame((s) => s.save.preset);
  const selected = useGame((s) => s.selected);
  const pending = useGame((s) => s.pending);
  const run = useGame((s) => s.run);
  const autopilot = useGame((s) => s.autopilot);
  const busy = useGame((s) => s.wallet.busy);
  const { choosePreset, editPreset, startRun, selectAll, clearSelection } = useGame.getState();
  const p: Preset = presets[idx] ?? presets[0];
  // amount per spot, like other mining boards; older presets stored SOL per round
  const perSpotStr = p.perSpot ?? '0.001';
  const perSpotIn = Number(perSpotStr) || 0;

  const pickSmart = (count?: number) => {
    const n = count ?? ((SMART_COUNTS as readonly number[]).includes(p.smartN) ? p.smartN : DEFAULT_SMART);
    editPreset({ blocks: 'smart', smartN: n });
    useGame.setState({ selected: randomPick(n) });
  };
  const pickAll = () => {
    editPreset({ blocks: 'all', smartN: BLOCKS });
    selectAll();
  };

  const blocks = p.blocks === 'all' ? BLOCKS : p.blocks === 'smart' ? p.smartN : selected.length;
  const perBlock = blocks ? perSpotIn : 0;
  const per = perBlock * blocks; // SOL a round
  // live autopilot runs from an ORE automation: one approval funds it, rounds then need no pop-up
  const rounds = p.rounds;
  const need = per * rounds;
  const enough = need <= balance + 1e-9;
  const ready = blocks > 0 && per > 0 && perBlock >= MIN_SOL_PER_BLOCK && enough && !pending && !(live && autopilot) && !busy;
  const label = !blocks
    ? 'NO CLAIMS SELECTED'
    : !per
      ? 'ENTER AMOUNT'
      : perBlock < MIN_SOL_PER_BLOCK
        ? `MIN ${MIN_SOL_PER_BLOCK} SOL PER SPOT`
        : !enough
          ? 'NOT ENOUGH SOL'
          : pending
            ? 'WAIT FOR THIS ROUND'
            : `DEPLOY ${fmtSol(per)} SOL${rounds > 1 ? ` × ${rounds}` : ''}`;
  const solo = useGame((s) => soloOf(s, s.roundId));
  const picked = p.blocks === 'manual' || p.blocks === 'smart' ? selected : [...Array(BLOCKS).keys()];
  const soloCount = picked.filter((i) => solo & (1 << i)).length;

  return (
    <>
      {compact ? null : (
        <>
          <Row icon="bookmark" label="Presets" info="Four saved setups. Changes save to the selected preset." right={null} />
          <View style={[styles.lineRight, { marginTop: 2 }]}>
            {[0, 1, 2, 3].map((i) => (
              <Chip key={i} grow label={`Preset ${i + 1}`} on={i === idx} onPress={() => choosePreset(i)} disabled={Boolean(run)} />
            ))}
          </View>
          <BalanceRow
            onHalf={() => editPreset({ perSpot: trim((balance - RESERVE) / 2 / Math.max(1, rounds) / Math.max(1, blocks)) })}
            onAll={() => editPreset({ perSpot: trim((balance - RESERVE) / Math.max(1, rounds) / Math.max(1, blocks)) })}
          />
          <AmountBox value={perSpotStr} onChange={(v) => editPreset({ perSpot: v })} hint="SOL per spot" suffix="per spot" />
          <Row
            icon="grid"
            label="Spots"
            info="Tap spots on the map to pick them, take All 25, or Smart: 4, 8, 15 or 20 spots at random. Tap a count again for a new set; autopilot rolls new spots every round."
            right={
              <>
                <T v="num" style={{ fontSize: 18, color: blocks ? COLORS.text : COLORS.muted, marginRight: 4 }}>
                  {blocks}
                </T>
                <Chip label="All" on={p.blocks === 'all'} onPress={pickAll} disabled={Boolean(run)} />
                <Chip label="Smart" on={p.blocks === 'smart'} onPress={() => pickSmart()} disabled={Boolean(run)} />
                {selected.length && p.blocks === 'manual' ? <Chip label="Clear" onPress={clearSelection} disabled={Boolean(run)} /> : null}
              </>
            }
          />
          {p.blocks === 'smart' ? <SmartCounts value={p.smartN} onPick={(c) => pickSmart(c)} disabled={Boolean(run)} /> : null}
          <>
          <Row
            icon="hourglass"
            label="Rounds"
            info={live ? `1 = this round only (you approve in your wallet). More = autopilot: one wallet approval funds ORE's automation with SOL for every round, then rounds deploy with no pop-up while the app stays open. Smart re-picks every round. Stop it any time to get the unused SOL back (the Gali fee is paid up front and not refunded).` : '1 = this round only. More = autopilot repeats the same setup each round (Smart re-picks every round).'}
            right={
              <>
                <View style={[styles.tag, p.rounds > 1 && { borderColor: COLORS.teal }]}>
                  <T v="display" style={{ fontSize: 14, lineHeight: 15, letterSpacing: 1, color: p.rounds > 1 ? COLORS.teal : COLORS.muted }}>
                    {p.rounds > 1 ? 'AUTO' : 'MANUAL'}
                  </T>
                </View>
                <Chip label="−" onPress={() => editPreset({ rounds: Math.max(1, p.rounds - 1) })} disabled={Boolean(run)} />
                <T v="num" style={{ fontSize: 18, minWidth: 22, textAlign: 'center' }}>
                  {p.rounds}
                </T>
                <Chip label="+" onPress={() => editPreset({ rounds: Math.min(100, p.rounds + 1) })} disabled={Boolean(run)} />
              </>
            }
          />
          </>
          <AutopilotRow />
          {TV_PAIR && live && !autopilot ? (
            <Row
              icon="bot"
              label="Play on a TV"
              info="Gali: ORE Island on Android TV shows a QR when you press START MINING. Scan it with your camera, or tap SCAN TV and type its code, then approve one all-spots autopilot. The TV presses deploy and shows your strikes; your SOL stays in ORE's autopilot."
              right={<Chip label="SCAN TV" onPress={openScanTv} disabled={Boolean(busy)} />}
            />
          ) : null}
          <Row
            icon="trophy"
            label="If it strikes"
            info={live ? LIVE_INFO : `Only the gold spot mines ORE. The ORE is split by SOL there, unless it is one of this round's 10 solo spots (★ on the map): then one miner takes it all, with odds equal to their share. A 1-in-500 motherlode pays the whole SKR Motherlode Pool on top, split by SOL on the gold spot, plus 10,000 points. Points: 40 x 25 / spots covered. ${RETURN_INFO}`}
            last
            right={
              <T v="num" style={{ fontSize: 16, color: COLORS.gold }}>
                {!blocks ? '—' : live ? `${FEATURE_GALI_PROGRAM ? `+${pointsFor(blocks, false, 10_000)} pts · ` : ''}${Math.round((blocks / BLOCKS) * 100)}% odds · ${soloCount} ★` : `+${pointsFor(blocks, false, boostFor(staked))} pts · ${Math.round((blocks / BLOCKS) * 100)}% odds · ${soloCount} ★`}
              </T>
            }
          />
        </>
      )}
      <RunButton
        ready={ready}
        label={label}
        sub={
          ready
            ? `${fmtSol(perBlock, 5)} SOL × ${blocks} spot${blocks > 1 ? 's' : ''} · ${
`strike: ${fmtSol(liveReturn(blocks, perBlock).strike)} SOL back + ORE`
              }`
            : undefined
        }
        onStart={() =>
          void startRun({
            kind: 'pro',
            perRound: per,
            perSpot: perBlock,
            blocks: p.blocks,
            smartN: p.smartN,
            manualMask: maskOf(selected),
            total: rounds,
          })
        }
      />
    </>
  );
}

// browsers draw a focus box around inputs; the field frame already shows focus
const WEB_NO_OUTLINE = (Platform.OS === 'web' ? { outlineStyle: 'none' } : {}) as object;

const styles = StyleSheet.create({
  dock: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 12,
    paddingTop: 16,
  },
  dockFill: { position: 'absolute', bottom: 0 },
  embedded: { gap: 0 },
  handle: { position: 'absolute', top: 5, alignSelf: 'center', paddingHorizontal: 24, paddingVertical: 2 },
  handleBar: { width: 36, height: U * 2, backgroundColor: '#3a5290' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  seg: { flex: 1, flexDirection: 'row', backgroundColor: '#04060f', padding: U, gap: U },
  segBtn: { flex: 1, alignItems: 'center', paddingVertical: 7, flexDirection: 'row', justifyContent: 'center', gap: 6 },
  runDot: { width: U * 3, height: U * 3, backgroundColor: COLORS.teal },
  fold: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', gap: 6, justifyContent: 'space-between' },
  line: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 7, borderBottomWidth: U, borderColor: 'rgba(34,53,111,0.6)', borderStyle: 'dashed', minHeight: 44, ...(LANDSCAPE_APP ? { minHeight: 38, paddingVertical: 3 } : {}) },
  lineLeft: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  evNote: { fontSize: 14, lineHeight: 16, color: COLORS.muted, marginTop: -2 },
  lineRight: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, minWidth: 0 },
  botPanel: { paddingHorizontal: 12, paddingTop: 10, paddingBottom: 12, gap: 8 },
  botStrip: { flexDirection: 'row', gap: 8 },
  roundNowRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, borderBottomWidth: U, borderColor: 'rgba(34,53,111,0.6)', borderStyle: 'dashed' },
  rulesLine: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, paddingHorizontal: 8, backgroundColor: 'rgba(4,6,15,0.55)', borderWidth: U, borderColor: 'rgba(34,53,111,0.8)' },
  botCell: { flex: 1, minWidth: 0, paddingVertical: 6, paddingHorizontal: 8, gap: 1, backgroundColor: 'rgba(4,6,15,0.55)', borderWidth: U, borderColor: 'rgba(34,53,111,0.8)' },
  aiSpot: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, height: 34, width: 120 },
  aiSpotInput: { position: 'relative', width: 64, height: 30, textAlign: 'right', color: COLORS.gold, fontFamily: F.display, fontSize: 18, paddingVertical: 0, paddingHorizontal: 0, ...WEB_NO_OUTLINE },
  aiComment: { minHeight: 56, paddingHorizontal: 10, paddingVertical: 6 },
  aiCommentInput: { position: 'relative', minHeight: 44, color: COLORS.text, fontFamily: F.body, fontSize: 15, textAlignVertical: 'top', paddingVertical: 0, paddingHorizontal: 0, ...WEB_NO_OUTLINE },
  aiLog: { gap: 3, paddingVertical: 8, borderBottomWidth: U, borderColor: 'rgba(34,53,111,0.6)', borderStyle: 'dashed' },
  info: { width: 18, height: 18, alignItems: 'center', justifyContent: 'center' },
  chip: { paddingHorizontal: 10, paddingVertical: 6, minHeight: 32, justifyContent: 'center' },
  chipGrow: { flex: 1, minWidth: 0 },
  amount: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    height: 56,
    marginTop: 8,
    overflow: 'hidden',
  },
  token: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingRight: 12, borderRightWidth: U, borderColor: '#22356f', flexShrink: 0, height: 30 },
  inputWrap: { flex: 1, minWidth: 0, marginLeft: 10 },
  input: { width: '100%', minWidth: 0, textAlign: 'right', color: COLORS.gold, fontFamily: F.display, fontSize: 28, paddingVertical: 0, paddingHorizontal: 0, ...WEB_NO_OUTLINE },
  uRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  unclaimedBoxed: { marginBottom: 0 },
  unclaimed: {
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginBottom: 8,
    borderWidth: U,
    borderColor: 'rgba(255,207,74,0.45)',
    borderStyle: 'dashed',
    backgroundColor: 'rgba(4,8,22,0.6)',
  },
  tag: { borderWidth: U, borderColor: '#22356f', paddingHorizontal: 6, paddingVertical: 1 },
  holdRows: { marginTop: 10, gap: 4 },
  holdRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 6, paddingHorizontal: 10, backgroundColor: 'rgba(4,6,15,0.55)' },
  holdCheck: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'center', marginTop: 10, paddingVertical: 4 },
  holdBox: { width: 14, height: 14, borderWidth: U, borderColor: COLORS.gold },
  big: { alignItems: 'center', paddingTop: 0, paddingBottom: 2 },
  bigInput: { width: '100%', textAlign: 'center', color: COLORS.gold, fontFamily: F.display, fontSize: 48, lineHeight: 52, paddingVertical: 0, paddingHorizontal: 0, ...WEB_NO_OUTLINE },
  bigSlim: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  bigInputSlim: { width: undefined, flex: 1, minWidth: 0, textAlign: 'left', fontSize: 32, lineHeight: 36, height: 40 },
  slimHead: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingBottom: 4 },
  slimRun: { paddingHorizontal: 12, paddingTop: 6, paddingBottom: 10, borderTopWidth: U, borderColor: '#22356f' },
  bigBal: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
});
