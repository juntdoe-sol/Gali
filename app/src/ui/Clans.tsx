/**
 * The Clans page (social only, no money): find, make, join and run a clan of up to 10 miners, ranked by the ORE its
 * members mine. Server: supabase/functions/clan + supabase/sql/clans.sql.
 * Also here: the period picker every rank board shares, the SOON tag and the ComingSoon card.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, TextInput, View } from 'react-native';
import { COLORS } from '../game/constants';
import { PERIODS, type Period } from '../game/ranks';
import { fmtOreAmt } from '../game/pot';
import { needPass, onPlayPass, playWallet } from '../game/play';
import { clanAsk, clanList, clanView, type ClanPeriod, type ClanRequest, type ClanRow, type ClanView } from '../game/clans';
import { CLAN_LEVEL, CLAN_MAX, clanNameError, clanTagError, cleanClanName, cleanClanTag } from '../game/clanRules';
import { useGame } from '../game/store';
import { CLAN_POOL_ON } from '../game/clanPool';
import { ClanPools, PoolHowTo } from './ClanPool';
import { Btn, Choice, INPUT, PixelBox, T } from './kit';
import { PixIcon } from './PixIcon';
import type { PixName } from './pixIcons';
import { LANDSCAPE_APP, PHONE_APP } from './layout';
import { Grid, Pager, TabPage, useFit } from './phone';

/** Today, month, year, all time: one row of chips over each rank board. */
export function PeriodPicker({ period, onPick }: { period: Period; onPick: (p: Period) => void }) {
  return (
    <View style={styles.periods}>
      {PERIODS.map(([p, label]) => (
        <Choice key={p} label={label} on={period === p} onPress={() => onPick(p)} />
      ))}
    </View>
  );
}

/** A small gold SOON stamp. */
export function SoonTag({ inline }: { inline?: boolean } = {}) {
  return (
    <View style={inline ? styles.soonInline : styles.soon} pointerEvents="none">
      <T v="display" style={{ fontSize: 10, lineHeight: 11, color: '#070d20', letterSpacing: 1 }}>
        SOON
      </T>
    </View>
  );
}

/** A page for something that is not open yet: its name, a line on what it will be, and "available soon". */
export function ComingSoon({ icon, title, line }: { icon: PixName; title: string; line: string }) {
  return (
    <PixelBox fill="rgba(255,201,60,0.08)" hi={COLORS.gold} lo="#04060f" style={styles.soonCard}>
      <PixIcon name={icon} size={56} />
      <T v="display" style={{ fontSize: 26, lineHeight: 28, color: COLORS.gold, textAlign: 'center' }}>
        {title}
      </T>
      <T style={{ textAlign: 'center' }}>{line}</T>
      <View style={styles.soonInline}>
        <T v="display" style={{ fontSize: 14, lineHeight: 16, color: '#070d20', letterSpacing: 1 }}>
          WILL BE AVAILABLE SOON
        </T>
      </View>
    </PixelBox>
  );
}

export const ClansSoon = () => <ComingSoon icon="users" title="CLANS" line="Build a clan with your crew or join one, level it up together and climb the clan ranks." />;

const SOL = '#14f195';
const NAVY = '#070d20';
const ore = (v: number) => fmtOreAmt(Number(v) || 0);

/** SIGN IN for a connected wallet that has not signed in yet; a line to connect when there is no wallet. */
function SignInBtn() {
  const owner = useGame((g) => g.wallet.owner);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!owner) return <T v="muted">Connect your wallet first.</T>;
  const go = async () => {
    if (busy) return;
    setBusy(true);
    setErr('');
    const no = await needPass();
    setBusy(false);
    if (no) setErr(no);
  };
  return (
    <View style={{ gap: 8, alignItems: 'center' }}>
      <Btn kind="gold" label={busy ? 'CHECK YOUR WALLET' : 'SIGN IN WITH WALLET'} disabled={busy} onPress={() => void go()} />
      <T v="tiny" style={{ color: COLORS.muted, textAlign: 'center' }}>One free signature. No transaction, no fee.</T>
      {err ? <T style={{ color: COLORS.red, textAlign: 'center' }}>{err}</T> : null}
    </View>
  );
}

