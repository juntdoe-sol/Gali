// Gali autopilot executor, run every minute by pg_cron (see ../../sql/autopilot-cron.sql).
// Each call plays rounds for about 50 seconds, then returns a short report.
// Secrets: EXECUTOR_KEY (the server key, solana-keygen JSON), RPC_URL (a mainnet RPC with getProgramAccounts),
// CRON_SECRET (pg_cron sends it in x-cron-secret; nobody else can trigger a run).
// Before each deploy it scores the player's finished round on Gali's boards (sql/verified-scores.sql), so rounds
// played by autopilot while the app is closed still count.
// It only plays for named Gali miners (gali_miners.name set, the rule gali_score_round uses). If that list can't be
// read, it plays for nobody this run: the server key must never pay for ORE miners outside Gali.
import { Buffer, Connection, PublicKey } from './deps.ts';
import { loadKey, run, type Allow, type Capture, type ScoreHook } from './core.ts';
import { captureJackpot, restDb, snapshotClosing } from './jackpot.ts';

/** ORE's treasury: its first field is the motherlode pool, in grams (app/src/chain/ore/accounts.ts) */
const TREASURY = new PublicKey('45db2FSR4mcXdSVVZbKbwojU6uYDpMyhpEi7cC8nHaWG');

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** An RPC error can quote its URL, and a Helius URL carries the key in the query string: keep the host, drop the rest. */
const noKey = (e: string) => e.replace(/(https?:\/\/[^\s/?#"']+)[^\s"']*/g, '$1');

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret || req.headers.get('x-cron-secret') !== secret) return json(401, { error: 'not allowed' });
  const rpc = Deno.env.get('RPC_URL');
  const raw = Deno.env.get('EXECUTOR_KEY');
  if (!rpc || !raw) return json(500, { error: 'missing RPC_URL or EXECUTOR_KEY' });
  const signer = loadKey(raw);
  const conn = new Connection(rpc, 'confirmed');
  const base = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const onScore: ScoreHook | undefined = base && key
    ? async (wallet, roundId, s) => {
        const r = await fetch(`${base}/rest/v1/rpc/gali_score_round`, {
          method: 'POST',
          headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify({ p_wallet: wallet, p_round: Number(roundId), p_covered: s.covered, p_won: s.won, p_motherlode: s.motherlode, p_points: s.points, p_xp: s.xp }),
        });
        if (!r.ok) throw new Error(`score ${r.status}`);
      }
    : undefined;
  let players = new Set<string>();
  let listError: string | null = null;
  try {
    if (!base || !key) throw new Error('missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
    const r = await fetch(`${base}/rest/v1/gali_miners?select=wallet,name&limit=100000`, { headers: { apikey: key, authorization: `Bearer ${key}` } });
    if (!r.ok) throw new Error(`gali_miners ${r.status}`);
    players = new Set(((await r.json()) as { wallet: string; name: string | null }[]).filter((x) => (x.name ?? '') !== '').map((x) => x.wallet));
  } catch (e) {
    listError = `players: ${String((e as Error)?.message ?? e).slice(0, 120)}`;
  }
  // "Skip expensive rounds": players who switched it on sit out while mining 1 ORE costs more than buying it.
  // Any failure here plays as normal (the switch only ever holds rounds back, never adds any).
  let skipNow = new Set<string>();
  let skipNote: string | null = null;
  try {
    if (base && key && !listError) {
      const h = { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' };
      const pr = await fetch(`${base}/rest/v1/gali_autopilot_prefs?select=wallet&skip_expensive=eq.true`, { headers: h });
      const skippers = pr.ok ? ((await pr.json()) as { wallet: string }[]).map((x) => x.wallet) : [];
      if (skippers.length) {
        const t = await conn.getAccountInfo(TREASURY);
        const motherlode = t && t.data.length >= 16 ? Number(Buffer.from(t.data).readBigUInt64LE(8)) / 1e11 : 0;
        const cr = await fetch(`${base}/rest/v1/rpc/gali_round_cost`, { method: 'POST', headers: h, body: JSON.stringify({ p_motherlode: motherlode }) });
        const cost = cr.ok ? ((await cr.json()) as { expensive?: boolean; ratio?: number } | null) : null;
        if (cost?.expensive) skipNow = new Set(skippers);
        skipNote = `skip: ${skippers.length} on, ratio ${cost?.ratio ?? '?'}, ${cost?.expensive ? 'skipping' : 'playing'}`;
      }
    }
  } catch (e) {
    skipNote = `skip check failed, playing: ${String((e as Error)?.message ?? e).slice(0, 80)}`;
  }
  const allow: Allow = (wallet) => players.has(wallet) && !skipNow.has(wallet);
  // Gali's jackpot: save every Gali wallet's stake on a motherlode round's winning square before any deploy wipes it.
  // Off until GALI_JACKPOT_PROGRAM_ID is set. The gali-jackpot function decides and pays later.
  const capture: Capture | undefined = Deno.env.get('GALI_JACKPOT_PROGRAM_ID') && base && key
    ? (current, phase) => (phase === 'locked' || phase === 'intermission' ? snapshotClosing(conn, restDb(base, key), current, phase).then(() => null) : captureJackpot(conn, restDb(base, key), current))
    : undefined;
  // with no player list there are no passes, but a finished motherlode round must still be captured
  let captureNote: string | null = null;
  if (listError && capture) {
    const b = await conn.getAccountInfo(new PublicKey('BrcSxdp1nXFzou1YyDnQJcPNBNHgoypZmTsyKBSLLXzi')).catch(() => null);
    if (b) captureNote = await captureJackpot(conn, restDb(base!, key!), Buffer.from(b.data).readBigUInt64LE(8)).catch((e) => `capture failed: ${String((e as Error)?.message ?? e).slice(0, 100)}`);
  }
  const passes = listError ? [] : await run(conn, signer, 50_000, 4000, Date.now, (ms) => new Promise((r) => setTimeout(r, ms)), onScore, allow, capture);
  const sent = passes.reduce((n, p) => n + p.sent, 0);
  const failed = passes.reduce((n, p) => n + p.failed, 0);
  const report = { executor: signer.publicKey.toBase58(), passes: passes.length, sent, failed, rounds: [...new Set(passes.map((p) => p.round))], players: players.size, skipped_expensive: skipNow.size, skip: skipNote, jackpot: [captureNote, ...passes.map((p) => p.jackpot)].filter(Boolean).join('; ') || undefined, errors: [...(listError ? [listError] : []), ...passes.flatMap((p) => p.errors)].slice(0, 8).map(noKey) };
  console.log(JSON.stringify(report));
  return json(200, report);
});
