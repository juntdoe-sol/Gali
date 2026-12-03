import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { COLORS } from '../game/constants';
import { costLine, useSkipExpensive } from '../game/skipExpensive';
import { useGame } from '../game/store';
import { T, U } from './kit';
import { PixSwitch } from './PixSwitch';
import { TECH } from './tech';

/** "Skip expensive rounds" in LITE and PRO: autopilot sits out rounds where buying ORE would be cheaper. */
export function SkipExpensiveRow() {
  const owner = useGame((s) => s.wallet.owner);
  const orePool = useGame((s) => s.wallet.orePool);
  const { on, busy, error, cost, set, loadCost } = useSkipExpensive();
  useEffect(() => {
    void loadCost(orePool);
    const id = setInterval(() => void loadCost(useGame.getState().wallet.orePool), 60_000);
    return () => clearInterval(id);
  }, [loadCost, orePool]);
  if (!owner) return null;
  const line = error ?? costLine(cost);
  const warn = !error && on && cost?.expensive;
  return (
    <View style={styles.row}>
      <View style={{ flex: 1, gap: 2 }}>
        <T style={{ fontSize: 14, color: COLORS.text }}>Skip expensive rounds</T>
        <T style={{ fontSize: 12, lineHeight: 15, color: error ? COLORS.red : warn ? COLORS.gold : TECH.dim }}>
          {on ? line : `Autopilot sits out rounds where buying ORE would be cheaper. ${line}`}
        </T>
      </View>
      <PixSwitch value={on} onChange={(v) => void set(v)} disabled={busy} label="Skip expensive rounds" />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6, borderBottomWidth: U, borderColor: 'rgba(34,53,111,0.6)', borderStyle: 'dashed' },
});
