/**
 * A one-time thank-you for players from before NUGS came in (2026-11-18): how many NUGS their XP gave them.
 * The server says who they are (play function, `skills` → `tester`); new players never see it. Shown once per
 * wallet on this device.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';
import { Modal, View } from 'react-native';
import { COLORS } from '../game/constants';
import { playWallet } from '../game/play';
import { useSkills } from '../game/skills';
import { Btn, Scrim, T, Window } from './kit';
import { PixIcon } from './PixIcon';

const KEY = (w: string) => `gali-nugs-welcome-v1:${w}`;

export function NugsWelcome() {
  const tester = useSkills((s) => s.tester);
  const [show, setShow] = useState<{ wallet: string; nugs: number } | null>(null);

  useEffect(() => {
    const w = playWallet();
    if (tester === null || !w) return;
    let alive = true;
    const t = setTimeout(async () => {
      if ((await AsyncStorage.getItem(KEY(w)).catch(() => '1')) || !alive || playWallet() !== w) return;
      setShow({ wallet: w, nugs: tester });
    }, 2500);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [tester]);

  if (!show) return null;
  const close = () => {
    void AsyncStorage.setItem(KEY(show.wallet), '1').catch(() => undefined);
    setShow(null);
  };
  return (
    <Modal transparent visible animationType="fade" onRequestClose={close}>
      <Scrim onPress={close}>
        <Window title="THANKS FOR TESTING" sub="Your XP is now NUGS too." onClose={close} width={400}>
          <View style={{ alignItems: 'center', gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <PixIcon name="nugs" size={32} />
              <T v="display" style={{ fontSize: 40, lineHeight: 44, color: COLORS.gold }}>{show.nugs.toLocaleString()}</T>
            </View>
            <T style={{ textAlign: 'center', color: COLORS.muted }}>NUGS from the XP you earned before NUGS came in. Spend them on Fight Club skills.</T>
            <Btn kind="gold" label="NICE" onPress={close} />
          </View>
        </Window>
      </Scrim>
    </Modal>
  );
}