/** The real Clans page. */
export function Clans() {
  const [wallet, setWallet] = useState(playWallet());
  const [view, setView] = useState<ClanView | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => onPlayPass(setWallet), []);
  const load = useCallback(async () => {
    if (!playWallet()) return setView(null);
    const r = await clanView();
    if (r.ok) { setView(r); setErr(''); } else setErr(r.error);
  }, []);
  useEffect(() => { void load(); }, [load, wallet]);
  /** Run one action, then reload the page. */
  const act = useCallback(async (a: Parameters<typeof clanAsk>[0], body: Record<string, unknown> = {}) => {
    setBusy(true);
    const r = await clanAsk(a, body);
    setBusy(false);
    if (!r.ok) { setErr(r.error); return false; }
    setErr('');
    await load();
    return true;
  }, [load]);

  if (!wallet) {
    return (
      <PixelBox fill="rgba(255,201,60,0.08)" hi={COLORS.gold} lo="#04060f" style={styles.soonCard}>
        <PixIcon name="users" size={48} />
        <T v="display" style={{ fontSize: 24, lineHeight: 26, color: COLORS.gold }}>CLANS</T>
        <T style={{ textAlign: 'center' }}>Sign in to make or join a clan.</T>
        <SignInBtn />
      </PixelBox>
    );
  }
  if (!view) {
    return (
      <View style={{ alignItems: 'center', gap: 10, padding: 24 }}>
        {err ? <T style={{ color: COLORS.red, textAlign: 'center' }}>{err}</T> : <ActivityIndicator color={COLORS.gold} />}
        {err ? <Btn small label="TRY AGAIN" onPress={() => void load()} /> : null}
      </View>
    );
  }
  return (
    <View style={{ gap: 12 }}>
      {err ? <T style={{ color: COLORS.red }}>{err}</T> : null}
      {CLAN_POOL_ON ? <PoolHowTo /> : null}
      {CLAN_POOL_ON ? <ClanPools key={view.clan?.id ?? 0} /> : null}
      {view.clan ? <MyClan view={view} busy={busy} act={act} /> : <FindClan view={view} busy={busy} act={act} />}
    </View>
  );
}

type ActFn = (a: Parameters<typeof clanAsk>[0], body?: Record<string, unknown>) => Promise<boolean>;

function WeekAll({ period, onPick }: { period: ClanPeriod; onPick: (p: ClanPeriod) => void }) {
  return (
    <View style={styles.periods}>
      <Choice label="THIS WEEK" on={period === 'week'} onPress={() => onPick('week')} />
      <Choice label="ALL TIME" on={period === 'all'} onPress={() => onPick('all')} />
    </View>
  );
}

function TagChip({ tag }: { tag: string }) {
  return (
    <View style={styles.tag}>
      <T v="display" style={{ fontSize: 13, lineHeight: 14, color: NAVY, letterSpacing: 1 }}>{tag}</T>
    </View>
  );
}

