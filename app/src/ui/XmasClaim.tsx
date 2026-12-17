/**
 * Christmas 2026: the Santa Hat. A Gali miner earns it with 10 candy canes from the gift boxes in town (1 a gift,
 * at most 5 a UTC day; the server counts) and claims it as a Gali Gear NFT until 6 Jan 2027 (UTC); the miner pays the
 * mint and the usual claim fee. Holding it lets you wear the hat in the game (BAG > HEAD), and it is
 * a real Gear 555 item (G587), so it trades when the Gali NFT market opens.
 *
 * The popup shows at most once a day while the hat is unclaimed; XmasRow sits in the BAG's NFT vault.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';
import { Image, Linking, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { create } from 'zustand';
import { COLORS } from '../game/constants';
import { useNft } from '../game/nft';
import { useCandies } from '../game/candies';
import { CANDY_NEED, CANDY_PER_DAY } from '../game/xmasGifts';
import { isXmas, useXmasSwitch } from '../game/xmas';
import { useProTutorial, useTutorial } from '../game/tutorial';
import { Btn, Frame, PixelBox, Scrim, T } from './kit';

const ART = Platform.OS === 'web' ? require('../../assets/market/santa-hat.gif') : require('../../assets/market/santa-hat.png');
const STEP: Record<string, string> = {
  'signing-in': 'Sign the free sign-in message in your wallet...',
  building: 'Wrapping your Santa Hat...',
  wallet: 'Approve the mint in your wallet...',
  confirming: 'Waiting for Solana to confirm...',
};
const LATER_KEY = 'gali-xmas-later';
const LATER_MS = 24 * 3600_000;
const pad4 = (n: number) => String(n).padStart(4, '0');

/** The Santa Hat claim for the connected wallet, or null when there is nothing to show. */
function useXmas() {
  const st = useNft();
  useXmasSwitch((s) => s.on);
  const c = useCandies();
  const x = st.cert?.xmas;
  // the claim window is the server's (x.live), not the look switch
  if (!x || !x.live || !x.eligible) return null;
  const need = x.need ?? CANDY_NEED;
  // the lobby's fresher count, when it is for this wallet
  const candies = Math.max(x.candies ?? 0, c.wallet === st.wallet && c.candies !== null ? c.candies : 0);
  const done = x.claim?.status === 'minted';
  // the gifts are only out while the Christmas look is on: before that there is nothing to collect yet
  if (!done && candies < need && !isXmas()) return null;
  return { x, st, done, candies, need, ready: candies >= need };
}

/** A small pixel candy cane. */
const CANE = ['.rrr.', 'r...w', 'w...r', '....w', '....r', '....w', '....r', '....w'];
export function CandyCane({ px = 2, dim }: { px?: number; dim?: boolean }) {
  return (
    <View style={{ width: 5 * px, height: CANE.length * px, opacity: dim ? 0.28 : 1 }}>
      {CANE.flatMap((row, y) =>
        [...row].map((ch, x) =>
          ch === '.' ? null : <View key={`${x}-${y}`} style={{ position: 'absolute', left: x * px, top: y * px, width: px, height: px, backgroundColor: ch === 'r' ? '#e8283a' : '#f6f2ea' }} />,
        ),
      )}
    </View>
  );
}

/** x/10 candy canes as a row of canes. */
function CandyMeter({ n, need }: { n: number; need: number }) {
  return (
    <View style={{ alignItems: 'center', gap: 6 }}>
      <View style={{ flexDirection: 'row', gap: 4 }}>
        {Array.from({ length: need }, (_, i) => (
          <CandyCane key={i} px={3} dim={i >= n} />
        ))}
      </View>
      <T v="bold" style={{ color: COLORS.gold }}>
        {`${Math.min(n, need)}/${need} candy canes`}
      </T>
    </View>
  );
}

function Art({ size }: { size: number }) {
  return <Image source={ART} style={{ width: size, height: size, imageRendering: 'pixelated' } as never} fadeDuration={0} accessibilityLabel="Santa Hat" />;
}

