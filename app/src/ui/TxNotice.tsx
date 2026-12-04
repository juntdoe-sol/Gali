/**
 * Phone app: the card after a transaction error, a rejection or a cancellation. It says what happened, whether anything
 * was spent and what to do next, and it stays until the player closes it.
 */
import { Linking, Modal, View } from 'react-native';
import { explorer } from '../chain/light';
import { COLORS } from '../game/constants';
import { useGame } from '../game/store';
import { closeTxNotice, useTxNotice } from '../game/txNotice';
import { Btn, ModalCenter, Scrim, T, Window } from './kit';
import { LANDSCAPE_APP } from './layout';
import { PixIcon } from './PixIcon';

export function TxNotice() {
  const n = useTxNotice((s) => s.notice);
  if (!n) return null;
  const calm = n.kind === 'cancelled' || n.kind === 'closed';
  const wait = n.kind === 'pending' || n.kind === 'unsure';
  const color = calm ? COLORS.teal : wait ? COLORS.gold : COLORS.red;
  const close = () => {
    closeTxNotice();
    void useGame.getState().refreshWallet();
  };
  return (
    <Modal transparent visible animationType="fade" onRequestClose={close}>
      <Scrim onPress={close}>
        <ModalCenter>
          <Window title={n.title} accent={color} onClose={close} width={LANDSCAPE_APP ? 520 : 440} tight>
            <View style={{ gap: LANDSCAPE_APP ? 8 : 12 }} accessibilityRole="alert" accessibilityLiveRegion="assertive">
              <Line icon={calm ? 'close' : wait ? 'clock' : 'warn'} label="What happened" text={n.what} />
              <Line icon="wallet" label="Your money" text={n.money} color={wait ? COLORS.gold : COLORS.green} />
              <Line icon="check" label="What to do next" text={n.next} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {n.signature ? <Btn kind="ghost" label="VIEW TRANSACTION" onPress={() => void Linking.openURL(explorer(n.signature ?? ''))} style={{ flex: 1 }} /> : null}
                <Btn kind="gold" label="OK" onPress={close} style={{ flex: 1 }} />
              </View>
            </View>
          </Window>
        </ModalCenter>
      </Scrim>
    </Modal>
  );
}

function Line({ icon, label, text, color }: { icon: 'close' | 'clock' | 'warn' | 'wallet' | 'check'; label: string; text: string; color?: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: 10 }}>
      <PixIcon name={icon} size={22} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T v="label" style={{ fontSize: 12 }}>{label}</T>
        <T v="bold" style={{ fontSize: 14, lineHeight: 19, color: color ?? COLORS.text }}>{text}</T>
      </View>
    </View>
  );
}
