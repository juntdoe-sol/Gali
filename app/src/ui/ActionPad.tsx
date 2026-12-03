/**
 * Round game buttons for touch screens: the arena's skill wheel uses them, and the landscape app's lobby
 * and island get a HIT and JUMP pad bottom right. They fire on touch-down. On Android, given a `zone`,
 * the game itself catches the finger (ui/zones.tsx), so they work while another finger holds the stick.
 */
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';
import { COLORS } from '../game/constants';
import { haptic } from '../game/sfx';
import { T } from './kit';
import { PixIcon } from './PixIcon';
import type { PixName } from './pixIcons';
import { TouchZone, ZONES_ON, type ZoneGroup } from './zones';

export /** One round (phone) or square (PC) fight button, with a cooldown that drains from the top. */
function SkillButton({ size, round, icon, label, kbd, left = 0, total = 1, locked, count, gold, style, onPress, zone, bare, tint }: { /** ring colour (a skill's own) */ tint?: string; size: number; round: boolean; icon: PixName; /** the icon only, larger: `label` stays for screen readers */ bare?: boolean; label?: string; kbd?: string; left?: number; total?: number; locked?: string; count?: number; gold?: boolean; style?: ViewStyle; onPress: () => void; zone?: ZoneGroup }) {
  const cooling = left > 0;
  const frac = Math.max(0, Math.min(1, left / total));
  const face = (pressed: boolean) => (
        <View
          style={[
            styles.skill,
            { width: size, height: size, borderRadius: round ? size / 2 : 6, borderColor: gold ? '#ffffff' : locked ? '#33406a' : tint ?? COLORS.gold, backgroundColor: gold ? COLORS.gold : 'rgba(8,13,32,0.82)', opacity: locked ? 0.45 : 1, transform: [{ scale: pressed ? 0.92 : 1 }] },
          ]}
        >
          <PixIcon name={locked ? 'lock' : icon} size={Math.round(size * (bare ? 0.52 : 0.42))} />
          {label && size >= 52 && (!bare || locked) ? (
            <T v="display" numberOfLines={1} style={{ fontSize: size >= 80 ? 18 : 12, lineHeight: size >= 80 ? 19 : 13, color: gold ? '#070d20' : COLORS.gold }}>
              {locked ?? label}
            </T>
          ) : null}
          {cooling ? (
            <View style={[StyleSheet.absoluteFill, { justifyContent: 'center', alignItems: 'center' }]} pointerEvents="none">
              <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: `${frac * 100}%`, backgroundColor: 'rgba(4,6,15,0.72)' }} />
              <T v="display" style={{ fontSize: size >= 52 ? 22 : 18, color: '#ffffff', textShadowColor: '#000', textShadowRadius: 0, textShadowOffset: { width: 1, height: 1 } }}>
                {Math.ceil(left / 1000)}
              </T>
            </View>
          ) : null}
          {count !== undefined ? (
            <View style={[styles.badge, { backgroundColor: count ? COLORS.gold : '#5a6a8a' }]} pointerEvents="none">
              <T v="display" style={{ fontSize: 13, lineHeight: 14, color: '#070d20' }}>
                {count}
              </T>
            </View>
          ) : null}
          {kbd ? (
            <View style={styles.key} pointerEvents="none">
              <T v="display" style={{ fontSize: 11, lineHeight: 12, color: '#070d20' }}>
                {kbd}
              </T>
            </View>
          ) : null}
        </View>
  );
  // Android, in a game: the game hears the finger and presses this (ui/zones.tsx), so it works mid-walk
  if (ZONES_ON && zone) {
    return (
      <TouchZone group={zone} off={Boolean(locked)} style={style} onPress={onPress}>
        {face}
      </TouchZone>
    );
  }
  return (
    <Pressable
      disabled={Boolean(locked)}
      onPressIn={() => {
        haptic.tap();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={locked ? `${label ?? icon}, ${locked}` : label ?? icon}
      style={style}
    >
      {({ pressed }) => face(pressed)}
    </Pressable>
  );
}

export interface PadSkill { key: string; icon: PixName; label: string; color: string; left: number; total: number; onPress: () => void }
export interface PadExtra { key: string; icon: PixName; label: string; on: boolean; onPress: () => void }

/**
 * The landscape app's thumb wheel: HIT big in the corner, JUMP and your skills in an arc around it, RIDE and GRAB (only
 * when there is something to ride or pick up) further out along the bottom. Icons only. `small` keeps the island's map clear.
 * `upright`: RIDE and GRAB go up instead, as a phone held upright has the walking stick on the left.
 */
export function FightPad({ bottom, right, onHit, onJump, hit = true, small, upright, zone, skills = [], extras = [] }: { bottom: number; right: number; onHit: () => void; onJump: () => void; hit?: boolean; small?: boolean; upright?: boolean; zone?: ZoneGroup; skills?: PadSkill[]; extras?: PadExtra[] }) {
  const H = small ? 66 : 80;
  const B = small ? 46 : 52;
  // four buttons from 9 o'clock to 12 o'clock, 30 degrees apart, with a small gap between neighbours
  const R = Math.round((B + 5) / (2 * Math.sin(Math.PI / 12)));
  const at = (deg: number, r: number, sz: number): ViewStyle => {
    const t = (deg * Math.PI) / 180;
    return { position: 'absolute', right: Math.round(H / 2 - Math.cos(t) * r - sz / 2), bottom: Math.round(H / 2 + Math.sin(t) * r - sz / 2) };
  };
  const far = extras.length * (B + 6);
  return (
    <View style={{ position: 'absolute', right, bottom, width: H / 2 + R + (upright ? 0 : far) + B / 2, height: H / 2 + R + (upright ? far : 0) + B / 2 }} pointerEvents="box-none">
      {hit ? <SkillButton bare size={H} round gold icon="fist" label="HIT" zone={zone} style={at(0, 0, H)} onPress={onHit} /> : null}
      <SkillButton bare size={B} round icon="jump" label="JUMP" zone={zone} style={at(180, R, B)} onPress={onJump} />
      {skills.map((k, n) => <SkillButton key={k.key} bare size={B} round icon={k.icon} tint={k.color} label={k.label} left={k.left} total={k.total} zone={zone} style={at(150 - n * 30, R, B)} onPress={k.onPress} />)}
      {extras.map((x, n) => <SkillButton key={x.key} bare size={B} round gold={x.on} icon={x.icon} label={x.label} zone={zone} style={at(upright ? 90 : 180, R + (n + 1) * (B + 6), B)} onPress={x.onPress} />)}
    </View>
  );
}

const styles = StyleSheet.create({
  skill: { borderWidth: 3, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  badge: { position: 'absolute', top: 2, right: 2, minWidth: 18, paddingHorizontal: 3, borderRadius: 9, alignItems: 'center' },
  key: { position: 'absolute', left: 2, top: 2, paddingHorizontal: 3, borderRadius: 3, backgroundColor: '#f2f5ff' },
});
