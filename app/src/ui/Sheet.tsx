import { useBrawl } from '../game/brawl';
import { PixSwitch } from './PixSwitch';
import { FEATURE_GALI_PROGRAM } from '../config/features';
import { useEffect, useState, type ReactNode } from 'react';
import { BackHandler, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ACHIEVEMENTS, BOOST_TIERS, COLORS, levelFromXp, galiDay, MOTHERLODE_ODDS, MOTHERLODE_POINTS,
  BLOCKS, MOTHERLODE_POOL_SHARE, QUESTS, usd, SEASON,
} from '../game/constants';
import { isLive, isOnChain, useGame, useLevelXp, usePoints } from '../game/store';
import { chainReady, CLUSTER, oreLive, PROGRAM_ID_STR, short, SKR_MINT_STR, type BoardRound } from '../chain/light';
import { PERIOD_WORDS, useMinerRanks, type Period } from '../game/ranks';
import { tierOf, useFcRank } from '../game/brawl2/rank';
import { ClanBoard, Clans, PeriodPicker } from './Clans';
import { loadBoard, loadChain } from '../chain/lazy';
import { ADMIN_FEE, fmtOreAmt, fmtSol, POT_FEE, practiceMotherlode, practiceOreMotherlode, simPot, soloMask } from '../game/pot';
import { Bar, Btn, Card, Choice, FocusRing, Frame, IconBtn, INPUT, Kbd, PixelBox, Pill, T, U } from './kit';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { reloadAppAsync } from 'expo';
import { lockScreen, ORIENT_KEY, type Orient } from '../boot';
import { PixIcon } from './PixIcon';
import { GUTTER, LANDSCAPE_APP, PHONE_APP, POP_H, RAIL_W, useLayout } from './layout';
import { BAR_H, SHEET_TITLE, TAB_PIX, TabBar, type SheetTab } from './TabBar';
import { BackPill } from './Lobby';
import { Inventory } from './Inventory';
import { RoundNowList } from './Dock';
import { MilestoneQuests } from './Milestones';
import { RewardsRow } from './Rewards';
import { OneOreRow } from './OneOre';
import { useNft } from '../game/nft';
import { useOreHits, type OreHit } from '../game/oreHits';
import { MyWalletBtn } from './MyWallet';
import { ReportBugRow } from './ReportBug';
import { ReportPlayerRow } from './ReportPlayer';
import { InviteFriends } from './InviteFriends';
import { Grid, Pager, TabPage, UPRIGHT, useFit } from './phone';
import { refreshMarket, useOreStats } from '../game/oreStats';
import { useName, useRename } from '../game/username';
import { OneOreBadge } from './OneOreBadge';

const ORE_PROGRAM_STR = 'oreV3EG1i9BEgiAJ8b177Z2S2rMarzak4NMv1kULvWv';

/** One page per bottom-bar tab. The bar is drawn inside the sheet too, so switching pages is one tap. */
export function Sheet({ tab, onTab }: { tab: SheetTab | null; onTab: (t: SheetTab | null) => void }) {
  const insets = useSafeAreaInsets();
  const { desktop, w, h } = useLayout();
  const close = () => onTab(null);
  // the sideways phone draws its pages in the game's own window (no Modal), so Android's back button closes them here
  useEffect(() => {
    if (!LANDSCAPE_APP || tab === null) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onTab(null);
      return true;
    });
    return () => sub.remove();
  }, [tab, onTab]);
  const head = (
    <View style={[styles.sheetHead, LANDSCAPE_APP && { paddingTop: 0, paddingBottom: 4 }]}>
      {tab ? <PixIcon name={TAB_PIX[tab]} size={LANDSCAPE_APP ? 22 : 32} /> : null}
      <T v="display" style={{ fontSize: LANDSCAPE_APP ? 21 : 30, lineHeight: LANDSCAPE_APP ? 22 : 32, letterSpacing: 1, flex: 1 }}>
        {tab ? SHEET_TITLE[tab].toUpperCase() : ''}
      </T>
      {tab === 'me' ? <ScreenSwitch /> : null}
      <IconBtn onPress={close} label="Close" kbd="ESC">
        <PixIcon name="close" size={18} />
      </IconBtn>
    </View>
  );
  const body = (
    <ScrollView style={LANDSCAPE_APP ? { flexGrow: 0, flexShrink: 1 } : undefined} contentContainerStyle={LANDSCAPE_APP ? { paddingHorizontal: 12, paddingVertical: 8, gap: 8 } : PHONE_APP ? { padding: 12, gap: 10 } : { padding: 16, gap: 12 }} showsVerticalScrollIndicator>
      {tab === 'quests' && <Quests />}
      {tab === 'rounds' && <Rounds />}
      {tab === 'bag' && <Inventory />}
      {tab === 'skr' && FEATURE_GALI_PROGRAM && <SkrTab />}
      {tab === 'ranks' && <Ranks />}
      {tab === 'clans' && <Clans />}
      {tab === 'me' && <Me />}
    </ScrollView>
  );
  if (desktop) {
    // a window beside the rail; the map stays visible to its right
    const width = LANDSCAPE_APP ? Math.min(660, w - RAIL_W - GUTTER * 3) : Math.min(600, w - RAIL_W - GUTTER * 3);
    // a phone held sideways: a card in the middle, as tall as its page needs. Drawn in the game's own window, not a
    // Modal: a Modal is a second Android window that ignores the camera-cutout inset the game window keeps, so its copy
    // of the rail sat beside the game's rail as a ghost. In the same window the copy lands exactly on top of it.
    if (LANDSCAPE_APP) {
      if (tab === null) return null;
      return (
        <View style={[StyleSheet.absoluteFill, styles.landLayer]} pointerEvents="box-none">
          <Pressable style={styles.deskScrim} onPress={close} accessibilityLabel="Close" />
          <View style={styles.landAt} pointerEvents="box-none">
            <Frame style={{ width, maxHeight: Math.floor(h * POP_H), paddingTop: 6 }}>
              <View style={{ paddingHorizontal: 16 }}>{head}</View>
              {body}
            </Frame>
          </View>
          <TabBar active={tab} onTab={onTab} inSheet />
        </View>
      );
    }
    return (
      <Modal visible={tab !== null} animationType="fade" transparent onRequestClose={close}>
        <Pressable style={styles.deskScrim} onPress={close} accessibilityLabel="Close" />
        <View style={[styles.deskSheet, { left: RAIL_W + GUTTER, width }]}>
          <Frame style={{ flex: 1, paddingTop: 14 }}>
            <View style={{ paddingHorizontal: 16 }}>{head}</View>
            {body}
          </Frame>
        </View>
        <TabBar active={tab} onTab={onTab} inSheet />
      </Modal>
    );
  }
  return (
    <Modal visible={tab !== null} animationType="slide" transparent onRequestClose={close}>
      <Pressable style={styles.scrim} onPress={close} />
      <View style={[styles.sheet, PHONE_APP && { maxHeight: '92%' }, { paddingBottom: BAR_H + insets.bottom + 8 }]}>
        <View pointerEvents="none" style={styles.sheetBg}>
          <View style={styles.sheetEdge} />
          <View style={styles.sheetHi} />
        </View>
        <View style={styles.grabber} />
        <View style={{ paddingHorizontal: 16 }}>{head}</View>
        {body}
      </View>
      <TabBar active={tab} onTab={onTab} inSheet />
    </Modal>
  );
}

