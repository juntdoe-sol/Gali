/**
 * The phone app's email wallet: what is in it, its address to add SOL, sending out, and how to get its key. Opened from
 * Profile. A player who signed in with a wallet app manages that wallet there, so the button does not show for them.
 */
import { txCard } from '../game/txNotice';
import * as Clipboard from 'expo-clipboard';
import qrcode from 'qrcode-generator';
import { memo, useEffect, useMemo, useState } from 'react';
import { Modal, Platform, TextInput, View } from 'react-native';
import { short } from '../chain/light';
import { loadChain } from '../chain/lazy';
import { swapQuote, SWAP_TOKENS, toRaw, type SwapQuote } from '../chain/swap';
import { COLORS } from '../game/constants';
import { useGame } from '../game/store';
import { Btn, Choice, INPUT, ModalCenter, Scrim, T, Window } from './kit';
import { LANDSCAPE_APP } from './layout';
import { TabPage } from './phone';

type Tok = 'SOL' | 'ORE' | 'SKR';
type Page = 'add' | 'swap' | 'send' | 'key';
/** what a Solana wallet must keep, plus the fee; a first token send also opens the other side's token account */
const KEEP = 0.001;
const TOKEN_KEEP = 0.0035;
/** a swap also opens token accounts for a moment, and can keep one open */
const SWAP_KEEP = 0.006;
const floor6 = (n: number) => Math.floor(n * 1e6) / 1e6;

