import { Pressable, StyleSheet } from 'react-native';
import { COLORS } from '../game/constants';
import { FocusRing, PixelBox } from './kit';

/** A pixel on/off switch (Profile settings, Skip expensive rounds). */
export function PixSwitch({ value, onChange, label, disabled }: { value: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <Pressable onPress={() => !disabled && onChange(!value)} disabled={disabled} accessibilityRole="switch" accessibilityState={{ checked: value, disabled }} accessibilityLabel={label} style={disabled ? { opacity: 0.5 } : null}>
      {(st) => (
        <PixelBox fill={value ? '#15809a' : '#050817'} hi={value ? COLORS.teal : '#02040c'} lo={value ? '#0a4250' : '#22356f'} style={styles.switch}>
          <PixelBox fill={value ? '#ffffff' : '#5f6f95'} hi={value ? '#ffffff' : '#8ea2cc'} lo={value ? '#9aeaff' : '#2d3a5e'} style={[styles.knob, { left: value ? 24 : 4 }]} />
          {(st as { focused?: boolean }).focused ? <FocusRing /> : null}
        </PixelBox>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  switch: { width: 50, height: 28 },
  knob: { position: 'absolute', top: 4, width: 22, height: 20 },
});