/** A pixel on/off switch. */
function Quests() {
  const save = useGame((s) => s.save);
  const claim = useGame((s) => s.claimQuest);
  const owner = useGame((s) => s.wallet.owner);
  const refreshNft = useNft((s) => s.refresh);
  useEffect(() => {
    void refreshNft(owner);
  }, [owner, refreshNft]);
  const today = save.questDay === galiDay();
  const days = Math.max(0, Math.ceil((SEASON.endsAt - Date.now()) / 86_400_000));
  const [page, setPage] = useState<'daily' | 'items' | 'badges'>('daily');
  const questFit = useFit(QUESTS.length, LANDSCAPE_APP ? 49 : 54, LANDSCAPE_APP ? 20 : 24, 2);
  const badgeFit = useFit(ACHIEVEMENTS.length, 46, 0, 2);
  const season = (
      <Card glow={COLORS.teal}>
        <T v="label">{SEASON.name}</T>
        <T v="bold" style={{ marginTop: 4 }}>
          Ends in {days} days.{FEATURE_GALI_PROGRAM ? ' Top miners by points take the season crown.' : ''}
        </T>
      </Card>
  );
  const daily = (
    <>
      <T v="label" style={{ marginTop: 6 }}>
        Daily quests · {QUESTS.filter((q) => today && save.questClaimed.includes(q.id)).length}/{QUESTS.length} done · new ones at 00:00 UTC
      </T>
      <Grid gap={LANDSCAPE_APP ? 6 : 12}>
      {QUESTS.map((q) => {
        const prog = today ? save.questProgress[q.id] ?? 0 : 0;
        const done = prog >= q.target;
        const claimed = today && save.questClaimed.includes(q.id);
        return (
          <Card key={q.id} style={[styles.rowCard, claimed && { opacity: 0.5 }]}>
            <PixIcon name={q.icon} size={26} />
            <View style={{ flex: 1, gap: 5 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <T v="bold" style={{ flexShrink: 1 }}>{q.label}</T>
                <Pill text={q.where} color="rgba(61,224,200,0.16)" fg={COLORS.teal} />
              </View>
              <Bar pct={(prog / q.target) * 100} colors={[COLORS.pink, COLORS.gold]} />
              <T v="muted">
                {Math.min(prog, q.target)}/{q.target} · +{q.rewardXp} XP
              </T>
            </View>
            <Btn small kind={done && !claimed ? 'gold' : 'plain'} label={claimed ? 'Done' : done ? 'Claim' : `${Math.round((Math.min(prog, q.target) / q.target) * 100)}%`} disabled={!done || claimed} onPress={() => claim(q.id)} style={{ minWidth: 84, alignSelf: 'center' }} />
          </Card>
        );
      })}
      </Grid>
    </>
  );
  // upright phone: one line a quest, so the whole day fits on one page
  const dailySlim = (
    <>
      <RewardsRow />
      <OneOreRow />
      <T v="label">
        {QUESTS.filter((q) => today && save.questClaimed.includes(q.id)).length}/{QUESTS.length} done · new ones at 00:00 UTC
      </T>
      <Pager
        items={QUESTS}
        per={questFit}
        gap={6}
        render={(q) => {
          const prog = today ? save.questProgress[q.id] ?? 0 : 0;
          const done = prog >= q.target;
          const claimed = today && save.questClaimed.includes(q.id);
          return (
            <PixelBox key={q.id} fill="rgba(9,14,34,0.9)" hi={done && !claimed ? COLORS.gold : '#22356f'} lo="#04060f" style={[styles.slimRow, LANDSCAPE_APP && { height: 43 }, claimed && { opacity: 0.5 }]}>
              <PixIcon name={q.icon} size={22} />
              <View style={{ flex: 1, minWidth: 0, gap: LANDSCAPE_APP ? 2 : 5 }}>
                <T v="bold" numberOfLines={LANDSCAPE_APP ? 2 : 1} style={LANDSCAPE_APP ? { fontSize: 11, lineHeight: 11 } : { fontSize: 13, lineHeight: 16 }}>{q.label}</T>
                <Bar pct={(prog / q.target) * 100} colors={[COLORS.pink, COLORS.gold]} />
              </View>
              {done && !claimed ? (
                <Btn small kind="gold" label="Claim" onPress={() => claim(q.id)} />
              ) : (
                <View style={{ width: 56, alignItems: 'flex-end' }}>
                  <T v="display" style={{ fontSize: 16, lineHeight: 17, color: claimed ? COLORS.green : COLORS.gold }}>{claimed ? 'DONE' : `+${q.rewardXp} XP`}</T>
                  <T v="muted" style={{ fontSize: 12, lineHeight: 14 }}>{Math.min(prog, q.target)}/{q.target}</T>
                </View>
              )}
            </PixelBox>
          );
        }}
      />
    </>
  );
  const badgesSlim = (
    <Pager
      items={ACHIEVEMENTS}
      per={badgeFit}
      gap={6}
      render={(a) => {
        const got = save.achievements.includes(a.id);
        return (
          <PixelBox key={a.id} fill={got ? 'rgba(255,201,60,0.12)' : 'rgba(9,14,34,0.9)'} hi={got ? COLORS.gold : '#22356f'} lo="#04060f" style={[styles.slimRow, { height: 40 }, !got && { opacity: 0.75 }]}>
            <PixIcon name={got ? 'medal' : 'lock'} size={20} />
            <T v="display" numberOfLines={1} style={{ fontSize: 17, lineHeight: 18, color: got ? COLORS.gold : COLORS.text }}>{a.label}</T>
            <T v="muted" numberOfLines={1} style={{ flex: 1, fontSize: 12, textAlign: 'right' }}>{a.desc}</T>
          </PixelBox>
        );
      }}
    />
  );
  const badges = (
      <View style={styles.grid}>
        {ACHIEVEMENTS.map((a) => {
          const got = save.achievements.includes(a.id);
          return (
            <PixelBox key={a.id} fill={got ? 'rgba(255,201,60,0.12)' : 'rgba(9,14,34,0.9)'} hi={got ? COLORS.gold : '#22356f'} lo="#04060f" style={[styles.badge, LANDSCAPE_APP && styles.badgeWide, !got && { opacity: 0.75 }]}>
              <PixIcon name={got ? 'medal' : 'lock'} size={32} />
              <T v="display" style={{ fontSize: 18, lineHeight: 19, color: got ? COLORS.gold : COLORS.text }}>{a.label}</T>
              <T v="muted">{a.desc}</T>
            </PixelBox>
          );
        })}
      </View>
  );
  if (PHONE_APP)
    return (
      <TabPage
        tabs={[
          { id: 'daily', label: 'DAILY' },
          { id: 'items', label: 'FREE ITEMS' },
          { id: 'badges', label: 'BADGES' },
        ]}
        tab={page}
        onTab={setPage}
      >
        {page === 'daily' ? dailySlim : page === 'items' ? <MilestoneQuests /> : badgesSlim}
      </TabPage>
    );
  return (
    <>
      {season}
      <RewardsRow />
      <OneOreRow />
      <MilestoneQuests />
      {daily}
      <T v="label" style={{ marginTop: 6 }}>
        Achievements
      </T>
      {badges}
    </>
  );
}


function MotherlodeCard() {
  const owner = useGame((s) => s.wallet.owner);
  const live = useGame(isOnChain);
  // ORE live mode with Gali's own program off: there is no SKR pool on chain
  const noPool = useGame(isLive) && !chainReady;
  const skrPool = useGame((s) => (live ? s.wallet.pool : practiceMotherlode(s.roundId)));
  const orePool = useGame((s) => (live ? s.wallet.orePool : practiceOreMotherlode(s.roundId)));
  const won = useGame((s) => s.wallet.player?.skrWon ?? 0);
  return (
    <Card glow={COLORS.teal}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <PixIcon name="ore" size={18} />
        <T v="label">Two motherlodes, one hit{live ? '' : ' (practice)'}</T>
      </View>
      <View style={{ flexDirection: 'row', gap: 18, marginVertical: 4 }}>
        <View>
          <T v="display" style={{ fontSize: 30, color: COLORS.teal }}>
            {orePool.toLocaleString(undefined, { maximumFractionDigits: 1 })} ORE
          </T>
          <T v="muted" style={{ fontSize: 11 }}>
            ORE&apos;S MOTHERLODE
          </T>
        </View>
        <View>
          <T v="display" style={{ fontSize: 30, color: COLORS.gold }}>
            {noPool ? 'SOON' : `${Math.floor(skrPool).toLocaleString()} SKR`}
          </T>
          <T v="muted" style={{ fontSize: 11 }}>
            {noPool ? "GALI'S SKR POOL · NOT LIVE YET" : `GALI'S SKR POOL · ~${usd(skrPool)}`}
          </T>
        </View>
      </View>
      <T>
        ORE adds 0.2 ORE to its motherlode every round. 1 round in {MOTHERLODE_ODDS} it hits, and the whole pool goes to the miners on the gold spot, split by their SOL there.
      </T>
      <T style={{ marginTop: 6 }}>
        Gali pays its SKR pool in the same round, to the same winners, split the same way, plus {MOTHERLODE_POINTS.toLocaleString()} bonus points each. An early hit pays less; a late one pays more.
      </T>
      <T v="muted" style={{ marginTop: 6 }}>
        The SKR pool fills from {Math.round(MOTHERLODE_POOL_SHARE * 100)}% of every gear sale, and anyone can top it up. Gali never mints SKR: the pool is filled by the people chasing it.{owner && won > 0 ? ` You've won ${won.toLocaleString()} SKR.` : ''}
      </T>
    </Card>
  );
}

function SkrTab() {
  const w = useGame((s) => s.wallet);
  const { stake, unstake, connect } = useGame.getState();
  const [amt, setAmt] = useState('1000');
  const stakedAmt = w.player?.stakedSkr ?? 0;
  const tier = [...BOOST_TIERS].reverse().find((t) => stakedAmt >= t.min)!;
  const next = BOOST_TIERS.find((t) => t.min > stakedAmt);
  if (!w.owner)
    return (
      <>
      <Card glow={COLORS.skr}>
        <T v="display" style={{ fontSize: 22 }}>
          Stake SKR, score harder
        </T>
        <T style={{ marginVertical: 8 }}>Stake SKR in the Gali vault to boost every win: 1.25x at 5,000 SKR (~$90), 1.5x at 50,000 SKR (~$900). Unstake any time.</T>
        <Btn kind="skr" label="Connect wallet" onPress={() => void connect()} />
      </Card>
      <MotherlodeCard />
      </>
    );
  const n = Number(amt) || 0;
  return (
    <>
      <Card glow={COLORS.skr}>
        <T v="label">Your boost</T>
        <T v="display" style={{ fontSize: 34, color: COLORS.skr }}>
          {tier.bps / 10_000}x
        </T>
        <T>
          {stakedAmt.toLocaleString()} SKR staked · {w.skr.toLocaleString()} SKR in wallet
        </T>
        {next ? (
          <View style={{ marginTop: 8, gap: 4 }}>
            <Bar pct={(stakedAmt / next.min) * 100} colors={['#9fd65a', COLORS.skr]} />
            <T v="muted">
              {(next.min - stakedAmt).toLocaleString()} more SKR for {next.label}
            </T>
          </View>
        ) : null}
      </Card>
      <Card>
        <T v="label">Amount</T>
        <TextInput
          id="stake-amount"
          value={amt}
          onChangeText={(v) => setAmt(v.replace(/[^0-9.]/g, ''))}
          keyboardType="numeric"
          style={[INPUT, { marginTop: 6, fontFamily: 'Jersey15_400Regular', fontSize: 24, height: 50 }]}
          placeholderTextColor={COLORS.muted}
        />
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
          <Btn kind="skr" label="Stake" style={{ flex: 1 }} disabled={n <= 0 || n > w.skr} onPress={() => void stake(n)} />
          <Btn label="Unstake" style={{ flex: 1 }} disabled={n <= 0 || n > stakedAmt} onPress={() => void unstake(n)} />
        </View>
      </Card>
      {BOOST_TIERS.slice(1).map((t) => (
        <Card key={t.min} style={styles.rowCard}>
          <T v="display" style={{ fontSize: 22, color: stakedAmt >= t.min ? COLORS.skr : COLORS.muted }}>
            {t.bps / 10_000}x
          </T>
          <T style={{ flex: 1 }}>Stake {t.min.toLocaleString()} SKR</T>
          {stakedAmt >= t.min ? <Pill text="ACTIVE" color={COLORS.skr} fg="#1b2a00" /> : null}
        </Card>
      ))}
      <T v="muted">
        {CLUSTER === 'devnet' ? `Devnet build uses a test SKR mint (${short(SKR_MINT_STR)}). ` : ''}SKR is the native asset of the Solana Mobile ecosystem.
      </T>
      <MotherlodeCard />
    </>
  );
}

const BOT_NAMES = ['Batu', 'Emas', 'Intan', 'Perak', 'Kilat', 'Rimba', 'Sagu', 'Tembaga'];
/** Practice mode: stand-in history built from the same simulated crowd the map shows. */
function practiceRounds(before: number, n: number): BoardRound[] {
  return [...Array(n).keys()].map((k) => {
    const id = before - 1 - k;
    const h = (Math.imul(id, 2654435761) >>> 0) / 4294967296;
    const winning = Math.floor(h * BLOCKS);
    const pot = simPot(id, 1);
    const split = (soloMask(id) & (1 << winning)) === 0;
    const motherlode = Math.floor(h * 1e6) % MOTHERLODE_ODDS === 0;
    const fees = pot.perBlock.reduce((sum, d, i) => sum + d * ADMIN_FEE + (i === winning ? 0 : d * (1 - ADMIN_FEE) * POT_FEE), 0);
    return {
      roundId: id,
      winning,
      perSquare: pot.perBlock,
      total: pot.total,
      returned: pot.total - fees,
      fees,
      oreReward: pot.perBlock[winning] > 0 ? 1 : 0,
      motherlodeOre: motherlode ? practiceOreMotherlode(id) : 0,
      motherlode,
      split,
      winner: split ? null : `${BOT_NAMES[Math.floor(h * 97) % BOT_NAMES.length]}-bot`,
      miners: pot.miners,
      settled: true,
    };
  });
}

const hitAgo = (iso: string) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};
/** Every Gali miner's solo wins and motherlode hits, newest first (recorded by the server from ORE's accounts). */
function BigHits({ owner }: { owner: string | null }) {
  const { hits, status, load } = useOreHits();
  // one list at a time: your own hits, or every other Gali miner's
  const [view, setView] = useState<'you' | 'all'>('all');
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(true), 90_000);
    return () => clearInterval(id);
  }, [load]);
  const solo = hits.filter((h) => h.kind === 'solo');
  const lode = hits.filter((h) => h.kind === 'motherlode');
  const list = hits;
  // your own hits first, then everyone else's
  const mineList = owner ? list.filter((h) => h.wallet === owner) : [];
  const others = list.filter((h) => h.wallet !== owner);
  // every hit at once: the sheet scrolls
  const mineShown = mineList;
  const shown = others;
  const who = (h: OreHit) => (h.wallet === owner ? 'You' : h.name || short(h.wallet));
  // what a hit brought in, in dollars at today's prices: its ORE plus the SOL that came back
  const market = useOreStats((s) => s.market);
  useEffect(() => {
    void refreshMarket();
  }, []);
  const usdOf = (h: OreHit) => {
    if (h.ore === null || !market?.oreUsd) return null;
    return h.ore * market.oreUsd + (h.solBack ?? 0) * (market.solUsd ?? 0);
  };
  const usd = (n: number) => `$${n >= 1000 ? Math.round(n).toLocaleString() : n.toFixed(2)}`;
  const hitFit = useFit(view === 'you' ? mineList.length : others.length, 47, 120, 2);
  const listed = (l: OreHit[]) => (PHONE_APP ? <Pager key={view} items={l} per={hitFit} gap={3} render={row} /> : <Grid gap={3}>{l.map(row)}</Grid>);
  const row = (h: OreHit) => {
            const mine = h.wallet === owner;
            const lodeHit = h.kind === 'motherlode';
            return (
              <PixelBox key={`${h.roundId}-${h.kind}-${h.wallet}`} fill="rgba(9,14,34,0.9)" hi={mine ? COLORS.gold : lodeHit ? COLORS.teal : '#22356f'} lo="#04060f" u={1.5} style={styles.hitRow}>
                {/* one line: who, what it was worth, the ORE; a second small line with the round and the SOL */}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <PixIcon name={lodeHit ? 'gem' : 'star'} size={14} />
                  <T v="bold" style={{ flex: 1, fontSize: 13, color: mine ? COLORS.gold : COLORS.text }} numberOfLines={1}>
                    {who(h)}
                  </T>
                  {usdOf(h) !== null ? (
                    <T v="display" style={{ fontSize: 17, lineHeight: 18, color: COLORS.green, fontVariant: ['tabular-nums'] }}>≈ {usd(usdOf(h)!)}</T>
                  ) : null}
                  <T v="display" style={{ fontSize: 15, lineHeight: 18, minWidth: 64, textAlign: 'right', color: lodeHit ? COLORS.teal : COLORS.gold, fontVariant: ['tabular-nums'] }}>
                    {h.ore === null ? '…' : `${fmtOreAmt(h.ore)} ORE`}
                  </T>
                </View>
                <T v="muted" style={styles.hitMeta} numberOfLines={1}>
                  {lodeHit ? `Motherlode${h.share !== null && h.share < 1 ? ` ${(h.share * 100).toFixed(h.share < 0.01 ? 2 : 1)}%` : ''}` : 'Solo win'} · #{(h.roundId % 100000).toLocaleString()} · {h.approx ? '~' : ''}
                  {hitAgo(h.at)}
                  {h.solIn !== null && h.solBack !== null ? ` · ${fmtSol(h.solIn)} → ${h.solExact ? '' : '~'}${fmtSol(h.solBack)} SOL` : ''}
                </T>
              </PixelBox>
            );
          };
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <PixIcon name="trophy" size={20} />
        <T v="label" style={{ flex: 1 }}>
          Gali big hits
        </T>
        <T v="muted" style={{ fontSize: 12 }}>
          {solo.length} solo · {lode.length} motherlode
        </T>
      </View>
      {PHONE_APP ? null : <T v="muted" style={{ marginTop: 4 }}>
        Rounds mined in Gali where a miner took the whole ORE on a ★ solo spot, or was on the gold spot for a motherlode. Dollar amounts: the ORE plus the SOL that came back, at today's prices.
      </T>}
      {status === 'loading' && !hits.length ? (
        <T v="muted" style={{ marginTop: 8 }}>
          Loading…
        </T>
      ) : status === 'error' && !hits.length ? (
        <T v="muted" style={{ marginTop: 8 }}>
          Could not load the big hits. Tap Refresh below to try again.
        </T>
      ) : (
        <>
          <View style={{ flexDirection: 'row', gap: 6, marginTop: 10, marginBottom: 8 }}>
            <Choice label={`You · ${mineList.length}`} on={view === 'you'} onPress={() => setView('you')} />
            <Choice label={`All Gali miners · ${others.length}`} on={view === 'all'} onPress={() => setView('all')} />
          </View>
          {view === 'you' ? (
            <>
              {!owner ? (
                <T v="muted">Connect your wallet to see your own big hits.</T>
              ) : !mineList.length ? (
                <T v="muted">No big hits for you yet. Take a ★ solo spot and the whole ORE can be yours, or be on the gold spot when a motherlode hits.</T>
              ) : (
                listed(mineShown)
              )}
            </>
          ) : (
            <>
              {!others.length ? <T v="muted">Nothing yet. The first solo win shows up here.</T> : listed(shown)}
            </>
          )}
        </>
      )}
    </Card>
  );
}

