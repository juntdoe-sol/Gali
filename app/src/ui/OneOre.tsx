/**
 * "Own at least 1 ORE" campaign checklist (game/oneOre.ts). Badge only, no reward.
 *
 *  - OneOreRow: the Quest tab's row (progress and a way to the checklist), only while the campaign is on
 *  - OneOrePopup: the checklist; opens by itself once per device when the campaign is on, and from the row
 *
 * Progress is the player's own unrefined ORE, read from their own ORE miner account (wallet.unclaimed), so it is live.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, type ReactNode } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { create } from 'zustand';
import { COLORS } from '../game/constants';
import { useNft } from '../game/nft';
import { ONE_ORE_BADGE, useOneOre } from '../game/oneOre';
import { useRewards } from '../game/rewards';
import { useGame } from '../game/store';
import { useProTutorial, useTutorial } from '../game/tutorial';
import { Bar, Btn, Frame, PixelBox, Scrim, T } from './kit';
import { PixIcon } from './PixIcon';
import { useXmasPopup } from './XmasClaim';

const SEEN_KEY = 'gali-one-ore-seen';
export const useOneOrePopup = create<{ open: boolean }>(() => ({ open: false }));
const openOneOre = () => useOneOrePopup.setState({ open: true });
const closeOneOre = () => useOneOrePopup.setState({ open: false });

/** The player's unrefined ORE now (whole ORE), or null with no wallet. */
function useMine(): number | null {
  const owner = useGame((s) => s.wallet.owner);
  const ore = useGame((s) => s.wallet.unclaimed.unrefined);
  const test = useOneOre((s) => s.testMe);
  if (test !== undefined) return test;
  return owner ? ore : null;
}
const fmt = (n: number) => (n >= 1 ? n.toFixed(2) : n.toFixed(n > 0 && n < 0.01 ? 4 : 2));

function Badge() {
  return (
    <View style={styles.badge}>
      <T v="display" style={{ fontSize: 14, lineHeight: 16, color: COLORS.bg, letterSpacing: 0.8 }}>
        {ONE_ORE_BADGE}
      </T>
    </View>
  );
}

function Step({ n, label, sub, done, children }: { n: number; label: string; sub: string; done: boolean; children?: ReactNode }) {
  return (
    <PixelBox fill={done ? 'rgba(20,241,149,0.08)' : 'rgba(9,14,34,0.9)'} hi={done ? COLORS.green : '#22356f'} lo="#04060f" style={styles.step}>
      <View style={[styles.num, done && { backgroundColor: COLORS.green }]}>
        <T v="display" style={{ fontSize: 16, lineHeight: 17, color: done ? COLORS.bg : COLORS.text }}>
          {done ? 'OK' : String(n)}
        </T>
      </View>
      <View style={{ flex: 1, gap: 4, minWidth: 0 }}>
        <T v="bold">{label}</T>
        {children}
        <T v="muted" style={{ fontSize: 12 }}>
          {sub}
        </T>
      </View>
    </PixelBox>
  );
}

function Checklist() {
  const mine = useMine();
  if (mine === null) return <T v="muted" style={{ textAlign: 'center' }}>Connect your wallet to track your ORE.</T>;
  const have = Math.min(mine, 1);
  const holding = mine >= 1;
  return (
    <View style={{ alignSelf: 'stretch', gap: 8 }}>
      <Step n={1} label="Start mining in Lite" sub="Every round you win adds unrefined ORE." done={mine > 0} />
      <Step n={2} label="Collect 1 unrefined ORE" sub={`${fmt(mine)} / 1 ORE unrefined`} done={holding}>
        <Bar pct={have * 100} colors={[COLORS.gold2, COLORS.gold]} />
      </Step>
      <Step n={3} label="Hold it: don't claim" sub={holding ? 'Your badge is on. Claiming takes it off.' : 'Unrefined ORE only. Claimed or refined ORE does not count.'} done={holding} />
    </View>
  );
}

export function OneOrePopup() {
  const open = useOneOrePopup((s) => s.open);
  const on = useOneOre((s) => s.on);
  const owner = useGame((s) => s.wallet.owner);
  const certPopup = useNft((s) => s.popup);
  const xmas = useXmasPopup((s) => s.open);
  const rewards = useRewards((s) => s.open);
  const tut = useTutorial((s) => s.step >= 0);
  const proTut = useProTutorial((s) => s.step >= 0);
  const blocked = Boolean(certPopup || xmas || rewards || tut || proTut);
  // once per device, when the campaign is on and the player has a wallet
  useEffect(() => {
    if (!on || !owner || blocked || open) return;
    let live = true;
    void AsyncStorage.getItem(SEEN_KEY).then((v) => {
      if (!live || v) return;
      void AsyncStorage.setItem(SEEN_KEY, '1');
      openOneOre();
    });
    return () => {
      live = false;
    };
  }, [on, owner, blocked, open]);
  if (!open || !on || blocked) return null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={closeOneOre}>
      <Scrim onPress={closeOneOre}>
        <Frame tone="panel" glow={COLORS.gold} style={styles.box}>
          <T v="display" style={{ fontSize: 30, lineHeight: 32, color: COLORS.gold, textAlign: 'center', letterSpacing: 1 }}>
            OWN AT LEAST 1 ORE
          </T>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <T v="muted">Hold 1 unrefined ORE and your name gets</T>
            <Badge />
          </View>
          <Checklist />
          <Btn kind="ghost" label="CLOSE" onPress={closeOneOre} />
        </Frame>
      </Scrim>
    </Modal>
  );
}

/** The Quest tab's row: only while the campaign is on. */
export function OneOreRow() {
  const on = useOneOre((s) => s.on);
  const mine = useMine();
  if (!on) return null;
  const holding = mine !== null && mine >= 1;
  return (
    <PixelBox fill={holding ? 'rgba(255,207,74,0.12)' : 'rgba(9,14,34,0.9)'} hi={holding ? COLORS.gold : '#22356f'} lo="#04060f" style={styles.row}>
      <PixIcon name="pick" size={24} />
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <T v="bold" numberOfLines={1} style={{ flexShrink: 1 }}>Own at least 1 ORE</T>
          {holding ? <Badge /> : null}
        </View>
        {mine === null ? (
          <T v="muted" numberOfLines={1} style={{ fontSize: 12 }}>Connect your wallet to track it</T>
        ) : (
          <>
            <Bar pct={Math.min(mine, 1) * 100} colors={[COLORS.gold2, COLORS.gold]} />
            <T v="muted" numberOfLines={1} style={{ fontSize: 12 }}>{`${fmt(mine)} / 1 ORE unrefined`}</T>
          </>
        )}
      </View>
      <Btn small kind="plain" label="Open" onPress={openOneOre} style={{ minWidth: 84 }} />
    </PixelBox>
  );
}

const styles = StyleSheet.create({
  box: { width: 420, maxWidth: '100%', padding: 16, gap: 12, alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 8 },
  step: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12 },
  num: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center', backgroundColor: '#22356f' },
  badge: { backgroundColor: COLORS.gold, borderColor: '#2a1400', borderWidth: 1, paddingHorizontal: 5 },
});