/** Shows only for a wallet made with email. */
export function MyWalletBtn({ owner }: { owner: string }) {
  const [email, setEmail] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    const ask =
      Platform.OS === 'web'
        ? Promise.resolve(globalThis.localStorage?.getItem('gali-web-wallet') === 'Email')
        : loadChain().then((c) => c.usingEmailWallet());
    void ask.then((v) => live && setEmail(v)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [owner]);
  if (!email) return null;
  return (
    <>
      <Btn small kind="gold" label="Manage wallet" onPress={() => setOpen(true)} />
      {open ? <MyWallet owner={owner} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function MyWallet({ owner, onClose }: { owner: string; onClose: () => void }) {
  const sol = useGame((s) => s.wallet.sol);
  const ore = useGame((s) => s.wallet.ore);
  const refresh = useGame((s) => s.refreshWallet);
  const [skr, setSkr] = useState(0);
  const [page, setPage] = useState<Page>('add');
  const [at, setAt] = useState(0);
  useEffect(() => {
    let live = true;
    void refresh();
    void loadChain().then((c) => c.skrBalance(owner)).then((n) => live && setSkr(n)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [owner, refresh, at]);
  const have: Record<Tok, number> = { SOL: sol, ORE: ore, SKR: skr };
  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <Scrim onPress={onClose}>
        <ModalCenter>
          <Window title="MY WALLET" sub={`${sol.toFixed(4)} SOL · ${floor6(ore)} ORE · ${floor6(skr)} SKR`} onClose={onClose} width={LANDSCAPE_APP ? 600 : 460}>
            <TabPage
              tabs={[
                { id: 'add', label: 'ADD SOL' },
                { id: 'swap', label: 'SWAP' },
                { id: 'send', label: 'SEND' },
                { id: 'key', label: 'KEY' },
              ]}
              tab={page}
              onTab={setPage}
            >
              {page === 'add' ? <Add owner={owner} /> : page === 'swap' ? <Swap owner={owner} have={have} onDone={() => setAt((n) => n + 1)} /> : page === 'send' ? <Send owner={owner} have={have} onSent={() => setAt((n) => n + 1)} /> : <Key />}
            </TabPage>
          </Window>
        </ModalCenter>
      </Scrim>
    </Modal>
  );
}

function Add({ owner }: { owner: string }) {
  const toast = useGame((s) => s.toast);
  const [done, setDone] = useState(false);
  const copy = () =>
    void Clipboard.setStringAsync(owner).then(
      () => {
        setDone(true);
        setTimeout(() => setDone(false), 2000);
      },
      () => toast('Could not copy. Hold the address to select it.', 'bad'),
    );
  return (
    <View style={LANDSCAPE_APP ? { flexDirection: 'row', gap: 12, alignItems: 'center' } : { gap: 10, alignItems: 'center' }}>
      <Qr value={owner} size={LANDSCAPE_APP ? 160 : 190} />
      <View style={[{ gap: 8 }, LANDSCAPE_APP ? { flex: 1 } : { alignSelf: 'stretch' }]}>
        <T style={{ fontSize: 13, lineHeight: 18 }}>Send SOL on Solana to this address from an exchange or another wallet.</T>
        <T selectable style={{ fontSize: 12, lineHeight: 17, color: COLORS.teal }}>
          {owner}
        </T>
        <Btn kind="gold" label={done ? 'COPIED' : 'COPY ADDRESS'} onPress={copy} />
      </View>
    </View>
  );
}

function Send({ owner, have, onSent }: { owner: string; have: Record<Tok, number>; onSent: () => void }) {
  const toast = useGame((s) => s.toast);
  const [tok, setTok] = useState<Tok>('SOL');
  const [to, setTo] = useState('');
  const [amt, setAmt] = useState('');
  const [check, setCheck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const max = tok === 'SOL' ? Math.max(0, floor6(have.SOL - KEEP)) : floor6(have[tok]);
  const n = Number(amt);
  const addr = to.trim();
  const addrOk = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr) && addr !== owner;
  const noFee = tok !== 'SOL' && have.SOL < TOKEN_KEEP;
  const ok = addrOk && n > 0 && n <= max && !noFee;
  const change = (f: () => void) => {
    f();
    setCheck(false);
    setErr('');
  };
  const go = async () => {
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      const c = await loadChain();
      if (tok === 'SOL') await c.sendSolOut(addr, Math.round(n * 1e9), owner);
      else await c.sendTokenOut(tok, addr, n, owner);
      toast(`Sent ${n} ${tok} to ${short(addr)}`, 'good');
      setAmt('');
      setTo('');
      onSent();
    } catch (e) {
      setErr(txCard('Send', e) ?? (e instanceof Error ? e.message : 'Could not send. Check your balance before you try again.'));
    } finally {
      setCheck(false);
      setBusy(false);
    }
  };
  if (check)
    return (
      <View style={{ gap: 10 }}>
        <T v="display" style={{ fontSize: 26, lineHeight: 28, color: COLORS.gold }}>
          Send {n} {tok}
        </T>
        <T style={{ fontSize: 13, lineHeight: 18 }}>To this address. Check it letter by letter:</T>
        <T style={{ fontSize: 13, lineHeight: 18, color: COLORS.teal }}>{addr}</T>
        <T v="bold" style={{ fontSize: 13, color: COLORS.red }}>
          This can&apos;t be undone.
        </T>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Btn kind="ghost" label="Back" disabled={busy} onPress={() => setCheck(false)} style={{ flex: 1 }} />
          <Btn kind="gold" label={busy ? 'SENDING' : 'YES, SEND'} disabled={busy} onPress={() => void go()} style={{ flex: 1 }} />
        </View>
      </View>
    );
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', gap: 6 }}>
        {(['SOL', 'ORE', 'SKR'] as Tok[]).map((t) => (
          <View key={t} style={{ flex: 1 }}>
            <Choice label={t} on={tok === t} onPress={() => change(() => { setTok(t); setAmt(''); })} />
          </View>
        ))}
      </View>
      <TextInput value={to} onChangeText={(v) => change(() => setTo(v))} placeholder="Solana address to send to" placeholderTextColor={COLORS.muted} autoCapitalize="none" autoCorrect={false} style={[INPUT, { fontSize: 13 }]} />
      <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
        <TextInput value={amt} onChangeText={(v) => change(() => setAmt(v.replace(/[^0-9.]/g, '')))} placeholder={`Amount (you have ${floor6(have[tok])})`} placeholderTextColor={COLORS.muted} keyboardType="decimal-pad" style={[INPUT, { flex: 1 }]} />
        <Btn small label="Max" disabled={!(max > 0)} onPress={() => change(() => setAmt(String(max)))} />
      </View>
      <T style={{ color: COLORS.red, fontSize: 12, minHeight: 16 }}>
        {err || (addr && !addrOk ? (addr === owner ? 'That is this wallet.' : 'That is not a Solana address.') : noFee ? `Sending ${tok} needs about ${TOKEN_KEEP} SOL for fees.` : n > max ? `You can send up to ${max} ${tok}.` : '')}
      </T>
      <Btn kind="gold" label="REVIEW" disabled={!ok} onPress={() => setCheck(true)} />
    </View>
  );
}

/** SOL, ORE and SKR into each other, at Jupiter's live price. Gali takes nothing. */
function Swap({ owner, have, onDone }: { owner: string; have: Record<Tok, number>; onDone: () => void }) {
  const toast = useGame((s) => s.toast);
  const [from, setFrom] = useState<Tok>('SOL');
  const [to, setTo] = useState<Tok>('ORE');
  const [amt, setAmt] = useState('');
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [noPrice, setNoPrice] = useState('');
  const [check, setCheck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const max = from === 'SOL' ? Math.max(0, floor6(have.SOL - SWAP_KEEP)) : floor6(have[from]);
  const n = Number(amt);
  const noFee = have.SOL < SWAP_KEEP;
  const ok = n > 0 && n <= max && !noFee;
  const raw = ok ? String(toRaw(amt, SWAP_TOKENS[from].dec)) : '0';
  // the live price: half a second after typing stops, then every 12 seconds until the swap is sent
  useEffect(() => {
    if (raw === '0' || busy) return;
    let live = true;
    const ask = () =>
      swapQuote(from, to, amt).then(
        (q) => { if (live) { setQuote(q); setNoPrice(''); } },
        (e: Error) => { if (live) { setQuote(null); setCheck(false); setNoPrice(e.message); } },
      );
    const first = setTimeout(() => void ask(), 500);
    const again = setInterval(() => void ask(), 12_000);
    return () => {
      live = false;
      clearTimeout(first);
      clearInterval(again);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, raw, busy]);
  const change = (f: () => void) => {
    f();
    setQuote(null);
    setCheck(false);
    setErr('');
    setNoPrice('');
  };
  const pick = (side: 'from' | 'to', t: Tok) =>
    change(() => {
      if (side === 'from') { if (t === to) setTo(from); if (t !== from) setAmt(''); setFrom(t); }
      else { if (t === from) { setFrom(to); setAmt(''); } setTo(t); }
    });
  const q = quote && quote.from === from && quote.to === to && quote.inRaw === raw ? quote : null;
  const go = async () => {
    if (busy || !q) return;
    setBusy(true);
    setErr('');
    try {
      await (await loadChain()).swapTokens(q, owner);
      toast(`Swapped ${amt} ${from} to ${to}`, 'good');
      setAmt('');
      onDone();
    } catch (e) {
      const m = e instanceof Error ? e.message : '';
      const card = txCard('Swap', e);
      setErr(card ?? (/Rejected before sending|"Custom":\s*6001/.test(m) ? 'The price moved or the swap was refused. Check the new price and try again.' : m || 'Could not swap. Check your balance before you try again.'));
    } finally {
      setQuote(null);
      setCheck(false);
      setBusy(false);
    }
  };
  if (check && (q || busy))
    return (
      <View style={{ gap: 8 }}>
        <T v="display" style={{ fontSize: 24, lineHeight: 26, color: COLORS.gold }}>
          {amt} {from} to {to}
        </T>
        {q ? (
          <T style={{ fontSize: 13, lineHeight: 18 }}>
            You get about {floor6(q.out)} {to}, never less than {floor6(q.min)} {to}. If the price falls under that, the swap does not go through.
          </T>
        ) : null}
        {q && q.impact >= 2 ? (
          <T v="bold" style={{ fontSize: 13, color: COLORS.red }}>
            This swap is big for the market: you lose about {q.impact.toFixed(1)}% on price.
          </T>
        ) : null}
        <T v="muted" style={{ fontSize: 12, lineHeight: 16 }}>Swapped by Jupiter. Gali takes no fee. The network fee comes from your SOL.</T>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Btn kind="ghost" label="Back" disabled={busy} onPress={() => setCheck(false)} style={{ flex: 1 }} />
          <Btn kind="gold" label={busy ? 'SWAPPING' : 'YES, SWAP'} disabled={busy || !q} onPress={() => void go()} style={{ flex: 1 }} />
        </View>
      </View>
    );
  const row = (label: string, side: 'from' | 'to', on: Tok) => (
    <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
      <T v="label" style={{ width: 44 }}>{label}</T>
      {(['SOL', 'ORE', 'SKR'] as Tok[]).map((t) => (
        <View key={t} style={{ flex: 1 }}>
          <Choice label={t} on={on === t} onPress={() => pick(side, t)} />
        </View>
      ))}
    </View>
  );
  return (
    <View style={{ gap: 6 }}>
      {row('From', 'from', from)}
      {row('To', 'to', to)}
      <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
        <TextInput value={amt} onChangeText={(v) => change(() => setAmt(v.replace(',', '.').replace(/[^0-9.]/g, '')))} placeholder={`Amount (you have ${floor6(have[from])})`} placeholderTextColor={COLORS.muted} keyboardType="decimal-pad" style={[INPUT, { flex: 1, minWidth: 0 }]} />
        <Btn small label="Max" disabled={!(max > 0)} onPress={() => change(() => setAmt(String(max)))} />
      </View>
      <T style={{ fontSize: 13, minHeight: 18, color: err || noPrice || noFee || (amt && !ok) ? COLORS.red : COLORS.teal }}>
        {err || noPrice || (noFee ? `Swapping needs about ${SWAP_KEEP} SOL for fees.` : n > max ? `You can swap up to ${max} ${from}.` : q ? `You get about ${floor6(q.out)} ${to}` : ok ? 'Getting the price' : '')}
      </T>
      <Btn kind="gold" label="REVIEW" disabled={!q} onPress={() => setCheck(true)} />
    </View>
  );
}

function Key() {
  const disconnect = useGame((s) => s.disconnect);
  return (
    <View style={{ gap: 8 }}>
      <T style={{ fontSize: 13, lineHeight: 18 }}>Your email opens this wallet on any phone or computer. Keep that email account safe.</T>
      <T style={{ fontSize: 13, lineHeight: 18 }}>
        To get the private key, open play.gali.lol on a computer, sign in with the same email, then Profile and Show private key.
      </T>
      <T v="bold" style={{ fontSize: 13, lineHeight: 18, color: COLORS.red }}>
        Never share the key. Whoever has it can take everything. Gali will never ask for it.
      </T>
      <Btn small kind="ghost" label="Sign out" onPress={() => void disconnect()} style={{ alignSelf: 'flex-start' }} />
    </View>
  );
}

/** The address as a QR code, drawn as plain blocks on a white card. */
const Qr = memo(function Qr({ value, size }: { value: string; size: number }) {
  const { n, runs } = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(value);
    q.make();
    const count = q.getModuleCount();
    const out: [number, number, number][] = [];
    for (let y = 0; y < count; y++)
      for (let x = 0; x < count; x++) {
        if (!q.isDark(y, x)) continue;
        const from = x;
        while (x < count && q.isDark(y, x)) x++;
        out.push([from, y, x - from]);
      }
    return { n: count, runs: out };
  }, [value]);
  const cell = Math.floor(size / (n + 8));
  const side = cell * (n + 8);
  return (
    <View style={{ width: side, height: side, backgroundColor: '#ffffff' }} accessible accessibilityLabel="QR code of your wallet address">
      {runs.map(([x, y, w]) => (
        <View key={`${x}-${y}`} style={{ position: 'absolute', left: (x + 4) * cell, top: (y + 4) * cell, width: w * cell, height: cell, backgroundColor: '#000000' }} />
      ))}
    </View>
  );
});
