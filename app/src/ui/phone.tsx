/**
 * Building blocks for pages on the phone app (layout.ts PHONE_APP). A computer browser never draws these.
 * Upright: tabs on top, one column. Sideways there is little height and a lot of width, so the tabs stand on the left and
 * lists run in two columns. Long lists turn pages instead of scrolling.
 */
import { Children, useState, type ReactNode } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Pressable, StyleSheet, View } from 'react-native';
import { COLORS } from '../game/constants';
import { play } from '../game/sfx';
import { PixelBox, T, U } from './kit';
import { LANDSCAPE_APP, PHONE_APP, POP_H, useLayout } from './layout';

/** The phone app held upright. */
export const UPRIGHT = PHONE_APP && !LANDSCAPE_APP;

/**
 * How many items of `row` px (their gap included) fit on a phone page, either way up, with `used` px taken by other things.
 * A list longer than that turns pages instead of scrolling, so room for the page buttons is kept. `cols`: sideways columns.
 */
export function useFit(count: number, row: number, used = 0, cols = 1): number {
  const { h } = useLayout();
  const { bottom } = useSafeAreaInsets();
  // upright, the sheet is 92% of the screen: its title, the page's padding and tabs and the bottom bar come off
  const room = LANDSCAPE_APP ? h * POP_H - 72 - used : h * 0.92 - 220 - bottom - used;
  const n = LANDSCAPE_APP ? cols : 1;
  const all = Math.floor(room / row) * n;
  return all >= count ? Math.max(1, count) : Math.max(1, Math.floor((room - 40) / row)) * n;
}

export interface PageTab<K extends string> { id: K; label: string; n?: number }

/** A page split in tabs. `children` is the open tab's content. */
export function TabPage<K extends string>({ tabs, tab, onTab, children }: { tabs: PageTab<K>[]; tab: K; onTab: (t: K) => void; children: ReactNode }) {
  return (
    <View style={LANDSCAPE_APP ? styles.pageSide : styles.page}>
      <View style={LANDSCAPE_APP ? styles.tabsSide : styles.tabs} accessibilityRole="tablist">
        {tabs.map((t) => {
          const on = t.id === tab;
          return (
            <Pressable
              key={t.id}
              onPress={() => {
                play('select');
                onTab(t.id);
              }}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              accessibilityLabel={t.label}
              style={LANDSCAPE_APP ? undefined : { flex: 1 }}
            >
              <PixelBox fill={on ? 'rgba(255,201,60,0.16)' : 'rgba(9,14,34,0.9)'} hi={on ? COLORS.gold : '#22356f'} lo="#04060f" style={styles.tab}>
                <T v="label" numberOfLines={1} style={{ fontSize: 13, lineHeight: 14, color: on ? COLORS.gold : COLORS.muted }}>
                  {t.label}
                  {t.n ? ` ${t.n}` : ''}
                </T>
              </PixelBox>
            </Pressable>
          );
        })}
      </View>
      <View style={{ flex: LANDSCAPE_APP ? 1 : undefined, minWidth: 0, gap: 10 }}>{children}</View>
    </View>
  );
}

/** Its children side by side in `cols` columns sideways, under each other upright. */
export function Grid({ children, cols = 2, gap = 6 }: { children: ReactNode; cols?: number; gap?: number }) {
  if (!LANDSCAPE_APP) return <View style={{ gap }}>{children}</View>;
  const list = Children.toArray(children);
  const rows: ReactNode[][] = [];
  for (let i = 0; i < list.length; i += cols) rows.push(list.slice(i, i + cols));
  return (
    <View style={{ gap }}>
      {rows.map((r, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: Math.max(gap, 6) === gap ? gap : 16 }}>
          {Array.from({ length: cols }, (_, k) => (
            <View key={k} style={{ flex: 1, minWidth: 0 }}>
              {r[k] ?? null}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** A long list, a page at a time: no scrolling. `per` is how many fit. */
export function Pager<I>({ items, per, cols, gap, render }: { items: I[]; per: number; cols?: number; gap?: number; render: (item: I, index: number) => ReactNode }) {
  const [at, setAt] = useState(0);
  const pages = Math.max(1, Math.ceil(items.length / per));
  const page = Math.min(at, pages - 1);
  const turn = (d: number) => {
    play('select');
    setAt(Math.max(0, Math.min(pages - 1, page + d)));
  };
  return (
    <View style={{ gap: 6 }}>
      <Grid cols={cols} gap={gap}>
        {items.slice(page * per, page * per + per).map((x, i) => render(x, page * per + i))}
      </Grid>
      {pages > 1 ? (
        <View style={styles.pager}>
          <Turn label="‹" off={page === 0} onPress={() => turn(-1)} name="Previous page" />
          <T v="display" style={{ fontSize: 15, lineHeight: 16, color: COLORS.muted }}>
            {page + 1}/{pages}
          </T>
          <Turn label="›" off={page === pages - 1} onPress={() => turn(1)} name="Next page" />
        </View>
      ) : null}
    </View>
  );
}

function Turn({ label, off, onPress, name }: { label: string; off: boolean; onPress: () => void; name: string }) {
  return (
    <Pressable onPress={onPress} disabled={off} accessibilityRole="button" accessibilityLabel={name} hitSlop={6} style={off && { opacity: 0.35 }}>
      <PixelBox fill="#0b1430" hi="#22356f" lo="#04060f" style={styles.turn}>
        <T v="display" style={{ fontSize: 20, lineHeight: 20, color: COLORS.gold }}>
          {label}
        </T>
      </PixelBox>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  page: { gap: 10 },
  pageSide: { flexDirection: 'row', gap: 10 },
  tabs: { flexDirection: 'row', gap: 5 },
  tabsSide: { width: 104, gap: 5 },
  tab: { minHeight: 38, paddingHorizontal: U * 3, alignItems: 'center', justifyContent: 'center' },
  pager: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 14 },
  turn: { width: 44, height: 30, alignItems: 'center', justifyContent: 'center' },
});
