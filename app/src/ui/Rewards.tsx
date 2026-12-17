/**
 * Daily / weekly / monthly NUGS rewards (game/rewards.ts). The popup opens by itself once a UTC day when something
 * is claimable (never over a tutorial, the Founding Miner popup or the Santa Hat popup), and from the Quest tab
 * (RewardsRow). The server decides every amount; this only shows them.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { COLORS } from '../game/constants';
import { useNft } from '../game/nft';
import { claimable, claimReward, closeRewards, DAY_NUGS, openRewards, useRewards } from '../game/rewards';
import { useProTutorial, useTutorial } from '../game/tutorial';
import { PixIcon } from './PixIcon';
import { Bar, Btn, Frame, PixelBox, Scrim, T } from './kit';
import { useXmasPopup } from './XmasClaim';

const SEEN_KEY = 'gali-rewards-seen';
const fmt = (n: number) => n.toLocaleString('en-US');
/** `ends` is the first day of the next period: show the last day of this one. */
const lastDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86_400_000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** The 7-day streak: done days dim, today's tile is the gold one, day 7 carries the gift. */
function StreakTrack({ step, claimed }: { step: number; claimed: boolean }) {
  return (
    <View style={styles.track}>
      {DAY_NUGS.map((n, i) => {
        const d = i + 1;
        const done = d < step || (d === step && claimed);
        const now = d === step && !claimed;
        const big = d === 7;
        return (
          <PixelBox
            key={d}
            fill={now ? 'rgba(255,207,74,0.18)' : 'rgba(9,14,34,0.9)'}
            hi={now ? COLORS.gold : done ? COLORS.green : '#22356f'}
            lo="#04060f"
            style={[styles.tile, big && styles.tileBig, done && { opacity: 0.55 }]}
          >
            <T v="tiny" style={{ color: now ? COLORS.gold : COLORS.muted }}>{`DAY ${d}`}</T>
            <PixIcon name={big ? 'gift' : 'nugs'} size={big ? 28 : 20} />
            <T v="display" style={{ fontSize: 16, lineHeight: 17, color: done ? COLORS.green : now ? COLORS.gold : COLORS.text }}>
              {done ? 'GOT' : fmt(n)}
            </T>
          </PixelBox>
        );
      })}
    </View>
  );
}