/* ---------- not in a clan: invites, make one, browse and apply ---------- */
function FindClan({ view, busy, act }: { view: ClanView; busy: boolean; act: ActFn }) {
  const [period, setPeriod] = useState<ClanPeriod>('week');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<ClanRow[] | null>(null);
  const [making, setMaking] = useState(false);
  const refresh = useCallback(async () => {
    const r = await clanList(period, q);
    setRows(r.ok ? r.clans : []);
  }, [period, q]);
  useEffect(() => {
    const t = setTimeout(() => void refresh(), q ? 350 : 0);
    return () => clearTimeout(t);
  }, [refresh, q]);
  const canMake = (view.level ?? 0) >= CLAN_LEVEL;
  const applied = new Set(view.applied);
  const [page, setPage] = useState<'ranks' | 'make' | 'invites'>(view.invites.length ? 'invites' : 'ranks');

  const invites = (
    <>
      {view.invites.length ? (
        <PixelBox fill="rgba(20,241,149,0.08)" hi={SOL} lo="#04060f" style={styles.box}>
          <T v="display" style={styles.h}>INVITES</T>
          {view.invites.map((c) => (
            <View key={c.id} style={styles.row}>
              <TagChip tag={c.tag} />
              <T v="bold" style={{ flex: 1 }} numberOfLines={1}>{c.name}</T>
              <Btn small kind="teal" label="JOIN" disabled={busy} onPress={() => void act('answer', { clan: c.id, yes: true })} />
              <Btn small kind="ghost" label="NO" disabled={busy} onPress={() => void act('answer', { clan: c.id, yes: false })} />
            </View>
          ))}
        </PixelBox>
      ) : PHONE_APP ? <T v="muted">No invites right now.</T> : null}
    </>
  );
  const make = (
    <>
      {making ? (
        <MakeClan busy={busy} act={act} onCancel={() => setMaking(false)} />
      ) : (
        <PixelBox fill="rgba(255,201,60,0.08)" hi={COLORS.gold} lo="#04060f" style={styles.box}>
          <T v="display" style={styles.h}>MAKE A CLAN</T>
          <T v="muted">Up to {CLAN_MAX} miners. {CLAN_POOL_ON ? 'Clans rank by the ORE their pool mines. You need 1 SOL for the pool.' : 'Clan ORE starts at 0.'}</T>
          <Btn kind="gold" label={canMake ? 'CREATE CLAN' : `REACH LEVEL ${CLAN_LEVEL}`} disabled={!canMake} onPress={() => setMaking(true)} />
        </PixelBox>
      )}
    </>
  );
  const ranks = (
      <PixelBox fill={COLORS.bg2} hi={COLORS.teal} lo="#04060f" style={[styles.box, PHONE_APP && styles.boxTight]}>
        {PHONE_APP ? null : <T v="display" style={styles.h}>CLAN RANKS</T>}
        <View style={LANDSCAPE_APP ? styles.btnRow : { gap: 10 }}>
        <View style={LANDSCAPE_APP ? { flex: 1 } : undefined}><WeekAll period={period} onPick={setPeriod} /></View>
        <TextInput
          value={q}
          onChangeText={(s) => setQ(s.replace(/[^A-Za-z0-9 ]/g, '').slice(0, 16))}
          placeholder="Search name or tag"
          placeholderTextColor={COLORS.muted}
          style={[INPUT, LANDSCAPE_APP && { flex: 1, minWidth: 0 }]}
          autoCapitalize="none"
          autoCorrect={false}
        />
        </View>
        {period === 'week' && !LANDSCAPE_APP ? <T v="tiny" style={{ color: COLORS.muted }}>Week starts Monday 00:00 UTC.</T> : null}
        {rows === null ? (
          <ActivityIndicator color={COLORS.gold} />
        ) : rows.length === 0 ? (
          <T v="muted">{q ? 'No clan by that name.' : 'No clans yet. Make the first one.'}</T>
        ) : (
          (PHONE_APP ? (draw: (c: ClanRow) => ReactNode) => <Pager key={`${period}${q}`} items={rows} per={6} gap={6} render={draw} /> : (draw: (c: ClanRow) => ReactNode) => rows.map(draw))((c) => {
            const full = c.members >= CLAN_MAX;
            const mine = applied.has(c.id);
            return (
              <View key={c.id} style={styles.row}>
                <T v="num" style={styles.rank}>#{c.rank}</T>
                <TagChip tag={c.tag} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <T v="bold" numberOfLines={1}>{c.name}</T>
                  <T v="tiny" style={{ color: COLORS.muted }}>
                    {c.members}/{CLAN_MAX} · <T v="tiny" style={{ color: COLORS.gold }}>{ore(c.ore)} ORE</T>
                  </T>
                </View>
                {mine ? (
                  <Btn small kind="ghost" label="SENT" sub="Tap to take back" disabled={busy} onPress={() => void act('unapply', { clan: c.id })} />
                ) : (
                  <Btn small label={full ? 'FULL' : 'APPLY'} disabled={busy || full} onPress={() => void act('apply', { clan: c.id })} />
                )}
              </View>
            );
          })
        )}
      </PixelBox>
  );
  if (PHONE_APP)
    return (
      <TabPage tabs={[{ id: 'ranks', label: 'CLANS' }, { id: 'make', label: 'CREATE' }, { id: 'invites', label: 'INVITES', n: view.invites.length }]} tab={page} onTab={setPage}>
        {page === 'ranks' ? ranks : page === 'make' ? make : invites}
      </TabPage>
    );
  return (
    <>
      {view.invites.length ? invites : null}
      {make}
      {ranks}
    </>
  );
}