function ClaimBody({ compact }: { compact?: boolean }) {
  const q = useXmas();
  if (!q) return null;
  const { x, st, done, candies, need, ready } = q;
  const mine = st.claimKind === 'xmas';
  const fee = st.cert?.fee ?? 0;
  if (done)
    return (
      <>
        <T style={{ textAlign: 'center' }}>Santa Hat #{pad4(x.claim!.serial)} is in your wallet. Wear it from BAG &gt; HEAD. It trades on the Gali NFT market when it opens.</T>
        <Btn kind="ghost" label="VIEW ON SOLSCAN" onPress={() => void Linking.openURL(`https://solscan.io/token/${x.claim!.asset}`)} />
      </>
    );
  return (
    <>
      {compact ? null : (
        <T style={{ textAlign: 'center' }}>
          Collect {need} candy canes and claim a Santa Hat NFT. Wear it on the island, in the lobby and in the Fight Club. It is real Gali Gear: trade it when the NFT market opens.
        </T>
      )}
      <CandyMeter n={candies} need={need} />
      {ready ? null : (
        <T style={{ textAlign: 'center' }}>{`Smash the gift boxes around town: 1 candy cane each, up to ${CANDY_PER_DAY} a day (UTC). A smashed gift comes back after an hour.`}</T>
      )}
      <T v="muted" style={{ fontSize: 12, textAlign: 'center' }}>
        {`You pay the mint (about 0.003 SOL)${fee ? ` and a ${fee} SOL claim fee` : ''}; your wallet shows the total before you approve. One per wallet. Claim until 6 Jan 2027, 23:59 UTC.`}
      </T>
      {mine && st.claiming ? (
        <PixelBox fill="rgba(62,230,255,0.1)" hi={COLORS.teal} lo="#04060f" style={{ padding: 10, alignSelf: 'stretch' }}>
          <T v="bold" style={{ textAlign: 'center', color: COLORS.teal }}>
            {STEP[st.claiming]}
          </T>
        </PixelBox>
      ) : null}
      {mine && !st.claiming && st.error ? (
        <T v="bold" style={{ textAlign: 'center', color: COLORS.red }}>
          {st.error}
        </T>
      ) : null}
      {ready ? (
        <Btn kind="gold" label={x.open ? (mine && st.claiming ? 'CLAIMING...' : 'CLAIM SANTA HAT') : 'CLAIM OPENS SOON'} disabled={!x.open || !!st.claiming} onPress={() => void st.claim('xmas')} />
      ) : null}
    </>
  );
}

/** True while the Santa Hat popup is up, so the rewards popup (ui/Rewards.tsx) waits its turn. */
export const useXmasPopup = create<{ open: boolean }>(() => ({ open: false }));

/** Once a day while the hat is unclaimed (never on top of the Founding Miner popup). */
export function XmasClaimPopup() {
  const q = useXmas();
  const wallet = useNft((s) => s.wallet);
  const certPopup = useNft((s) => s.popup);
  const claiming = useNft((s) => s.claiming);
  // never over a tutorial: a new miner meets the hat once the walkthrough is done
  const tut = useTutorial((s) => s.step >= 0);
  const proTut = useProTutorial((s) => s.step >= 0);
  const tutorial = tut || proTut;
  const [open, setOpen] = useState(false);
  const show = Boolean(q && !q.done && wallet);
  useEffect(() => {
    if (!show || !wallet) return;
    let live = true;
    void AsyncStorage.getItem(`${LATER_KEY}:${wallet}`).then((v) => {
      if (live && Date.now() - Number(v ?? 0) > LATER_MS) setOpen(true);
    });
    return () => {
      live = false;
    };
  }, [show, wallet]);
  const later = () => {
    setOpen(false);
    if (wallet) void AsyncStorage.setItem(`${LATER_KEY}:${wallet}`, String(Date.now()));
  };
  // close once the hat is minted (the toast takes over)
  useEffect(() => {
    if (q?.done) setOpen(false);
  }, [q?.done]);
  const up = Boolean(open && q && !certPopup && !tutorial);
  useEffect(() => {
    useXmasPopup.setState({ open: up });
  }, [up]);
  if (!up || !q) return null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={later}>
      <Scrim onPress={claiming ? undefined : later}>
        <Frame tone="panel" glow={COLORS.red} style={styles.box}>
          <T v="display" style={{ fontSize: 30, lineHeight: 32, color: COLORS.gold, textAlign: 'center', letterSpacing: 1 }}>
            MERRY CHRISTMAS, MINER
          </T>
          <Art size={220} />
          <ClaimBody />
          <Btn kind="ghost" label={q.ready ? 'LATER' : 'GOT IT'} disabled={!!claiming} onPress={later} />
        </Frame>
      </Scrim>
    </Modal>
  );
}

/** The Santa Hat in the BAG's NFT vault: claim it, or see it is yours. */
export function XmasRow() {
  const q = useXmas();
  if (!q) return null;
  return (
    <View style={styles.row}>
      <Art size={96} />
      <View style={{ flex: 1, gap: 6, alignItems: 'stretch' }}>
        <T v="display" style={{ fontSize: 20, lineHeight: 22, color: COLORS.gold }}>
          SANTA HAT · CHRISTMAS 2026
        </T>
        <ClaimBody compact />
      </View>
    </View>
  );
}

/** The lobby's candy counter, only while the Christmas look is on and the hat is not claimed yet. Tap: what it is. */
export function CandyBadge({ onPress }: { onPress: () => void }) {
  const q = useXmas();
  if (!q || q.done || !isXmas()) return null;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${q.candies} of ${q.need} candy canes`}>
      <PixelBox fill="rgba(20,8,14,0.9)" hi="#e8283a" lo="#3a0a14" shadow={1} style={styles.badge}>
        <CandyCane px={2} />
        <T v="display" style={{ fontSize: 17, lineHeight: 18, color: q.ready ? COLORS.green : '#ffe1e5', letterSpacing: 1 }}>
          {`${Math.min(q.candies, q.need)}/${q.need}`}
        </T>
      </PixelBox>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  badge: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 5 },
  box: { width: 400, maxWidth: '100%', padding: 18, gap: 10, alignItems: 'center' },
  row: { flexDirection: 'row', gap: 12, alignItems: 'center', padding: 10, backgroundColor: 'rgba(216,40,58,0.08)', borderWidth: 1, borderColor: 'rgba(216,40,58,0.45)' },
});
