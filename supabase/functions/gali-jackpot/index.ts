// Gali's SKR and ORE jackpot payer, run every 5 minutes by pg_cron (gali-jackpot).
// Autopilot captures each Gali wallet's stake on a motherlode round's winning square (autopilot/jackpot.ts). This
// function decides who mined that round through Gali, by the same rule as "ORE mined in Gali" (_shared/galiMined.ts),
// and pays each of them stake / (all Gali stakes on the square) of the jackpot, signed by the server key, the
// program's attester. The program checks the numbers against ORE's round and pays each wallet once.
// Secrets: EXECUTOR_KEY, RPC_URL, CRON_SECRET (as autopilot), GALI_JACKPOT_PROGRAM_ID (unset: does nothing).
import { Connection, PublicKey } from '../autopilot/deps.ts';
import { loadKey } from '../autopilot/core.ts';
import { automationPda, CLAIM_WINDOW_ROUNDS, decide, fixedTotal, minerPda, programState, restDb, roundPda, sendClaim, type StakeRow } from '../autopilot/jackpot.ts';
import { minedInGaliRound } from '../_shared/galiMined.ts';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const noKey = (e: unknown) => String((e as Error)?.message ?? e).replace(/(https?:\/\/[^\s/?#"']+)[^\s"']*/g, '$1').slice(0, 200);
/** Rounds are final, and every Gali deploy in them readable, well before this. */
const MIN_AGE_MS = 10 * 60_000;
const ORE_BOARD = new PublicKey('BrcSxdp1nXFzou1YyDnQJcPNBNHgoypZmTsyKBSLLXzi');

interface RoundRow { round_id: number; captured_at: string; ended_at: string | null; late_rounds: number | null; status: string; gali_total: string | null }
interface Stake { round_id: number; wallet: string; stake: string; gali: boolean | null; claim_sig: string | null }

/**
 * Was the automation an executor deployed from at `slot` funded through Gali? Every setup and top-up since its newest
 * close at or before `slot` must have paid Gali's 1% on the rounds it funds, so an unpaid deposit cannot be passed
 * off behind a small paid top-up. From gali_auto_setups, which gali-ore fills in order: null while its history read
 * has not reached `slot` yet (`lagging` collects those wallets, to be read first).
 */
async function setupBefore(db: ReturnType<typeof restDb>, wallet: string, slot: number, lagging: Set<string>): Promise<boolean | null> {
  const w = await db.get<{ last_slot: number | null; setups_checked: boolean }[]>(`gali_ore_wallets?select=last_slot,setups_checked&wallet=eq.${wallet}`);
  if (!w.length) return false; // never paid Gali anything, so never set up a Gali autopilot
  if (!w[0].setups_checked) return null;
  if (w[0].last_slot === null || w[0].last_slot < slot) {
    lagging.add(wallet);
    return null;
  }
  const rows = await db.get<{ paid: boolean; closes: boolean }[]>(`gali_auto_setups?select=paid,closes&wallet=eq.${wallet}&slot=lte.${slot}&order=slot.desc&limit=500`);
  const since: boolean[] = [];
  for (const r of rows) {
    if (r.closes) break;
    since.push(r.paid);
  }
  if (rows.length === 500 && since.length === 500) return null; // too many to judge from one read
  return since.length > 0 && since.every(Boolean);
}

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret || req.headers.get('x-cron-secret') !== secret) return json(401, { error: 'not allowed' });
  const programId = Deno.env.get('GALI_JACKPOT_PROGRAM_ID');
  if (!programId) return json(200, { off: 'GALI_JACKPOT_PROGRAM_ID not set' });
  const rpcUrl = Deno.env.get('RPC_URL');
  const raw = Deno.env.get('EXECUTOR_KEY');
  const base = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!rpcUrl || !raw || !base || !key) return json(500, { error: 'missing secrets' });
  const signer = loadKey(raw);
  const conn = new Connection(rpcUrl, 'confirmed');
  const db = restDb(base, key);
  const call = async (method: string, params: unknown[]) => {
    const r = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const j = await r.json();
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result;
  };
  const report: { paid: number; waiting: number; failed: number; notes: string[] } = { paid: 0, waiting: 0, failed: 0, notes: [] };
  try {
    const state = await programState(conn, new PublicKey(programId), signer.publicKey);
    const rounds = await db.get<RoundRow[]>('gali_jackpot_rounds?select=round_id,captured_at,ended_at,late_rounds,status,gali_total&status=in.(captured,fixed)&order=round_id.desc&limit=20');
    if (!rounds.length) return json(200, { ...report, state: state.ok ? 'live' : state.why });
    const board = await conn.getAccountInfo(ORE_BOARD, 'confirmed');
    const current = board ? board.data.readBigUInt64LE(8) : 0n;
    for (const round of rounds) {
      const r = BigInt(round.round_id);
      if (current && current >= r + CLAIM_WINDOW_ROUNDS) {
        await db.patch(`gali_jackpot_rounds?round_id=eq.${r}`, { status: 'expired' });
        report.notes.push(`round ${r}: claim window over`);
        continue;
      }
      const age = Date.now() - Date.parse(round.captured_at);
      if (age < MIN_AGE_MS) { report.waiting++; continue; }
      const stakes = await db.get<Stake[]>(`gali_jackpot_stakes?select=round_id,wallet,stake,gali,claim_sig&round_id=eq.${r}`);

      // Gali or not, for each captured wallet with no verdict yet, from the chain (_shared/galiMined.ts). Only before
      // the total is fixed: a verdict that arrived later could not be paid out of a total that left it out.
      if (round.status === 'captured') {
        const ended = Math.floor(Date.parse(round.ended_at ?? round.captured_at) / 1000);
        // the end time is estimated from how many rounds late the capture ran: allow for round lengths drifting
        const slack = 600 + 40 * (round.late_rounds ?? 0);
        const lagging = new Set<string>();
        for (const s of stakes.filter((x) => x.gali === null)) {
          let v: boolean | null = null;
          try {
            const w = new PublicKey(s.wallet);
            v = await minedInGaliRound(call, s.wallet, { miner: minerPda(w).toBase58(), automation: automationPda(w).toBase58(), round: roundPda(r).toBase58() }, ended - slack, ended + 180 + 40 * (round.late_rounds ?? 0), (slot) => setupBefore(db, s.wallet, slot, lagging));
          } catch (e) {
            report.notes.push(`round ${r} ${s.wallet.slice(0, 6)}: ${noKey(e)}`);
          }
          if (v !== null) {
            await db.patch(`gali_jackpot_stakes?round_id=eq.${r}&wallet=eq.${s.wallet}`, { gali: v });
            s.gali = v;
          }
        }
        // gali-ore's hourly read has not reached these wallets' deploys: have it read them now, checked next run
        if (lagging.size) {
          const res = await fetch(`${base}/functions/v1/gali-ore`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cron-secret': secret, authorization: `Bearer ${key}` }, body: JSON.stringify({ action: 'sync', wallets: [...lagging] }) }).catch((e) => e as Error);
          report.notes.push(`round ${r}: asked gali-ore to read ${lagging.size} wallet(s)${res instanceof Error ? ` (failed: ${noKey(res)})` : res.ok ? '' : ` (${res.status})`}`);
        }
      }

      if (round.status === 'captured') {
        const d = decide(stakes as StakeRow[], age);
        if (d.wait) { report.waiting++; continue; }
        if (!d.winners.length) {
          await db.patch(`gali_jackpot_rounds?round_id=eq.${r}`, { status: 'none', gali_total: '0' });
          report.notes.push(`round ${r}: no Gali player on the square`);
          continue;
        }
        // the program may already hold a total from an earlier run whose database write was lost: it wins
        const onChain = state.ok ? await fixedTotal(conn, state.program.id, r) : null;
        if (onChain !== null && onChain !== d.total) report.notes.push(`round ${r}: total on chain ${onChain} differs from records ${d.total}; using the chain's`);
        const total = onChain ?? d.total;
        // still unknown after the wait: final no, so nothing can later claim against a total that left it out
        for (const s of stakes.filter((x) => x.gali === null)) {
          await db.patch(`gali_jackpot_stakes?round_id=eq.${r}&wallet=eq.${s.wallet}`, { gali: false, note: 'Gali check gave no answer in time' });
          s.gali = false;
        }
        await db.patch(`gali_jackpot_rounds?round_id=eq.${r}`, { status: 'fixed', gali_total: total.toString() });
        round.status = 'fixed';
        round.gali_total = total.toString();
      }
      if (!state.ok) { report.waiting++; report.notes.push(`round ${r}: ${state.why}`); continue; }

      const total = BigInt(round.gali_total ?? '0');
      let open = 0;
      for (const s of stakes.filter((x) => x.gali === true && !x.claim_sig)) {
        const res = await sendClaim(conn, state.program, signer, new PublicKey(s.wallet), r, BigInt(s.stake), total).catch((e) => ({ result: 'failed' as const, note: noKey(e) }));
        if (res.result === 'failed' && /"Custom":(6009|6026)|NothingToClaim|BadStake/.test(res.note)) {
          // the share rounds to nothing, or the stake no longer fits the round's fixed total: final, not retried
          await db.patch(`gali_jackpot_stakes?round_id=eq.${r}&wallet=eq.${s.wallet}`, { claim_sig: 'nothing', claimed_at: new Date().toISOString(), note: res.note.slice(0, 300) });
          report.notes.push(`round ${r} ${s.wallet.slice(0, 6)}: not payable (${/6026|BadStake/.test(res.note) ? 'stake does not fit the total' : 'share is zero'})`);
          continue;
        }
        if (res.result === 'failed') {
          open++;
          report.failed++;
          report.notes.push(`round ${r} ${s.wallet.slice(0, 6)}: ${res.note}`);
          await db.patch(`gali_jackpot_stakes?round_id=eq.${r}&wallet=eq.${s.wallet}`, { note: res.note.slice(0, 300) });
          continue;
        }
        report.paid += res.result === 'claimed' ? 1 : 0;
        await db.patch(`gali_jackpot_stakes?round_id=eq.${r}&wallet=eq.${s.wallet}`, { claim_sig: res.note, claimed_at: new Date().toISOString(), note: null });
      }
      if (!open) await db.patch(`gali_jackpot_rounds?round_id=eq.${r}`, { status: 'paid' });
    }
  } catch (e) {
    report.notes.push(noKey(e));
    report.failed++;
  }
  report.notes = report.notes.slice(0, 10);
  console.log(JSON.stringify(report));
  return json(200, report);
});