/** Weekly or monthly goal: progress in daily claims, and its claim button once reached. */
function GoalRow({ kind, label, g }: { kind: 'week' | 'month'; label: string; g: { have: number; need: number; nugs: number; claimed: boolean; ends: string } }) {
  const busy = useRewards((s) => s.busy);
  const ready = g.have >= g.need && !g.claimed;
  return (
    <PixelBox fill="rgba(9,14,34,0.9)" hi={ready ? COLORS.gold : '#22356f'} lo="#04060f" style={[styles.goal, g.claimed && { opacity: 0.55 }]}>
      <View style={{ flex: 1, gap: 4 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <T v="bold">{label}</T>
          <T v="muted" style={{ fontSize: 12 }}>{g.claimed ? 'Claimed' : `Ends ${lastDay(g.ends)} UTC`}</T>
        </View>
        <Bar pct={(Math.min(g.have, g.need) / g.need) * 100} colors={[COLORS.gold2, COLORS.gold]} />
        <T v="muted" style={{ fontSize: 12 }}>{`${Math.min(g.have, g.need)}/${g.need} daily rewards claimed`}</T>
      </View>
      {ready ? (
        <Btn small kind="gold" label={busy === kind ? '...' : `+${fmt(g.nugs)}`} disabled={!!busy} onPress={() => void claimReward(kind)} style={{ minWidth: 72 }} />
      ) : (
        <View style={styles.goalPrize}>
          <PixIcon name="nugs" size={16} />
          <T v="display" style={{ fontSize: 16, lineHeight: 17, color: g.claimed ? COLORS.green : COLORS.gold }}>{fmt(g.nugs)}</T>
        </View>
      )}
    </PixelBox>
  );
}

function Body() {
  const { st, busy, error, got } = useRewards();
  if (!st)
    return error ? (
      <T v="bold" style={{ textAlign: 'center', color: COLORS.red }}>{error}</T>
    ) : (
      <T v="muted" style={{ textAlign: 'center' }}>Loading your rewards...</T>
    );
  if (st.bot) return <T v="muted" style={{ textAlign: 'center' }}>Rewards are for players.</T>;
  return (
    <>
      <T v="muted" style={{ textAlign: 'center' }}>
        {`Day ${st.day.step} of 7. Claim every UTC day to keep the streak; miss one and it starts at day 1.`}
      </T>
      <StreakTrack step={st.day.step} claimed={st.day.claimed} />
      <Btn
        kind={st.day.claimed ? 'plain' : 'gold'}
        label={st.day.claimed ? 'NEXT REWARD AT 00:00 UTC' : busy === 'day' ? 'CLAIMING...' : `CLAIM ${fmt(st.day.nugs)} NUGS`}
        disabled={st.day.claimed || !!busy}
        onPress={() => void claimReward('day')}
        style={{ alignSelf: 'stretch' }}
      />
      {got ? <T v="bold" style={{ textAlign: 'center', color: COLORS.green }}>{`+${fmt(got)} NUGS · ${fmt(st.nugs)} NUGS now`}</T> : null}
      {error ? <T v="bold" style={{ textAlign: 'center', color: COLORS.red }}>{error}</T> : null}
      <GoalRow kind="week" label="Weekly" g={st.week} />
      <GoalRow kind="month" label="Monthly" g={st.month} />
    </>
  );
}

export function RewardsPopup() {
  const { open, st, wallet, busy } = useRewards();
  const certPopup = useNft((s) => s.popup);
  const xmas = useXmasPopup((s) => s.open);
  const tut = useTutorial((s) => s.step >= 0);
  const proTut = useProTutorial((s) => s.step >= 0);
  const blocked = Boolean(certPopup || xmas || tut || proTut);
  // once a UTC day, when something is claimable
  useEffect(() => {
    if (!wallet || !st || blocked || open || !claimable(st)) return;
    let live = true;
    const key = `${SEEN_KEY}:${wallet}`;
    void AsyncStorage.getItem(key).then((v) => {
      if (!live || v === st.today) return;
      void AsyncStorage.setItem(key, st.today);
      useRewards.setState({ open: true, error: null, got: null });
    });
    return () => {
      live = false;
    };
  }, [wallet, st, blocked, open]);
  if (!open || blocked) return null;
  const close = busy ? undefined : closeRewards;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={closeRewards}>
      <Scrim onPress={close}>
        <Frame tone="panel" glow={COLORS.gold} style={styles.box}>
          <T v="display" style={{ fontSize: 30, lineHeight: 32, color: COLORS.gold, textAlign: 'center', letterSpacing: 1 }}>
            DAILY REWARDS
          </T>
          <Body />
          <Btn kind="ghost" label="CLOSE" disabled={!!busy} onPress={closeRewards} />
        </Frame>
      </Scrim>
    </Modal>
  );
}

/** The Quest tab's way back to the popup. */
export function RewardsRow() {
  const st = useRewards((s) => s.st);
  const ready = claimable(st);
  return (
    <PixelBox fill={ready ? 'rgba(255,207,74,0.12)' : 'rgba(9,14,34,0.9)'} hi={ready ? COLORS.gold : '#22356f'} lo="#04060f" style={styles.row}>
      <PixIcon name="gift" size={24} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T v="bold" numberOfLines={1}>Daily rewards</T>
        <T v="muted" numberOfLines={1} style={{ fontSize: 12 }}>
          {st && !st.bot ? `Day ${st.day.step} of 7 · weekly ${Math.min(st.week.have, 5)}/5 · monthly ${Math.min(st.month.have, 20)}/20` : 'NUGS every UTC day, week and month'}
        </T>
      </View>
      <Btn small kind={ready ? 'gold' : 'plain'} label={ready ? 'Claim' : 'Open'} onPress={() => void openRewards()} style={{ minWidth: 84 }} />
    </PixelBox>
  );
}

const styles = StyleSheet.create({
  box: { width: 420, maxWidth: '100%', padding: 16, gap: 12, alignItems: 'center' },
  track: { flexDirection: 'row', gap: 4, alignSelf: 'stretch', alignItems: 'flex-end' },
  tile: { flex: 1, alignItems: 'center', gap: 4, paddingVertical: 8, minWidth: 0 },
  tileBig: { flex: 1.3, paddingVertical: 12 },
  goal: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, alignSelf: 'stretch' },
  goalPrize: { flexDirection: 'row', alignItems: 'center', gap: 4, minWidth: 72, justifyContent: 'flex-end' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 8 },
});
