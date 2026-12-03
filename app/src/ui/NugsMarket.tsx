/**
 * The Market's NUGS tab: three NUGS packs, paid in SKR or ORE (game/nugsShop.ts). Picking a pack gets a price from
 * the server, held for 10 minutes; the confirm window shows exactly what leaves the wallet before anything is signed.
 */
import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, View } from 'react-native';
import { COLORS } from '../game/constants';
import { PACKS, payQuote, quotePack, type Pack, type PayToken } from '../game/nugsShop';
import { play } from '../game/sfx';
import { useGame } from '../game/store';
import { useMarket } from '../game/market';
import { Btn, Scrim, T, U, Window } from './kit';
import { PixIcon } from './PixIcon';
import { NugsBadge } from './SkillShop';
import { alpha, Corners, TECH, TechBtn, TechTab } from './tech';

type Quote = Exclude<Awaited<ReturnType<typeof quotePack>>, string>;
const fmtAmt = (q: Quote) => q.amount.toLocaleString(undefined, { maximumFractionDigits: q.token === 'ORE' ? 5 : 2 });

let previewQuote: ((q: Quote) => void) | null = null;
// local preview only (localhost): window.__nugsPreview() opens the tab as if signed in, ('confirm') shows the pay window
if (typeof window !== 'undefined' && typeof window.location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)) {
  (window as unknown as { __nugsPreview: (step?: 'confirm') => void }).__nugsPreview = (step) => {
    if (step === 'confirm') {
      previewQuote?.({ id: 'preview', token: 'SKR', amount: 2515.23, to: 'HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw', nugs: 5500, usd: 25, expires: new Date(Date.now() + 600_000).toISOString() });
      return;
    }
    useGame.setState((s) => ({ wallet: { ...s.wallet, owner: 'HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw' } }));
    useMarket.getState().show(undefined, 'nugs');
  };
}

export function NugsMarket({ wide, bottomPad }: { wide: boolean; bottomPad: number }) {
  const owner = useGame((s) => s.wallet.owner);
  const toast = useGame((s) => s.toast);
  const [token, setToken] = useState<PayToken>('SKR');
  const [asking, setAsking] = useState<number | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  useEffect(() => {
    previewQuote = setQuote;
    return () => {
      previewQuote = null;
    };
  }, []);
  const ask = async (p: Pack) => {
    if (asking) return;
    play('select');
    setAsking(p.id);
    try {
      const q = await quotePack(p.id, token);
      if (typeof q === 'string') toast(q, 'bad');
      else setQuote(q);
    } finally {
      setAsking(null);
    }
  };
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: wide ? 16 : 12, paddingTop: 6, paddingBottom: bottomPad, gap: 12 }}>
      <View style={styles.intro}>
        <PixIcon name="nugs" size={22} />
        <T style={{ flex: 1, fontSize: 13, lineHeight: 18, color: TECH.dim }}>
          Get NUGS for Fight Club skills right away. Pay with SKR or ORE at today&apos;s price. You still earn 1 NUGS for every 10 XP.
        </T>
        <NugsBadge />
      </View>
      <View style={{ flexDirection: 'row', gap: 6 }}>
        {(['SKR', 'ORE'] as const).map((p) => (
          <TechTab key={p} label={`PAY ${p}`} on={token === p} onPress={() => setToken(p)} color={COLORS.gold} />
        ))}
      </View>
      <View style={[styles.packs, { flexDirection: wide ? 'row' : 'column' }]}>
        {PACKS.map((p, i) => (
          <PackTile key={p.id} p={p} big={i === PACKS.length - 1} wide={wide} busy={asking === p.id} disabled={!owner || asking !== null} token={token} onBuy={() => void ask(p)} />
        ))}
      </View>
      {!owner ? <T v="muted" style={{ textAlign: 'center' }}>Connect your wallet to buy NUGS.</T> : null}
      <T v="tiny" style={{ color: TECH.dim }}>
        NUGS are Gali&apos;s in-game coin: they buy skills and can&apos;t be sold back or withdrawn. The price in SKR or ORE comes from Jupiter when you pick a pack and is held for 10 minutes.
      </T>
      {quote ? <ConfirmPay q={quote} onClose={() => setQuote(null)} /> : null}
    </ScrollView>
  );
}