function MakeClan({ busy, act, onCancel }: { busy: boolean; act: ActFn; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [tag, setTag] = useState('');
  const [tried, setTried] = useState(false);
  const nameErr = clanNameError(name);
  const tagErr = clanTagError(tag);
  const submit = async () => {
    setTried(true);
    if (nameErr || tagErr) return;
    if (await act('create', { name: cleanClanName(name), tag: cleanClanTag(tag) })) onCancel();
  };
  return (
    <PixelBox fill="rgba(255,201,60,0.08)" hi={COLORS.gold} lo="#04060f" style={styles.box}>
      <T v="display" style={styles.h}>NEW CLAN</T>
      <T v="label">NAME</T>
      <TextInput value={name} onChangeText={(s) => setName(s.replace(/[^A-Za-z0-9 ]/g, '').slice(0, 16))} placeholder="3-16 letters or numbers" placeholderTextColor={COLORS.muted} style={INPUT} autoCorrect={false} />
      <T v="label">TAG</T>
      <TextInput value={tag} onChangeText={(s) => setTag(s.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4))} placeholder="2-4, like ORE" placeholderTextColor={COLORS.muted} style={INPUT} autoCapitalize="characters" autoCorrect={false} />
      {tried && (nameErr || tagErr) ? <T style={{ color: COLORS.red }}>{nameErr ?? tagErr}</T> : null}
      <View style={styles.btnRow}>
        <Btn kind="gold" label="CREATE" disabled={busy} onPress={() => void submit()} style={{ flex: 1 }} />
        <Btn kind="ghost" label="CANCEL" disabled={busy} onPress={onCancel} style={{ flex: 1 }} />
      </View>
    </PixelBox>
  );
}

/** Clan ranks for the Ranks page: read-only, this week or all time. */
export function ClanBoard() {
  const [period, setPeriod] = useState<ClanPeriod>('week');
  const [rows, setRows] = useState<ClanRow[] | null>(null);
  const [wallet, setWallet] = useState(playWallet());
  const boardFit = useFit(rows?.length ?? 0, 40, 78, 2);
  useEffect(() => onPlayPass(setWallet), []);
  useEffect(() => {
    let live = true;
    setRows(null);
    if (wallet) void clanList(period, '').then((r) => live && setRows(r.ok ? r.clans : []));
    return () => { live = false; };
  }, [period, wallet]);
  if (!wallet) return <View style={{ gap: 10, alignItems: 'center' }}><T v="muted">Sign in to see clan ranks.</T><SignInBtn /></View>;
  return (
    <View style={{ gap: 10 }}>
      <WeekAll period={period} onPick={setPeriod} />
      <T v="tiny" style={{ color: COLORS.muted }}>ORE mined by each clan's pool{period === 'week' ? ' since Monday 00:00 UTC' : ''}.</T>
      {rows === null ? <ActivityIndicator color={COLORS.gold} /> : rows.length === 0 ? <T v="muted">No clans yet.</T> : (PHONE_APP ? (draw: (c: ClanRow) => ReactNode) => <Pager key={period} items={rows} per={boardFit} gap={6} render={draw} /> : (draw: (c: ClanRow) => ReactNode) => rows.map(draw))((c) => (
        <View key={c.id} style={styles.row}>
          <T v="num" style={styles.rank}>#{c.rank}</T>
          <TagChip tag={c.tag} />
          <T v="bold" style={{ flex: 1 }} numberOfLines={1}>{c.name}</T>
          <T v="tiny" style={{ color: COLORS.muted }}>{c.members}/{CLAN_MAX}</T>
          <T v="num" style={{ color: COLORS.gold }}>{ore(c.ore)}</T>
        </View>
      ))}
    </View>
  );
}

