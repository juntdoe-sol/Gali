/**
 * The "Own at least 1 ORE" badge (game/oneOre.ts): a gold pill next to a name while that player's ORE miner holds
 * 1+ unrefined, unclaimed ORE and the campaign is on. Pass the wallet, or a lobby/chat id (wallet-bound).
 */
import { View } from 'react-native';
import { COLORS } from '../game/constants';
import { hasOneOre, idHasOneOre, ONE_ORE_BADGE, useOneOre } from '../game/oneOre';
import { T } from './kit';

export function OneOreBadge({ wallet, id, size = 11 }: { wallet?: string | null; id?: string | null; size?: number }) {
  const show = useOneOre((s) => (wallet ? hasOneOre(s, wallet) : idHasOneOre(s, id)));
  if (!show) return null;
  return (
    <View
      accessibilityLabel="Owns at least 1 unrefined ORE"
      style={{ backgroundColor: COLORS.gold, borderColor: '#2a1400', borderWidth: 1, paddingHorizontal: 4, paddingVertical: 0, alignSelf: 'center', flexShrink: 0 }}
    >
      <T v="display" numberOfLines={1} style={{ fontSize: size, lineHeight: size + 2, color: '#070d20', letterSpacing: 0.6 }}>
        {ONE_ORE_BADGE}
      </T>
    </View>
  );
}
