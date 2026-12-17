/**
 * Share a mining win: a square pixel card (the official logo, what you struck, round and spot, your name,
 * gali.lol) that the player sends to X or any app. Phone app: captured to a PNG and handed to the share sheet.
 * Web: shared as a file where the browser can, else downloaded with an X post ready to go.
 * Real numbers from the round only. Never a wallet address.
 */
import { useEffect, useRef, useState } from 'react';
import { Image, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { captureRef } from 'react-native-view-shot';
import { create } from 'zustand';
import { fmtOreAmt } from '../game/pot';
import type { RoundResult } from '../game/store';
import { useName } from '../game/username';
import { Btn, PixelBox, T, TONE } from './kit';
import { PixIcon } from './PixIcon';

const isWeb = Platform.OS === 'web';
const SIDE = 320; // the card on screen; saved at 1080 x 1080
const OUT = 1080;

/** A win worth sharing: ORE mined, or a motherlode. */
export function shareable(res: RoundResult | null | undefined): res is RoundResult {
  return Boolean(res && res.won && (res.oreMined > 0 || (res.motherlode && (res.oreMotherlode ?? 0) > 0)));
}

export const useWinShare = create<{ res: RoundResult | null; open: (r: RoundResult) => void; close: () => void }>((set) => ({
  res: null,
  open: (res) => set({ res }),
  close: () => set({ res: null }),
}));

// dev builds: lets a tester open the card from the console without a real win
if (__DEV__ && isWeb) (globalThis as { __galiWinShare?: typeof useWinShare }).__galiWinShare = useWinShare;

function headline(res: RoundResult) {
  const mother = Boolean(res.motherlode && (res.oreMotherlode ?? 0) > 0);
  const ore = mother ? (res.oreMotherlode ?? 0) + (res.oreMined || 0) : res.oreMined;
  return { mother, ore: fmtOreAmt(ore) };
}

function postText(res: RoundResult) {
  const { mother, ore } = headline(res);
  return mother
    ? `I hit the MOTHERLODE in Gali: +${ore} ORE on spot ${res.winning + 1} ⛏️ gali.lol`
    : `I struck gold in Gali: +${ore} ORE on spot ${res.winning + 1} ⛏️ gali.lol`;
}

/** The card itself. Fixed size so the saved image looks the same on every screen. */
function Card({ res, name }: { res: RoundResult; name: string }) {
  const { mother, ore } = headline(res);
  const glow = mother ? '#d9b0ff' : '#ffe08a';
  return (
    <View style={[styles.card, mother && { backgroundColor: '#1a0a33' }]}>
      {Array.from({ length: 12 }, (_, i) => (
        <View key={i} style={[styles.ray, { backgroundColor: glow, transform: [{ rotate: `${i * 30}deg` }] }]} />
      ))}
      <Image source={require('../../assets/brand/wordmark.png')} style={styles.logo} resizeMode="contain" />
      <View style={styles.row}>
        <PixIcon name={mother ? 'ore' : 'star'} size={22} />
        <T v="display" style={[styles.title, mother && { color: '#eaffc4' }]}>
          {mother ? 'MOTHERLODE' : 'STRUCK GOLD'}
        </T>
        <PixIcon name={mother ? 'ore' : 'star'} size={22} />
      </View>
      <T v="display" style={styles.ore}>+{ore} ORE</T>
      <T v="display" style={styles.meta}>
        ROUND {res.roundId.toLocaleString('en-US')}, SPOT {res.winning + 1}
      </T>
      <View style={styles.nameTag}>
        <T v="display" numberOfLines={1} style={styles.name}>
          {name ? name.toUpperCase() : 'A GALI MINER'}
        </T>
      </View>
      <T v="display" style={styles.site}>GALI.LOL</T>
    </View>
  );
}

async function shareWeb(node: unknown, res: RoundResult) {
  // drawn straight with html2canvas at 1080 x 1080 (the capture library's web mode crops wrongly)
  const html2canvas = (await import('html2canvas')).default;
  const canvas = await html2canvas(node as HTMLElement, { scale: OUT / SIDE, backgroundColor: null, logging: false, useCORS: true });
  const blob = await new Promise<Blob>((ok, no) => canvas.toBlob((x) => (x ? ok(x) : no(new Error('no image'))), 'image/png'));
  const file = new File([blob], `gali-win-${res.roundId}.png`, { type: 'image/png' });
  const text = postText(res);
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files: [file] })) {
    await nav.share({ files: [file], text });
    return 'shared';
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  window.open(`https://x.com/intent/post?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  return 'downloaded';
}

async function shareNative(node: unknown, res: RoundResult) {
  const Sharing = await import('expo-sharing');
  const uri: string = await captureRef(node as never, { format: 'png', width: OUT, height: OUT, result: 'tmpfile' });
  await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: postText(res), UTI: 'public.png' });
  return 'shared';
}

export function WinShare() {
  const res = useWinShare((s) => s.res);
  const close = useWinShare((s) => s.close);
  const name = useName((s) => s.name);
  const ref = useRef<View>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => setNote(''), [res]);
  if (!res) return null;
  const go = async () => {
    if (busy || !ref.current) return;
    setBusy(true);
    setNote('');
    try {
      const how = isWeb ? await shareWeb(ref.current, res) : await shareNative(ref.current, res);
      setNote(how === 'downloaded' ? 'Image saved. Attach it to your X post.' : '');
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      console.warn('[win share]', msg);
      if (!/abort|cancel/i.test(msg)) setNote('Could not make the image. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal transparent visible animationType="fade" onRequestClose={close}>
      <Pressable style={styles.scrim} onPress={close} accessibilityLabel="Close">
        <Pressable onPress={() => {}} style={styles.sheet}>
          <PixelBox {...TONE.panel} shadow={3} style={styles.box}>
            <T v="display" style={styles.head}>SHARE YOUR WIN</T>
            <View ref={ref} collapsable={false} style={styles.shot}>
              <Card res={res} name={name} />
            </View>
            {note ? <T v="bold" style={styles.note}>{note}</T> : null}
            <View style={styles.btns}>
              <Btn label="Close" kind="ghost" onPress={close} small />
              <Btn label={busy ? 'Making…' : 'Share'} kind="gold" onPress={go} disabled={busy} />
            </View>
          </PixelBox>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(2,4,12,0.78)', alignItems: 'center', justifyContent: 'center', padding: 16 },
  sheet: { maxWidth: '100%' },
  box: { padding: 16, alignItems: 'center', gap: 12 },
  head: { fontSize: 22, color: '#ffcf4a', letterSpacing: 1 },
  shot: { width: SIDE, height: SIDE },
  card: {
    width: SIDE,
    height: SIDE,
    backgroundColor: '#070d20',
    borderWidth: 6,
    borderColor: '#ffc93c',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    paddingHorizontal: 16,
  },
  ray: { position: 'absolute', width: 34, height: SIDE * 1.6, opacity: 0.07, left: SIDE / 2 - 3 - 17, top: SIDE / 2 - 3 - SIDE * 0.8 },
  logo: { width: 150, height: 66, marginBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 30, lineHeight: 32, color: '#ffcf4a', letterSpacing: 1 },
  ore: { fontSize: 46, lineHeight: 50, color: '#14f195', letterSpacing: 0.5, marginTop: 2 },
  meta: { fontSize: 17, lineHeight: 19, color: '#8ea2cc', letterSpacing: 1, marginTop: 2 },
  nameTag: { marginTop: 12, backgroundColor: '#152046', borderWidth: 2, borderColor: '#33498c', paddingHorizontal: 12, paddingVertical: 3, maxWidth: SIDE - 60 },
  name: { fontSize: 20, lineHeight: 22, color: '#f2f5ff', letterSpacing: 1 },
  site: { position: 'absolute', bottom: 10, fontSize: 16, color: '#3ee6ff', letterSpacing: 2 },
  note: { fontSize: 13, color: '#b9c7ea', textAlign: 'center' },
  btns: { flexDirection: 'row', gap: 10, alignItems: 'center' },
});