type RoundsTab = 'past' | 'hits' | 'now';
const ROUNDS_TAB_KEY = 'gali-rounds-tab-v1';
/** The page ROUNDS was last left on: kept while the game is open, and on the device for next time. */
let lastRoundsTab: RoundsTab | null = null;
/** ROUNDS: everyone in the round being played now, past rounds, and big hits (solo 1 ORE and motherlodes). */
function Rounds() {
  const owner = useGame((s) => s.wallet.owner);
  const [tab, setTab] = useState<RoundsTab>(lastRoundsTab ?? 'now');
  useEffect(() => {
    if (lastRoundsTab) return;
    let live = true;
    void AsyncStorage.getItem(ROUNDS_TAB_KEY).then((v) => {
      if (!live || lastRoundsTab || (v !== 'now' && v !== 'past' && v !== 'hits')) return;
      lastRoundsTab = v;
      setTab(v);
    }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  const open = (k: RoundsTab) => {
    lastRoundsTab = k;
    setTab(k);
    AsyncStorage.setItem(ROUNDS_TAB_KEY, k).catch(() => undefined);
  };
  const body = tab === 'past' ? <PastRounds /> : tab === 'hits' ? <BigHits owner={owner} /> : <Card><RoundNowList owner={owner} /></Card>;
  if (LANDSCAPE_APP)
    return (
      <TabPage tabs={[{ id: 'now', label: 'NOW' }, { id: 'past', label: 'PAST' }, { id: 'hits', label: 'BIG HITS' }]} tab={tab} onTab={open}>
        {body}
      </TabPage>
    );
  return (
    <>
      <View style={{ flexDirection: 'row', gap: 6 }}>
        {(
          [
            ['now', 'CURRENT ROUND'],
            ['past', 'PAST ROUNDS'],
            ['hits', 'BIG HITS'],
          ] as [RoundsTab, string][]
        ).map(([k, label]) => (
          <Pressable key={k} onPress={() => open(k)} accessibilityRole="tab" accessibilityState={{ selected: tab === k }} style={{ flex: 1 }}>
            <PixelBox fill={tab === k ? 'rgba(255,201,60,0.16)' : 'rgba(9,14,34,0.9)'} hi={tab === k ? COLORS.gold : '#22356f'} lo="#04060f" style={{ paddingVertical: 8, alignItems: 'center' }}>
              <T v="label" numberOfLines={1} style={{ color: tab === k ? COLORS.gold : COLORS.muted }}>
                {label}
              </T>
            </PixelBox>
          </Pressable>
        ))}
      </View>
      {body}
    </>
  );
}

function PastRounds() {
  const owner = useGame((s) => s.wallet.owner);
  const roundId = useGame((s) => s.roundId);
  const onChain = useGame(isOnChain);
  const [rows, setRows] = useState<BoardRound[] | null>(null);
  const [failed, setFailed] = useState(false);
  const pastFit = useFit(rows?.length ?? 0, 92, 48, 2);
  const mine = useGame((s) => s.save.history).filter((h) => h.onChain).slice(0, 8);
  const [at, setAt] = useState(0);
  useEffect(() => {
    let live = true;
    setRows(null);
    setFailed(false);
    (onChain ? loadBoard().then((b) => b.fetchPastBoardRounds(roundId)) : Promise.resolve(practiceRounds(roundId, 12)))
      .then((r) => live && setRows(r))
      .catch(() => {
        if (!live) return;
        setFailed(true);
        setRows([]);
      });
    return () => {
      live = false;
    };
    // refresh when a round finishes or on demand, not on every tick
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onChain, at, roundId]);
  return (
    <>
      <View style={[styles.rowCard, { justifyContent: 'space-between' }]}>
        <T v="display" style={{ fontSize: 20 }}>
          Past rounds{onChain ? '' : ' · practice'}
        </T>
        <Btn small label="Refresh" onPress={() => { setAt(Date.now()); void useOreHits.getState().load(true); }} />
      </View>
      {rows === null ? (
        <Card>
          <T>Loading rounds…</T>
        </Card>
      ) : !rows.length ? (
        <>
          <Card>
            <T>{failed ? 'Could not read past rounds from the network. Tap Refresh to try again.' : 'No finished rounds yet. They show up here once they are settled.'}</T>
          </Card>
          {mine.length ? (
            <Card>
              <T v="label">Your recent rounds</T>
              {mine.map((h) => (
                <T key={h.roundId} v="muted" style={{ marginTop: 4 }}>
                  #{(h.roundId % 100000).toLocaleString()} · spot {h.winning + 1} · {h.won ? 'you won' : 'no strike'} · {fmtSol(h.solIn)} SOL in
                </T>
              ))}
            </Card>
          ) : null}
        </>
      ) : (
        (PHONE_APP ? (draw: (r: BoardRound) => ReactNode) => <Pager items={rows} per={pastFit} gap={6} render={draw} /> : (draw: (r: BoardRound) => ReactNode) => <Grid gap={12}>{rows.map(draw)}</Grid>)((r) => {
          const p = r;
          const win = r.winning ?? 0;
          const nobody = !(p.perSquare[win] > 0);
          const who = nobody
            ? 'Nobody on the gold spot'
            : p.split
              ? `Split · ${p.miners || '…'} miner${p.miners === 1 ? '' : 's'}`
              : p.winner
                ? `★ Solo · ${p.winner === owner ? 'You' : p.winner.length > 20 ? short(p.winner) : p.winner}`
                : '★ Solo · 1 wallet (claim pending)';
          return (
            <PixelBox key={r.roundId} fill="rgba(9,14,34,0.9)" hi={p.winner && p.winner === owner ? COLORS.gold : p.motherlode ? COLORS.teal : '#22356f'} lo="#04060f" style={styles.past}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <T v="bold">
                  #{(r.roundId % 100000).toLocaleString()} · spot {win + 1}
                  {p.motherlode ? '  · MOTHERLODE' : ''}
                </T>
                <T v="muted" style={{ fontSize: 11 }}>
                  {p.settled ? `${p.miners} miner${p.miners === 1 ? '' : 's'}` : 'settling'}
                </T>
              </View>
              <T style={{ marginTop: 2, color: p.split || nobody ? COLORS.text : COLORS.gold }}>{who}</T>
              <T v="muted" style={{ fontSize: 12, marginTop: 2 }}>
                {fmtSol(p.total)} SOL in · {fmtSol(p.fees)} fees · {p.oreReward.toFixed(2)} ORE
                {p.motherlodeOre > 0 ? ` + ${p.motherlodeOre.toFixed(2)} motherlode` : ''}
              </T>
            </PixelBox>
          );
        })
      )}
    </>
  );
}

type RankTab = 'level' | 'ore' | 'brawl' | 'clans';
function Ranks() {
  const owner = useGame((s) => s.wallet.owner);
  const points = usePoints();
  const xp = useLevelXp();
  const [tab, setTab] = useState<RankTab>('level');
  const miners = useMinerRanks();
  const fc = useFcRank();
  const [period, setPeriod] = useState<Period>(() => useMinerRanks.getState().period);
  useEffect(() => {
    void useMinerRanks.getState().load(period, oreLive ? (w) => loadBoard().then((b) => b.fetchMinerLifetimes(w)) : undefined);
  }, [period]);
  useEffect(() => {
    if (tab === 'brawl') {
      void useFcRank.getState().loadBoard();
      void useFcRank.getState().loadMe(owner);
    }
  }, [tab, owner]);
  const rows =
    tab === 'ore'
      ? miners.everyone.filter((r) => (r.oreGain ?? 0) > 0).sort((a, b) => (b.oreGain ?? 0) - (a.oreGain ?? 0))
      : [...miners.rows].sort((a, b) => b.gain - a.gain);
  const status = tab === 'brawl' ? fc.status : miners.status;
  const rankFit = useFit(tab === 'brawl' ? fc.rows.length : rows.length, 51, tab === 'brawl' ? 28 : 78, 2);
  const when = PERIOD_WORDS[period];
  // the server has no period boards yet: say so, and show all time
  const fallback = tab !== 'brawl' && miners.allOnly && period !== 'all';
  const shownPeriod: Period = tab !== 'brawl' && miners.allOnly ? 'all' : period;
  const body = tab === 'clans' ? (
        <ClanBoard />
      ) : (
        <>
          {tab === 'brawl' ? null : <PeriodPicker period={period} onPick={setPeriod} />}
          {fallback ? (
            <T v="bold" style={{ fontSize: 12, color: COLORS.gold }}>
              Today, month and year boards switch on with the next server update. Showing all time for now.
            </T>
          ) : null}
          <T v="muted" numberOfLines={PHONE_APP ? 1 : undefined} style={{ fontSize: 12 }}>
            {tab === 'level'
              ? shownPeriod === 'all'
                ? 'Every Gali miner with a wallet, by XP. You: level ' + levelFromXp(xp) + (FEATURE_GALI_PROGRAM ? ' · ' + points.toLocaleString() + ' pts.' : '.')
                : `XP gained ${when}, by every Gali miner with a wallet. Days start at 16:00 UTC.`
              : tab === 'ore'
                ? shownPeriod === 'all'
                  ? 'ORE mined in Gali, counted from when each miner joined (early miners: from 21 Oct). Mining done before joining doesn’t count.'
                  : `ORE mined in Gali ${when}, counted from when each miner joined.`
                : `Gali Fightclub rank: online matches against miners move your rating (everyone starts at 1000). A match counts once every miner in it reports the same result.${fc.me && fc.me.games ? ` You: ${fc.me.rating} ${fc.me.tier}${fc.me.place ? `, #${fc.me.place}` : ''}.` : ''}`}
          </T>
          {status === 'off' ? (
            <Card>
              <T>Ranks are not set up on this server yet.</T>
            </Card>
          ) : status === 'error' ? (
            <Card>
              <T>Could not load the ranks. Try again in a moment.</T>
            </Card>
          ) : (status === 'loading' || status === 'idle') && !(tab === 'brawl' ? fc.rows : miners.rows).length ? (
            <Card>
              <T>Loading the ranks…</T>
            </Card>
          ) : tab === 'brawl' ? (
            !fc.rows.length ? (
              <Card>
                <T>No rated matches yet. Win an online match in the Gali Fightclub to be first on the board.</T>
              </Card>
            ) : (
              (PHONE_APP ? (draw: (r: (typeof fc.rows)[number], k: number) => ReactNode) => <Pager key="brawl" items={fc.rows} per={rankFit} gap={5} render={draw} /> : (draw: (r: (typeof fc.rows)[number], k: number) => ReactNode) => <Grid gap={12}>{fc.rows.map(draw)}</Grid>)((r, k) => (
                <PixelBox key={r.wallet} fill={r.wallet === owner ? 'rgba(255,201,60,0.12)' : 'rgba(9,14,34,0.9)'} hi={r.wallet === owner ? COLORS.gold : '#22356f'} lo="#04060f" style={[styles.rank, PHONE_APP && { paddingVertical: 4, minHeight: 44 }]}>
                  <RankNo k={k} />
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <T v="bold" numberOfLines={1} style={{ flexShrink: 1 }}>
                        {r.name || short(r.wallet)}
                        {r.wallet === owner ? '  (you)' : ''}
                      </T>
                      <OneOreBadge wallet={r.wallet} size={10} />
                    </View>
                    <T v="muted" style={{ fontSize: 11 }}>
                      {r.games} rated · {r.wins} W
                    </T>
                  </View>
                  <T v="label" style={{ color: tierOf(r.rating).color }}>
                    {r.tier}
                  </T>
                  <T v="display" style={{ color: COLORS.gold, fontSize: 20, minWidth: 60, textAlign: 'right' }}>
                    {r.rating}
                  </T>
                </PixelBox>
              ))
            )
          ) : !rows.length ? (
            <Card>
              <T>
                {tab === 'ore' && miners.everyone.some((r) => r.ore === null)
                  ? 'Reading ORE from the chain…'
                  : period === 'all'
                    ? 'Nobody on this board yet. Connect a wallet and play a round.'
                    : `Nobody has gained ${tab === 'ore' ? 'ORE' : 'XP'} ${when} yet. Play a round to get on the board.`}
              </T>
            </Card>
          ) : (
            (PHONE_APP ? (draw: (r: (typeof rows)[number], k: number) => ReactNode) => <Pager key={`${tab}${period}`} items={rows} per={rankFit} gap={5} render={draw} /> : (draw: (r: (typeof rows)[number], k: number) => ReactNode) => <Grid gap={12}>{rows.map(draw)}</Grid>)((r, k) => (
              <PixelBox key={r.wallet} fill={r.wallet === owner ? 'rgba(255,201,60,0.12)' : 'rgba(9,14,34,0.9)'} hi={r.wallet === owner ? COLORS.gold : '#22356f'} lo="#04060f" style={[styles.rank, PHONE_APP && { paddingVertical: 4, minHeight: 44 }]}>
                <RankNo k={k} />
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <T v="bold" numberOfLines={1} style={{ flexShrink: 1 }}>
                      {r.name || short(r.wallet)}
                      {r.wallet === owner ? '  (you)' : ''}
                    </T>
                    <OneOreBadge wallet={r.wallet} size={10} />
                  </View>
                  {r.name ? (
                    <T v="muted" style={{ fontSize: 11 }}>
                      {short(r.wallet)}
                    </T>
                  ) : null}
                </View>
                <T v="muted">Lv {r.level}</T>
                <T v="display" style={{ color: COLORS.gold, fontSize: 18, minWidth: 84, textAlign: 'right' }}>
                  {tab === 'ore' ? `${shownPeriod === 'all' ? '' : '+'}${(r.oreGain ?? 0).toFixed(2)}` : `${shownPeriod === 'all' ? '' : '+'}${r.gain.toLocaleString()}`}
                </T>
                <T v="muted" style={{ fontSize: 10, width: 26 }}>
                  {tab === 'ore' ? 'ORE' : 'XP'}
                </T>
              </PixelBox>
            ))
          )}
        </>
      );
  if (LANDSCAPE_APP)
    return (
      <TabPage tabs={[{ id: 'level', label: 'LEVEL' }, { id: 'ore', label: 'ORE' }, { id: 'brawl', label: 'FIGHTCLUB' }, { id: 'clans', label: 'CLANS' }]} tab={tab} onTab={setTab}>
        {body}
      </TabPage>
    );
  return (
    <>
      <View style={{ flexDirection: 'row', gap: 6 }}>
        {(
          [
            ['level', 'LEVEL'],
            ['ore', 'ORE IN GALI'],
            ['brawl', 'FIGHTCLUB'],
            ['clans', 'CLANS'],
          ] as [RankTab, string][]
        ).map(([k, label]) => (
          <Pressable key={k} onPress={() => setTab(k)} accessibilityRole="tab" accessibilityState={{ selected: tab === k }} style={{ flex: 1 }}>
            <PixelBox fill={tab === k ? 'rgba(255,201,60,0.16)' : 'rgba(9,14,34,0.9)'} hi={tab === k ? COLORS.gold : '#22356f'} lo="#04060f" style={{ paddingVertical: 8, alignItems: 'center' }}>
              <T v="label" style={{ color: tab === k ? COLORS.gold : COLORS.muted }}>
                {label}
              </T>
            </PixelBox>
          </Pressable>
        ))}
      </View>
      {body}
    </>
  );
}
function RankNo({ k }: { k: number }) {
  return <View style={{ width: 34, alignItems: 'center' }}>{k < 3 ? <PixIcon name={(['medal', 'medal2', 'medal3'] as const)[k]} size={28} /> : <T v="display" style={{ fontSize: 22 }}>{k + 1}</T>}</View>;
}

/** The phone app's rotate button, in Profile's title: sideways (landscape, the default) or upright (portrait). Switching restarts the app. */
function ScreenSwitch() {
  const [busy, setBusy] = useState(false);
  if (!PHONE_APP || Platform.OS === 'ios') return null;
  const cur: Orient = LANDSCAPE_APP ? 'landscape' : 'portrait';
  const pick = async (o: Orient) => {
    if (o === cur || busy) return;
    setBusy(true);
    if (Platform.OS === 'web') {
      // the test modes: swap ?land=1 and ?phone=1
      window.location.search = window.location.search.replace(/(land|phone)=1/, o === 'landscape' ? 'land=1' : 'phone=1');
      return;
    }
    try {
      await AsyncStorage.setItem(ORIENT_KEY, o);
      // turn the screen now, then restart so the layout is rebuilt for the new shape
      await lockScreen(o);
      await reloadAppAsync('screen orientation changed');
    } catch {
      useGame.getState().toast('Saved. Close and reopen Gali to switch the screen.', 'info');
      setBusy(false);
    }
  };
  const to: Orient = cur === 'landscape' ? 'portrait' : 'landscape';
  return <Btn small label={busy ? 'TURNING' : to.toUpperCase()} disabled={busy} onPress={() => void pick(to)} />;
}

/** Brawl on or off. Off: no HP bar, nobody can hit you, and you can't swing at anyone. */
function BrawlSwitch() {
  const off = useBrawl((b) => b.off);
  return (
    <Card style={styles.rowCard}>
      <View style={{ flex: 1 }}>
        <T>Brawl</T>
        <T v="muted" style={{ fontSize: 12 }}>
          Fights in the lobby and on the island. Free, for XP only. Nothing real is lost.
        </T>
      </View>
      <PixIcon name="fist" size={22} />
      <PixSwitch value={!off} onChange={(v: boolean) => useBrawl.getState().setOff(!v)} label="Brawl" />
    </Card>
  );
}

/** On web, the player signed in with email (a Privy wallet Gali made for them), not a wallet app. */
function emailWallet() {
  if (Platform.OS !== 'web') return false;
  try {
    return globalThis.localStorage?.getItem('gali-web-wallet') === 'Email';
  } catch {
    return false;
  }
}

/** Email wallets have no wallet app, so the full address (to add SOL) and the key export live here. */
function EmailWalletRow({ owner }: { owner: string }) {
  const toast = useGame((s) => s.toast);
  const [send, setSend] = useState(false);
  const copy = () =>
    void navigator.clipboard?.writeText(owner).then(
      () => toast('Wallet address copied', 'good'),
      () => toast(owner, 'info'),
    );
  const exportKey = () =>
    void loadChain()
      .then((c) => c.exportEmailWallet())
      .catch((e: unknown) => toast(e instanceof Error ? e.message : 'Could not open the key window', 'bad'));
  return (
    <View style={{ marginTop: 10, gap: 6 }}>
      <T v="muted">Email wallet. Send SOL to this address to play:</T>
      <T selectable style={{ fontSize: 12 }}>{owner}</T>
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        <Btn small label="Copy address" onPress={copy} />
        <Btn small label="Send SOL out" onPress={() => setSend((v) => !v)} />
        <Btn small kind="ghost" label="Show private key" onPress={exportKey} />
      </View>
      {send ? <SendOut owner={owner} onDone={() => setSend(false)} /> : null}
    </View>
  );
}

/** Send SOL from the email wallet to any Solana address: check, then the wallet's own approval. */
function SendOut({ owner, onDone }: { owner: string; onDone: () => void }) {
  const sol = useGame((s) => s.wallet.sol);
  const toast = useGame((s) => s.toast);
  const refresh = useGame((s) => s.refreshWallet);
  const [to, setTo] = useState('');
  const [amt, setAmt] = useState('');
  const [check, setCheck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // the network fee and the little SOL every Solana wallet must keep stay behind
  const max = Math.max(0, Math.floor((sol - 0.001) * 1e9) / 1e9);
  const n = Number(amt);
  const addrOk = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(to.trim()) && to.trim() !== owner;
  const ok = addrOk && n > 0 && n <= max;
  const go = async () => {
    setBusy(true);
    setErr('');
    try {
      const chain = await loadChain();
      await chain.sendSolOut(to.trim(), Math.round(n * 1e9), owner);
      toast(`Sent ${n} SOL to ${short(to.trim())}`, 'good');
      void refresh();
      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not send. Try again.');
      setCheck(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 6, marginTop: 4 }}>
      <TextInput value={to} onChangeText={(v) => { setTo(v); setCheck(false); setErr(''); }} placeholder="Solana address to send to" placeholderTextColor={COLORS.muted} autoCapitalize="none" autoCorrect={false} style={[INPUT, { fontSize: 13 }]} />
      <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
        <TextInput value={amt} onChangeText={(v) => { setAmt(v.replace(/[^0-9.]/g, '')); setCheck(false); setErr(''); }} placeholder="SOL" placeholderTextColor={COLORS.muted} keyboardType="decimal-pad" style={[INPUT, { flex: 1 }]} />
        <Btn small label="Max" onPress={() => { setAmt(String(max)); setCheck(false); }} />
      </View>
      {to.trim() && !addrOk ? <T style={{ color: COLORS.red, fontSize: 12 }}>{to.trim() === owner ? 'That is this wallet.' : 'That is not a Solana address.'}</T> : null}
      {n > max ? <T style={{ color: COLORS.red, fontSize: 12 }}>You have {max} SOL to send.</T> : null}
      {err ? <T style={{ color: COLORS.red, fontSize: 12 }}>{err}</T> : null}
      {check ? (
        <>
          <T style={{ fontSize: 13 }}>Send {n} SOL to {to.trim()}? A transfer can't be undone.</T>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Btn small kind="gold" label={busy ? 'Sending…' : 'Yes, send'} disabled={busy} onPress={() => void go()} />
            <Btn small kind="ghost" label="Back" disabled={busy} onPress={() => setCheck(false)} />
          </View>
        </>
      ) : (
        <Btn small kind="gold" label="Review" disabled={!ok} onPress={() => setCheck(true)} />
      )}
    </View>
  );
}

/** The player's Gali name, and the way to change it (free once every 30 days, sooner 0.1 SOL: see NamePrompt). */
function NameCard({ slim }: { slim?: boolean }) {
  const name = useName((n) => n.name);
  return (
    <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <View style={{ flex: 1 }}>
        <T v="label">Name</T>
        <T v="display" style={{ fontSize: 22 }}>{name || 'No name yet'}</T>
        {slim ? null : <T v="muted" style={{ fontSize: 12 }}>Free to change once every 30 days. Sooner costs 0.1 SOL.</T>}
      </View>
      <Btn small label="Change name" onPress={() => useRename.getState().setOpen(true)} />
    </Card>
  );
}

function Me() {
  const w = useGame((s) => s.wallet);
  const save = useGame((s) => s.save);
  const live = useGame(isLive);
  const { connect, disconnect, airdrop, setMute, setMusicOff, setAutoPopBig, refreshWallet, sweepSession } = useGame.getState();
  const [page, setPage] = useState<'me' | 'invite' | 'settings' | 'help'>('me');
  const size = useLayout();
  const smallPhone = PHONE_APP && (LANDSCAPE_APP ? size.w < 720 || size.h < 380 : size.h < 720);
  const about = [
      <NameCard key="name" slim={smallPhone} />,
      <Card key="wallet">
        <T v="label">Wallet</T>
        {w.owner ? (
          <>
            <T v="bold" style={{ marginTop: 4 }}>
              {short(w.owner)} · {w.sol.toFixed(3)} SOL · {live ? `${fmtOreAmt(w.ore)} ORE` : `${w.skr.toLocaleString()} SKR`}
            </T>
            {chainReady ? (
              <T v="muted" style={{ marginTop: 4 }}>
                Session key: {w.sessionSol.toFixed(3)} SOL to deploy
                {w.player?.sessionExpires ? ` · expires ${new Date(w.player.sessionExpires * 1000).toLocaleString()}` : ''}
              </T>
            ) : (
              smallPhone || LANDSCAPE_APP ? null : <T v="muted" style={{ marginTop: 4 }}>
                LIVE on Solana mainnet. Every deploy and claim is signed by your wallet.
              </T>
            )}
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <Btn small label="Refresh" onPress={() => void refreshWallet()} />
              {w.sessionSol > 0.001 ? <Btn small label="Return session SOL" onPress={() => void sweepSession()} /> : null}
              {CLUSTER === 'devnet' ? <Btn small label="+1 devnet SOL" onPress={() => void airdrop()} /> : null}
              <Btn small kind="ghost" label="Disconnect" onPress={() => void disconnect()} />
              {PHONE_APP ? <MyWalletBtn owner={w.owner} /> : null}
            </View>
            {PHONE_APP ? null : emailWallet() ? <EmailWalletRow owner={w.owner} /> : null}
          </>
        ) : (
          <>
            <T style={{ marginVertical: 6 }}>Connect a Solana wallet (Seed Vault on Seeker) to mine ORE on-chain with SOL and climb the leaderboard{FEATURE_GALI_PROGRAM ? ', stake SKR and buy gear' : ''}.</T>
            <Btn kind="skr" label="Connect wallet" onPress={() => void connect()} />
          </>
        )}
      </Card>,
  ];
  const stats = (
      <View style={styles.grid}>
        {[
          ['Rounds played', String(w.player?.rounds ?? save.digs)],
          ['SOL returned', (w.player?.solWon ?? save.practiceUnclaimedSol ?? 0).toFixed(3)],
          ['SKR won', Math.floor(w.player?.skrMined ?? save.practiceSkr).toLocaleString()],
          ['Wins', String(w.player?.wins ?? save.wins)],
          ['Day streak', String(w.player?.streak ?? save.dayStreak)],
          ['Moles bonked', String(save.moles)],
        ].slice(0, smallPhone && LANDSCAPE_APP ? 3 : 6).map(([k, v]) => (
          <PixelBox key={k} fill="rgba(9,14,34,0.9)" hi="#22356f" lo="#04060f" style={[styles.badge, PHONE_APP && styles.statWide]}>
            <T v="display" style={{ fontSize: PHONE_APP ? 22 : 30, lineHeight: PHONE_APP ? 23 : 32, color: COLORS.gold }}>
              {v}
            </T>
            <T v="label" style={{ fontSize: 13 }}>{k}</T>
          </PixelBox>
        ))}
      </View>
  );
  const settings = [
      <BrawlSwitch key="brawl" />,
      <Card key="Mute sound" style={styles.rowCard}>
        <T style={{ flex: 1 }}>Mute sound</T>
        <PixIcon name={save.muted ? 'mute' : 'sound'} size={22} />
        <PixSwitch value={save.muted} onChange={setMute} label="Mute sound" />
      </Card>,
      <Card key="Music off" style={styles.rowCard}>
        <T style={{ flex: 1 }}>Music off</T>
        <PixIcon name={save.musicOff ? 'mute' : 'note'} size={22} />
        <PixSwitch value={Boolean(save.musicOff)} onChange={setMusicOff} label="Music off" />
      </Card>,
      <Card key="Big pop-up for every autopilot round" style={styles.rowCard}>
        <T style={{ flex: 1 }}>Big pop-up for every autopilot round</T>
        <PixIcon name="bot" size={22} />
        <PixSwitch value={Boolean(save.autoPopBig)} onChange={setAutoPopBig} label="Big pop-up for every autopilot round" />
      </Card>,
  ];
  const last = (
    <>
      {LANDSCAPE_APP ? (
        <Grid>
          <ReportBugRow />
          <ReportPlayerRow />
        </Grid>
      ) : (
        <>
          <ReportBugRow />
          <ReportPlayerRow />
        </>
      )}
      {live ? (
        <T v="muted">
          Live mode: real rounds on ORE&apos;s mainnet board, about every 80 seconds. Put SOL on 1 to 25 spots and one strikes gold. ORE keeps 1% of every spot and 10% more of spots that miss; the rest comes back for you to claim. The gold spot mines the round&apos;s ORE, split by SOL there, or all to one miner on a solo spot. Gali never holds your SOL. ORE is credited as the board Gali plays on; Gali is not affiliated with or endorsed by ORE. Mining uses real SOL: some rounds return less than you put in.
        </T>
      ) : (
      <T v="muted">How it works: each minute is a round on an island with 25 mining spots. Put SOL on 1 to 25 spots. One spot strikes gold. ORE keeps 1% of every spot and 10% more of spots that miss; the rest of your SOL comes back to claim. The gold spot mines the round's ORE, split by SOL there, or on one of the round's 10 solo spots (★) taken whole by one miner, with odds equal to their share. Fewer spots pay more points: 1,000 for a single spot, 40 for all 25. A 1-in-500 motherlode pays out the whole SKR Motherlode Pool on top. Everything lands in Unclaimed until you claim it. Mining uses real SOL, and some rounds return less than you put in.</T>
      )}
      {chainReady ? (
        <Pressable onPress={() => Linking.openURL(`https://explorer.solana.com/address/${PROGRAM_ID_STR}?cluster=${CLUSTER}`)}>
          <T v="muted" style={{ textDecorationLine: 'underline' }}>
            Program {short(PROGRAM_ID_STR)} on Solana Explorer
          </T>
        </Pressable>
      ) : live && !smallPhone ? (
        <Pressable onPress={() => Linking.openURL(`https://explorer.solana.com/address/${ORE_PROGRAM_STR}`)}>
          <T v="muted" style={{ textDecorationLine: 'underline' }}>
            ORE program {short(ORE_PROGRAM_STR)} on Solana Explorer
          </T>
        </Pressable>
      ) : null}
    </>
  );
  if (PHONE_APP)
    return (
      <TabPage tabs={[{ id: 'me', label: 'ME' }, { id: 'invite', label: 'INVITE' }, { id: 'settings', label: 'SETTINGS' }, { id: 'help', label: 'HELP' }]} tab={page} onTab={setPage}>
        {page === 'me' ? (
          <>
            <Grid gap={10} cols={size.w < 720 ? 1 : 2}>{about}</Grid>
            {stats}
          </>
        ) : page === 'invite' ? (
          <InviteFriends />
        ) : page === 'settings' ? (
          <Grid>{settings}</Grid>
        ) : (
          <>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 6 }}>
              {([['Terms', 'https://docs.gali.lol/terms'], ['Privacy Policy', 'https://docs.gali.lol/privacy'], ['Delete my data', `mailto:hello@gali.lol?subject=${encodeURIComponent('Delete my Gali account and data')}&body=${encodeURIComponent(`Please delete my Gali account and data.\n\nWallet: ${w.owner ?? ''}`)}`]] as const).map(([label, url]) => (
                <Pressable key={label} accessibilityRole="link" hitSlop={6} onPress={() => void Linking.openURL(url).catch(() => useGame.getState().toast('Write to hello@gali.lol and we delete it', 'info'))}>
                  <T v="muted" style={{ textDecorationLine: 'underline' }}>{label}</T>
                </Pressable>
              ))}
            </View>
            {last}
          </>
        )}
      </TabPage>
    );
  return (
    <>
      {about}
      <InviteFriends />
      {stats}
      {settings}
      {last}
    </>
  );
}
const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(4,6,15,0.35)' },
  landLayer: { zIndex: 100, elevation: 100 },
  deskScrim: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(4,6,15,0.45)' },
  landAt: { position: 'absolute', left: RAIL_W, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  deskSheet: { position: 'absolute', top: GUTTER, bottom: GUTTER },
  sheet: { maxHeight: '82%', paddingTop: 4 },
  sheetBg: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(15,23,52,0.97)' },
  sheetEdge: { position: 'absolute', left: 0, right: 0, top: 0, height: U, backgroundColor: '#04060f' },
  sheetHi: { position: 'absolute', left: 0, right: 0, top: U, height: U, backgroundColor: COLORS.trim },
  grabber: { alignSelf: 'center', width: 40, height: U * 2, backgroundColor: '#3a5290', marginTop: 8, marginBottom: 4 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 6, paddingBottom: 10, borderBottomColor: '#22356f', borderBottomWidth: U },
  past: { padding: 12 },
  hitRow: { paddingHorizontal: 8, paddingVertical: 5 },
  hitMeta: { fontFamily: 'Jersey15_400Regular', fontSize: 13, lineHeight: 14, marginTop: 1, paddingLeft: 20, letterSpacing: 0.3, fontVariant: ['tabular-nums'] },
  rowCard: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  badge: { width: '48.5%', padding: 12, gap: 4 },
  slimRow: { flexDirection: 'row', alignItems: 'center', gap: 10, height: 48, paddingHorizontal: 10 },
  statWide: { width: '31.5%', padding: 8, gap: 0 },
  badgeWide: { width: '24%', padding: 8, gap: 2 },
  rank: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10 },
  switch: { width: 50, height: 28 },
  knob: { position: 'absolute', top: 4, width: 22, height: 20 },
});