/* ---------- in a clan ---------- */
function MyClan({ view, busy, act }: { view: ClanView; busy: boolean; act: ActFn }) {
  const clan = view.clan!;
  const members = view.members ?? [];
  const [period, setPeriod] = useState<ClanPeriod>('week');
  const [invite, setInvite] = useState('');
  const [sure, setSure] = useState(false);
  // a clan's ORE is only what its pool mined (gali_clan_board)
  const [poolOre, setPoolOre] = useState(0);
  useEffect(() => {
    let live = true;
    void clanList(period, clan.tag).then((r) => live && r.ok && setPoolOre(Number(r.clans.find((c) => c.id === clan.id)?.ore) || 0));
    return () => { live = false; };
  }, [period, clan.id, clan.tag, view]);
  const total = poolOre;
  const rank = period === 'week' ? clan.rankWeek : clan.rankAll;
  const memberFit = useFit(members.length, 41, 28, 2);
  const sorted = [...members].sort((a, b) => (period === 'week' ? b.week - a.week : b.total - a.total));
  const apps = (view.requests ?? []).filter((r) => r.kind === 'apply');
  const invited = (view.requests ?? []).filter((r) => r.kind === 'invite');
  const alone = members.length <= 1;
  const [page, setPage] = useState<'clan' | 'members' | 'invite'>('clan');

  const info = (
      <PixelBox fill="rgba(255,201,60,0.08)" hi={COLORS.gold} lo="#04060f" style={styles.box}>
        <View style={styles.row}>
          <TagChip tag={clan.tag} />
          <T v="display" style={{ fontSize: 24, lineHeight: 26, color: COLORS.gold, flex: 1 }} numberOfLines={1}>{clan.name}</T>
        </View>
        <WeekAll period={period} onPick={setPeriod} />
        <View style={styles.stats}>
          <Stat label="RANK" value={`#${rank ?? '-'}`} color={COLORS.teal} />
          <Stat label="ORE" value={ore(total)} color={COLORS.gold} />
          <Stat label="MEMBERS" value={`${members.length}/${CLAN_MAX}`} color={SOL} />
        </View>
        {period === 'week' ? <T v="tiny" style={{ color: COLORS.muted }}>Week starts Monday 00:00 UTC.</T> : null}
      </PixelBox>
  );
  const people = (
      <PixelBox fill={COLORS.bg2} hi={COLORS.teal} lo="#04060f" style={[styles.box, PHONE_APP && styles.boxTight]}>
        {PHONE_APP ? null : <T v="display" style={styles.h}>MEMBERS</T>}
        {(PHONE_APP ? (draw: (m: (typeof sorted)[number]) => ReactNode) => <Pager items={sorted} per={memberFit} gap={4} render={draw} /> : (draw: (m: (typeof sorted)[number]) => ReactNode) => <Grid gap={10}>{sorted.map(draw)}</Grid>)((m) => (
          <View key={m.wallet} style={[styles.row, PHONE_APP && styles.rowTight]}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T v="bold" numberOfLines={1} style={m.me ? { color: COLORS.teal } : undefined}>
                {m.name || `${m.wallet.slice(0, 4)}…${m.wallet.slice(-4)}`}{m.owner ? '  ★ OWNER' : ''}
              </T>
              <T v="tiny" style={{ color: COLORS.muted }}>Level {m.level}</T>
            </View>
            {clan.owner && !m.me ? <Btn small kind="red" label="KICK" disabled={busy} onPress={() => void act('kick', { wallet: m.wallet })} /> : null}
          </View>
        ))}
      </PixelBox>
  );
  const asks = clan.owner ? (
        <PixelBox fill="rgba(20,241,149,0.06)" hi={SOL} lo="#04060f" style={styles.box}>
          <T v="display" style={styles.h}>INVITE</T>
          <View style={styles.btnRow}>
            <TextInput value={invite} onChangeText={(s) => setInvite(s.slice(0, 24))} placeholder="Gali name" placeholderTextColor={COLORS.muted} style={[INPUT, { flex: 1, minWidth: 0 }]} autoCapitalize="none" autoCorrect={false} />
            <Btn kind="teal" label="SEND" disabled={busy || !invite.trim() || members.length >= CLAN_MAX} onPress={() => void act('invite', { name: invite.trim() }).then((ok) => ok && setInvite(''))} />
          </View>
          {(PHONE_APP ? (draw: (r: ClanRequest) => ReactNode) => <Pager items={invited} per={LANDSCAPE_APP ? 2 : 4} render={draw} /> : (draw: (r: ClanRequest) => ReactNode) => invited.map(draw))((r) => (
            <View key={r.wallet} style={styles.row}>
              <T style={{ flex: 1 }} numberOfLines={1}>{r.name || r.wallet.slice(0, 6)} <T v="tiny" style={{ color: COLORS.muted }}>invited</T></T>
              <Btn small kind="ghost" label="CANCEL" disabled={busy} onPress={() => void act('review', { wallet: r.wallet, yes: false })} />
            </View>
          ))}
          <T v="display" style={[styles.h, { marginTop: 6 }]}>REQUESTS</T>
          {apps.length === 0 ? <T v="muted">No requests right now.</T> : (PHONE_APP ? (draw: (r: ClanRequest) => ReactNode) => <Pager items={apps} per={LANDSCAPE_APP ? 2 : 4} render={draw} /> : (draw: (r: ClanRequest) => ReactNode) => apps.map(draw))((r) => (
            <View key={r.wallet} style={styles.row}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T v="bold" numberOfLines={1}>{r.name || r.wallet.slice(0, 6)}</T>
                <T v="tiny" style={{ color: COLORS.muted }}>Level {r.level}</T>
              </View>
              <Btn small kind="teal" label="OK" disabled={busy || members.length >= CLAN_MAX} onPress={() => void act('review', { wallet: r.wallet, yes: true })} />
              <Btn small kind="ghost" label="NO" disabled={busy} onPress={() => void act('review', { wallet: r.wallet, yes: false })} />
            </View>
          ))}
        </PixelBox>
      ) : null;
  const leave = sure ? (
        <PixelBox fill="rgba(255,77,94,0.08)" hi={COLORS.red} lo="#04060f" style={styles.box}>
          <T>{clan.owner ? (alone ? 'You are alone, so the clan will be deleted.' : 'The longest member becomes the owner.') : 'Leave this clan?'}</T>
          <View style={styles.btnRow}>
            <Btn kind="red" label="LEAVE" disabled={busy} onPress={() => void act('leave').then(() => setSure(false))} style={{ flex: 1 }} />
            <Btn kind="ghost" label="STAY" disabled={busy} onPress={() => setSure(false)} style={{ flex: 1 }} />
          </View>
        </PixelBox>
      ) : (
        <Btn kind="ghost" label="LEAVE CLAN" disabled={busy} onPress={() => setSure(true)} />
      );
  if (PHONE_APP)
    return (
      <TabPage
        tabs={[{ id: 'clan', label: 'CLAN' }, { id: 'members', label: 'MEMBERS', n: members.length }, ...(clan.owner ? [{ id: 'invite' as const, label: 'INVITE', n: apps.length }] : [])]}
        tab={page}
        onTab={setPage}
      >
        {page === 'clan' ? (
          <>
            {info}
            {leave}
          </>
        ) : page === 'members' ? people : asks}
      </TabPage>
    );
  return (
    <>
      {info}
      {people}
      {asks}
      {leave}
    </>
  );
}

