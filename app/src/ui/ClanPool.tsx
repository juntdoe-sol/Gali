/** The Clan Pool on the Clans page: how it works, the pool, this wallet's SOL and ORE, the owner's settings, rounds. */
import { useCallback, useEffect, useState } from 'react';
import { Image, StyleSheet, TextInput, View } from 'react-native';
import { COLORS } from '../game/constants';
import { clanAsk } from '../game/clans';
import { depositSol, LAMPORTS, pickLogo, poolOre, poolViews, ROUND_CHOICES, type PoolView } from '../game/clanPool';
import { fmtOreAmt } from '../game/pot';
import { Btn, Choice, INPUT, PixelBox, T } from './kit';
import { appActive } from '../game/appActive';

const sol = (l: number) => (l / LAMPORTS).toLocaleString('en-US', { maximumFractionDigits: 4 });

const STEPS: [string, string][] = [
  ['POOL SOL', 'Members put SOL in one clan pool. It is optional. The owner starts it with at least 1 SOL.'],
  ['MINE TOGETHER', "Each round the pool puts part of its SOL on ORE's 10 solo spots. A bigger pool has a better chance to take the whole 1 ORE."],
  ['SHARE THE ORE', 'ORE the pool mines is split by how much SOL each member has in it.'],
  ['LET IT EARN', 'The ORE stays unclaimed and earns refined ORE. Claim some or all of yours, once a day.'],
];
export function PoolHowTo() {
  const [more, setMore] = useState(false);
  return (
    <PixelBox fill={COLORS.bg2} hi={COLORS.teal} lo="#04060f" style={styles.box}>
      <T v="display" style={styles.h}>HOW THE CLAN POOL WORKS</T>
      {STEPS.map(([h, line], i) => (
        <View key={h} style={styles.row}>
          <T v="display" style={styles.n}>{i + 1}</T>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T v="bold" style={{ color: COLORS.gold }}>{h}</T>
            <T>{line}</T>
          </View>
        </View>
      ))}
      {more ? (
        <View style={{ gap: 6 }}>
          <T>Mining costs SOL. About 10% of the SOL played each round goes to ORE, so the pool gets smaller while your ORE grows. A solo win is never certain.</T>
          <T>Fees: Gali takes 1% of the SOL the pool plays. ORE takes 10% of unrefined ORE when you claim. The first round also pays about 0.006 SOL once to open the pool's ORE account. The owner gets 1% of each member's claim.</T>
          <T>Take SOL out between rounds. If you leave, your SOL comes back and your ORE stays yours to claim. The owner's first 1 SOL stays in while they own the clan.</T>
          <T>Gali's server holds the pool wallet's key so it can mine every round for you. Only put in what you are fine to mine with.</T>
        </View>
      ) : null}
      <Btn small kind="ghost" label={more ? 'LESS' : 'COSTS AND RULES'} onPress={() => setMore(!more)} />
    </PixelBox>
  );
}

export function ClanLogo({ url, size = 48 }: { url: string | null | undefined; size?: number }) {
  return url ? <Image source={{ uri: url }} style={{ width: size, height: size, borderWidth: 2, borderColor: COLORS.gold }} accessibilityLabel="Clan logo" /> : null;
}

/** Every pool this wallet has something in. A clan it left shows only what can still be claimed. */
export function ClanPools() {
  const [pools, setPools] = useState<PoolView[] | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    const r = await poolViews();
    if (typeof r === 'string') setErr(r);
    else { setPools(r); setErr(''); }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => appActive() && void load(), 15_000);
    return () => clearInterval(t);
  }, [load]);
  return (
    <>
      {err ? <T style={{ color: COLORS.red }}>{err}</T> : null}
      {(pools ?? []).map((p) => <PoolCard key={p.clan} p={p} reload={load} />)}
    </>
  );
}