function PackTile({ p, big, wide, busy, disabled, token, onBuy }: { p: Pack; big: boolean; wide: boolean; busy: boolean; disabled: boolean; token: PayToken; onBuy: () => void }) {
  const hue = big ? COLORS.gold : p.id === 2 ? COLORS.teal : '#c9d4f2';
  const per = Math.round(p.nugs / p.usd);
  return (
    <View style={[styles.pack, wide && { flex: 1 }, { borderColor: alpha(hue, big ? 0.8 : 0.45), backgroundColor: alpha(hue, big ? 0.1 : 0.05) }]}>
      {'tag' in p ? (
        <View style={[styles.tag, { backgroundColor: hue }]}>
          <T v="tiny" style={{ color: '#070d20', letterSpacing: 1 }}>{p.tag}</T>
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <PixIcon name="nugs" size={big ? 36 : 28} />
        <T v="display" style={{ fontSize: big ? 40 : 32, lineHeight: big ? 42 : 34, color: hue }}>{p.nugs.toLocaleString()}</T>
      </View>
      <T v="tiny" style={{ color: TECH.dim, letterSpacing: 1 }}>NUGS · {per} PER $1</T>
      <T v="display" style={{ fontSize: 26, lineHeight: 28, color: COLORS.text }}>${p.usd}</T>
      {busy ? <ActivityIndicator color={hue} style={{ height: 34 }} /> : <TechBtn label={`BUY WITH ${token}`} primary={big} color={hue} disabled={disabled} onPress={onBuy} />}
      {big ? <Corners color={hue} size={8} /> : null}
    </View>
  );
}

/** What leaves the wallet, the countdown on the held price, and PAY. */
function ConfirmPay({ q, onClose }: { q: Quote; onClose: () => void }) {
  const toast = useGame((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [left, setLeft] = useState(() => Math.max(0, Date.parse(q.expires) - Date.now()));
  useEffect(() => {
    const id = setInterval(() => setLeft(Math.max(0, Date.parse(q.expires) - Date.now())), 1000);
    return () => clearInterval(id);
  }, [q.expires]);
  const pay = async () => {
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      const e = await payQuote(q);
      if (e) setErr(e);
      else {
        play('select');
        toast(`+${q.nugs.toLocaleString()} NUGS added`, 'good');
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };
  const mm = Math.floor(left / 60_000);
  const ss = String(Math.floor((left % 60_000) / 1000)).padStart(2, '0');
  const close = () => !busy && onClose();
  return (
    <Modal transparent visible animationType="fade" onRequestClose={close}>
      <Scrim onPress={close}>
        <Window title="BUY NUGS" sub="Check the amount, then sign in your wallet." onClose={close} width={400} accent={COLORS.gold}>
          <View style={{ gap: 10, alignItems: 'center' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <PixIcon name="nugs" size={30} />
              <T v="display" style={{ fontSize: 36, lineHeight: 38, color: COLORS.gold }}>{q.nugs.toLocaleString()} NUGS</T>
            </View>
            <View style={styles.payRow}>
              <T v="tiny" style={{ color: TECH.dim, letterSpacing: 1 }}>YOU PAY</T>
              <T v="display" style={{ fontSize: 26, lineHeight: 28 }}>{fmtAmt(q)} {q.token}</T>
              <T v="tiny" style={{ color: TECH.dim }}>about ${q.usd} · to Gali&apos;s wallet {q.to.slice(0, 4)}…{q.to.slice(-4)}</T>
            </View>
            <T v="tiny" style={{ color: left < 60_000 ? COLORS.red : TECH.dim }}>{left > 0 ? `Price held for ${mm}:${ss}` : 'This price ran out. Close and pick the pack again.'}</T>
            {err ? <T style={{ color: COLORS.red, textAlign: 'center' }}>{err}</T> : null}
            {busy ? (
              <View style={{ alignItems: 'center', gap: 6 }}>
                <ActivityIndicator color={COLORS.gold} />
                <T v="tiny" style={{ color: TECH.dim }}>Waiting for your wallet, then adding the NUGS…</T>
              </View>
            ) : (
              <Btn kind="gold" label={`PAY ${fmtAmt(q)} ${q.token}`} disabled={left <= 0} onPress={() => void pay()} />
            )}
          </View>
        </Window>
      </Scrim>
    </Modal>
  );
}

const styles = StyleSheet.create({
  intro: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderWidth: U, borderColor: TECH.rule, backgroundColor: TECH.panel },
  packs: { gap: 12 },
  pack: { borderWidth: 2, padding: 14, paddingTop: 18, gap: 6, alignItems: 'center' },
  tag: { position: 'absolute', top: -10, alignSelf: 'center', paddingHorizontal: 8, paddingVertical: 2 },
  payRow: { alignSelf: 'stretch', alignItems: 'center', gap: 4, padding: 10, borderWidth: U, borderColor: TECH.rule, backgroundColor: TECH.panel },
});