function Stat({ label, value, color }: { label: string; value: string; color: string }) {
  return (
    <View style={styles.stat}>
      <T v="tiny" style={{ color: COLORS.muted }}>{label}</T>
      <T v="display" style={{ fontSize: 20, lineHeight: 22, color }} numberOfLines={1}>{value}</T>
    </View>
  );
}

const styles = StyleSheet.create({
  periods: { flexDirection: 'row', gap: 6 },
  soon: { position: 'absolute', right: 3, top: -6, backgroundColor: COLORS.gold, paddingHorizontal: 4, paddingVertical: 1 },
  soonInline: { backgroundColor: COLORS.gold, paddingHorizontal: 10, paddingVertical: 4 },
  soonCard: { alignItems: 'center', gap: LANDSCAPE_APP ? 8 : 12, paddingVertical: LANDSCAPE_APP ? 14 : 36, paddingHorizontal: 20 },
  box: { gap: LANDSCAPE_APP ? 7 : 10, padding: LANDSCAPE_APP ? 10 : 14 },
  boxTight: { gap: 8, padding: 10 },
  rowTight: { minHeight: 38 },
  h: { fontSize: 18, lineHeight: 20, color: COLORS.text, letterSpacing: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  btnRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  rank: { width: 34, color: COLORS.teal },
  tag: { backgroundColor: COLORS.gold, paddingHorizontal: 6, paddingVertical: 3 },
  stats: { flexDirection: 'row', gap: 8 },
  stat: { flex: 1, minWidth: 0, gap: 2, padding: 8, backgroundColor: 'rgba(7,13,32,0.6)' },
});