function PoolCard({ p, reload }: { p: PoolView; reload: () => Promise<void> }) {
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [ore, setOre] = useState<{ total: number; net: number } | null>(null);
  const [part, setPart] = useState(0);
  useEffect(() => { let live = true; void poolOre(p).then((o) => live && setOre(o)); return () => { live = false; }; }, [p]);
  const run = async (word: string, work: () => Promise<string | null>, done = '') => {
    if (busy) return;
    setBusy(word);
    setMsg('');
    try { setMsg((await work()) ?? done); } catch (e) { setMsg(e instanceof Error ? e.message : 'That did not work. Try again.'); }
    setBusy('');
    await reload();
  };
  const ask = async (a: Parameters<typeof clanAsk>[0], body: Record<string, unknown>) => { const r = await clanAsk(a, body); return r.ok ? null : r.error; };
  const lamports = Math.round(Number(amount.replace(',', '.')) * LAMPORTS);
  const good = Number.isSafeInteger(lamports) && lamports > 0;
  const free = Math.max(0, p.stake - (p.owner && p.active ? p.lock : 0));
  return (
    <PixelBox fill="rgba(20,241,149,0.06)" hi="#14f195" lo="#04060f" style={styles.box}>
      <View style={styles.row}>
        <ClanLogo url={p.logo} />
        <T v="display" style={[styles.h, { flex: 1 }]} numberOfLines={1}>{p.mine ? 'CLAN POOL' : `${p.name} (LEFT)`}</T>
        {p.mine && p.owner ? <Btn small kind="ghost" label={p.logo ? 'CHANGE LOGO' : 'ADD LOGO'} disabled={!!busy} onPress={() => void run('logo', pickLogo)} /> : null}
      </View>
      {p.mine && !p.active ? <T style={{ color: COLORS.gold }}>{p.owner ? `Put in at least ${sol(p.min)} SOL to open your clan.` : `The pool opens when the owner puts in ${sol(p.min)} SOL.`}</T> : null}
      <View style={styles.row}>
        <Stat label="POOL SOL" value={sol(p.lamports)} />
        <Stat label="YOUR SOL" value={sol(p.stake)} />
        <Stat label="YOUR ORE" value={ore ? fmtOreAmt(ore.total) : '...'} />
      </View>
      {p.waiting > 0 ? <T v="muted">{sol(p.waiting)} SOL joins from the next round.</T> : null}
      {p.mine ? (
        <>
          <TextInput value={amount} onChangeText={(s) => setAmount(s.replace(/[^0-9.,]/g, '').slice(0, 12))} placeholder="SOL amount" placeholderTextColor={COLORS.muted} keyboardType="decimal-pad" style={INPUT} />
          <View style={styles.row}>
            <View style={{ flex: 1 }}><Btn kind="gold" label={busy === 'in' ? 'CHECK YOUR WALLET' : 'ADD SOL'} disabled={!!busy || !good || (p.owner && !p.active && p.stake + p.waiting + lamports < p.min)} onPress={() => void run('in', () => depositSol(p, lamports), 'Added.').then(() => setAmount(''))} /></View>
            <View style={{ flex: 1 }}><Btn kind="ghost" label="TAKE OUT" disabled={!!busy || !good || lamports > free} onPress={() => void run('out', () => ask('withdraw', { lamports }), 'On its way after this round.').then(() => setAmount(''))} /></View>
          </View>
          <T v="tiny" style={{ color: COLORS.muted }}>You can take out {sol(free)} SOL.{p.owner && p.lock > 0 ? ` Your first ${sol(p.lock)} SOL stays in.` : ''}</T>
        </>
      ) : null}
      {ore && ore.total > 0 ? (
        <View style={{ gap: 8 }}>
          <T v="label">CLAIM ORE</T>
          <View style={styles.row}>{[25, 50, 100].map((n) => <Choice key={n} label={`${n}%`} on={part === n} onPress={() => setPart(part === n ? 0 : n)} />)}</View>
          {part ? <T v="muted">You get about {fmtOreAmt((ore.net * part) / 100)} ORE after ORE's 10% on the unrefined part{p.owner ? '' : " and the owner's 1%"}. What you leave keeps earning.</T> : null}
          <Btn kind="teal" label={p.claiming ? 'CLAIM ON ITS WAY' : 'CLAIM'} disabled={!!busy || p.claiming || !part} onPress={() => void run('claim', () => ask('claim', { clan: p.clan, part }), 'On its way after this round.').then(() => setPart(0))} />
        </View>
      ) : null}
      {p.mine && p.owner ? (
        <View style={{ gap: 8 }}>
          <T v="label">SOL PER ROUND, PART OF THE POOL</T>
          <View style={styles.row}>{ROUND_CHOICES.map((b) => <Choice key={b} label={`${b / 100}%`} on={p.bps === b} onPress={() => void run('set', () => ask('settings', { bps: b, skip: p.skip }))} />)}</View>
          <T v="tiny" style={{ color: COLORS.muted }}>Now about {sol(Math.max((p.lamports * p.bps) / 10_000, 10_000_000))} SOL a round. More gives a better solo chance and uses the pool up faster.</T>
          <Choice label={p.skip ? 'SKIP EXPENSIVE ROUNDS: ON' : 'SKIP EXPENSIVE ROUNDS: OFF'} on={p.skip} onPress={() => void run('set', () => ask('settings', { bps: p.bps, skip: !p.skip }))} />
        </View>
      ) : p.mine ? <T v="muted">The owner plays {p.bps / 100}% of the pool a round.</T> : null}
      {msg ? <T style={{ color: COLORS.gold }}>{msg}</T> : null}
      {p.payouts.filter((x) => x.status !== 'paid').map((x, i) => <T key={i} v="muted">{x.kind === 'sol' ? `${sol(Number(x.amount))} SOL` : `${fmtOreAmt(Number(x.amount) / 1e11)} ORE`} on its way to your wallet.</T>)}
      {p.rounds?.length ? (
        <View style={{ gap: 4 }}>
          <T v="label">LAST ROUNDS</T>
          <View style={styles.row}>{['ROUND', 'PLAYED', 'NET SOL', 'ORE'].map((x) => <T key={x} v="tiny" style={styles.cell}>{x}</T>)}</View>
          {p.rounds.map((r) => (
            <View key={r.round} style={styles.row}>
              <T v="tiny" style={styles.cell}>{r.round}</T>
              <T v="tiny" style={styles.cell}>{sol(r.stake)}</T>
              <T v="tiny" style={styles.cell}>{sol(r.net)}</T>
              <T v="tiny" style={[styles.cell, r.solo && { color: COLORS.gold }]}>{fmtOreAmt(Number(r.ore) / 1e11)}{r.solo ? ' SOLO' : ''}</T>
            </View>
          ))}
        </View>
      ) : null}
    </PixelBox>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <T v="tiny" style={{ color: COLORS.muted }}>{label}</T>
      <T v="display" style={{ fontSize: 18, lineHeight: 20, color: COLORS.gold }} numberOfLines={1}>{value}</T>
    </View>
  );
}
const styles = StyleSheet.create({
  box: { gap: 10, padding: 14 },
  h: { fontSize: 18, lineHeight: 20, color: COLORS.text, letterSpacing: 1 },
  n: { fontSize: 24, lineHeight: 26, width: 22, color: COLORS.teal },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stat: { flex: 1, minWidth: 0, gap: 2, padding: 8, backgroundColor: 'rgba(7,13,32,0.6)' },
  cell: { flex: 1, color: COLORS.text },
});
