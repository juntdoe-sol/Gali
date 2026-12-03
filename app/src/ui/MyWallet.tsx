/**
 * The phone app's email wallet: what is in it, its address to add SOL, sending out, and how to get its key. Opened from
 * Profile. A player who signed in with a wallet app manages that wallet there, so the button does not show for them.
 */
import * as Clipboard from 'expo-clipboard';
import qrcode from 'qrcode-generator';
import { memo, useEffect, useMemo, useState } from 'react';
import { Modal, Platform, TextInput, View } from 'react-native';
import { short } from '../chain/light';
import { loadChain } from '../chain/lazy';
import { COLORS } from '../game/constants';
import { useGame } from '../game/store';
import { Btn, Choice, INPUT, ModalCenter, Scrim, T, Window } from './kit';
import { LANDSCAPE_APP } from './layout';
import { TabPage } from './phone';

type Tok = 'SOL' | 'ORE' | 'SKR';
type Page = 'add' | 'send' | 'key';
/** what a Solana wallet must keep, plus the fee; a first token send also opens the other side's token account */
const KEEP = 0.001;
const TOKEN_KEEP = 0.0035;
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
                { id: 'send', label: 'SEND' },
                { id: 'key', label: 'KEY' },
              ]}
              tab={page}
              onTab={setPage}
            >
              {page === 'add' ? <Add owner={owner} /> : page === 'send' ? <Send owner={owner} have={have} onSent={() => setAt((n) => n + 1)} /> : <Key />}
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
      setErr(e instanceof Error ? e.message : 'Could not send. Check your balance before you try again.');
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
