// ORE Wrapped 2026, presented by Gali (wrapped.gali.lol). Tables: migration 20261217120000_ore_wrapped.sql.
//  - POST {action:"start", wallet}: Gali players only (gali_miners, not gali_bots). Anyone else gets {join:true}.
//  - POST {action:"tick"} (pg_cron, every minute, x-cron-secret): resumes queued scans within ~40 s, saves the cursor.
//  - POST {action:"ranks"} (pg_cron, daily, x-cron-secret): every ORE Miner's lifetime ORE, for the all-time rank.
//  - POST {action:"get", wallet}: the cached row (status, stats, video urls).
//  - POST {action:"render-next", skip?} / {action:"render-done", wallet} (Mac mini render worker, x-worker-token):
//    the next ready row without video and signed upload urls; then the public video urls go on the row.
// RPC: the shared Helius RPC_URL, throttled (the house bots use it too).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { ed25519 } from 'npm:@noble/curves@2.4.0/ed25519.js';
import { readTx, readLifetime, summarize, minerPda, ORE_PROGRAM, YEAR_START, type Deploy, type Checkpoint } from './scan.ts';
import { personalityLine } from './personality.ts';
import { videoVars, type GaliFacts, type Rank } from './vars.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const RPC = Deno.env.get('RPC_URL') ?? '';
const GAP_MS = 40; // ~25 requests a second at most (Helius Developer plan allows 50)
const BATCH = 8; // transactions read at once
const json = (status: number, body: unknown) => new Response(JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)), { status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } });
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const scrub = (e: unknown) => String((e as Error)?.message ?? e).replace(/(https?:\/\/[^\s/?#"']+)[^\s"']*/g, '$1').slice(0, 200);
const BUCKET = 'gali-wrapped';
// sha256 of the render worker's token (the token itself stays on the Mac mini, ~/gali-wrapped-worker/.token)
const WORKER_HASH = '6c10ad0464ad4728d708a7e294bfa25da93eb07bb948256e43605ea2d0b09d79';
const sha256 = async (t: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))), (b) => b.toString(16).padStart(2, '0')).join('');
const onCurve = (b: Uint8Array) => { try { ed25519.Point.fromBytes(b); return true; } catch { return false; } };

let last = 0;
async function rpc(method: string, params: unknown[]) {
  for (let i = 0; ; i++) {
    // reserve the next slot before waiting, so parallel calls stay GAP_MS apart
    const at = Math.max(Date.now(), last + GAP_MS); last = at; if (at > Date.now()) await sleep(at - Date.now());
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).catch(() => null);
    if (!r || r.status === 429 || r.status >= 500) { await r?.body?.cancel(); if (i < 5) { await sleep(800 * 2 ** i); continue; } throw new Error(`${method}: RPC busy`); }
    const j = await r.json();
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result;
  }
}

async function isPlayer(wallet: string) {
  const [m, b] = await Promise.all([
    db.from('gali_miners').select('wallet').eq('wallet', wallet).maybeSingle(),
    db.from('gali_bots').select('wallet').eq('wallet', wallet).maybeSingle(),
  ]);
  return !!m.data && !b.data;
}

type Scan = { miner: string; sigs: string[] | null; next: number; deploys: Deploy[]; checkpoints: (Omit<Checkpoint, 'grams'> & { grams: string })[]; truncated: number };

/** One slice of a wallet's scan: list every signature once, then read transactions until the time budget runs out. */
async function step(wallet: string, scan: Scan, end: number) {
  if (!scan.sigs) {
    const sigs: string[] = [];
    for (let before: string | undefined; ;) {
      const p = await rpc('getSignaturesForAddress', [scan.miner, { limit: 1000, ...(before ? { before } : {}), commitment: 'finalized' }]) as { signature: string; err: unknown }[];
      sigs.push(...p.filter((s) => !s.err).map((s) => s.signature));
      if (p.length < 1000) break;
      before = p[p.length - 1].signature;
    }
    scan.sigs = sigs.reverse(); // oldest first: the first deploy comes out of the first reads
  }
  while (scan.next < scan.sigs.length && Date.now() < end) {
    // read a batch at once, then add the results in order (oldest first stays oldest first)
    const batch = scan.sigs.slice(scan.next, scan.next + BATCH);
    const txs = await Promise.all(batch.map((sig) => rpc('getTransaction', [sig, { encoding: 'json', commitment: 'finalized', maxSupportedTransactionVersion: 1 }])));
    for (const tx of txs) {
      const r = readTx(tx, wallet);
      scan.deploys.push(...r.deploys);
      scan.checkpoints.push(...r.checkpoints.map((c) => ({ ...c, grams: c.grams.toString() })));
      scan.truncated += r.truncatedCheckpoints;
      scan.next++;
    }
  }
  return scan.next >= scan.sigs.length;
}

/** The Gali part, from the database: the same rules as the game. */
async function galiFacts(wallet: string) {
  const { data, error } = await db.rpc('ore_wrapped_gali', { p_wallet: wallet }); // migration: joined, gali_ore, gali_sol, founder_no, xp_rank, players
  if (error) throw error;
  return data;
}

async function finish(wallet: string, scan: Scan) {
  const deploys = scan.deploys, checkpoints = scan.checkpoints.map((c) => ({ ...c, grams: BigInt(c.grams) }));
  const first = deploys.reduce((m, d) => Math.min(m, d.ts), Infinity);
  const lifetime = await readLifetime(rpc, scan.miner);
  const stats = summarize({ wallet, firstDeployTs: Number.isFinite(first) ? first : null, deploys, checkpoints, truncatedCheckpoints: scan.truncated, lifetime, allIn2026: first >= YEAR_START });
  if (!stats.rounds) return { stats, status: 'empty' }; // a Gali player with no ORE deploy in 2026
  const gali = await galiFacts(wallet) as GaliFacts & { gali_rounds?: number };
  const { data: rank } = await db.rpc('ore_wrapped_rank', { p_miner: scan.miner }) as { data: Rank }; // from ore_miner_ranks: {rank, of}
  const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  let personality = '';
  try {
    personality = await personalityLine({
      rounds: stats.rounds, solDeployed: Math.round(stats.solDeployed * 100) / 100, favSquare: stats.favSquare?.square ?? null,
      allSquares: stats.allSquares, fullBoardShare: stats.rounds ? stats.fullBoardRounds / stats.rounds : 0,
      busiestMonth: stats.busiestMonth ? MONTH[stats.busiestMonth.month] : null, busiestHourUtc: stats.busiestHourUtc?.hour ?? null,
      longestStreakDays: stats.longestStreakDays, activeDays: stats.activeDays, autopilotShare: 1 - stats.manualShare,
      ore: Math.round(stats.ore * 1000) / 1000, biggestRoundOre: stats.biggestRound?.ore ?? null,
      galiRounds: gali?.gali_rounds ?? 0, foundingMiner: !!gali?.founder_no,
    });
  } catch (e) { console.error('personality:', scrub(e)); }
  // the render worker picks up status 'ready' rows without video urls and fills video_landscape / video_portrait
  return { stats, gali, rank, personality, vars: videoVars(stats, gali, rank, personality), status: 'ready' };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization, apikey' } });
  if (!RPC) return json(500, { error: 'missing RPC_URL' });
  const body = await req.json().catch(() => ({}));
  const action = String(body?.action ?? '');
  const cron = req.headers.get('x-cron-secret') === Deno.env.get('CRON_SECRET') && !!Deno.env.get('CRON_SECRET');
  try {
    if (action === 'start' || action === 'get') {
      const wallet = String(body?.wallet ?? '');
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return json(400, { error: 'bad wallet' });
      if (!(await isPlayer(wallet))) return json(200, { join: true });
      const { data: row } = await db.from('ore_wrapped').select('status,vars,read,of,video_landscape,video_portrait').eq('wallet', wallet).maybeSingle();
      if (row) return json(200, { status: row.status, read: row.read, of: row.of, vars: row.status === 'ready' ? row.vars : undefined,
        video: row.video_landscape || row.video_portrait ? { landscape: row.video_landscape, portrait: row.video_portrait } : null });
      if (action === 'get') return json(200, { status: 'none' });
      const miner = await minerPda(wallet, onCurve);
      const scan: Scan = { miner, sigs: null, next: 0, deploys: [], checkpoints: [], truncated: 0 };
      const { error } = await db.from('ore_wrapped').insert({ wallet, status: 'queued', scan });
      if (error) throw error;
      return json(200, { status: 'queued' });
    }
    if (action === 'render-next' || action === 'render-done') {
      if ((await sha256(req.headers.get('x-worker-token') ?? '')) !== WORKER_HASH) return json(401, { error: 'not allowed' });
      const files = (w: string) => ({ landscape: `${w}/landscape.mp4`, portrait: `${w}/portrait.mp4` });
      if (action === 'render-next') {
        const skip = (Array.isArray(body?.skip) ? body.skip : []).map(String).filter((w: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(w));
        let q = db.from('ore_wrapped').select('wallet,vars').eq('status', 'ready').is('video_landscape', null).order('updated_at').limit(1);
        if (skip.length) q = q.not('wallet', 'in', `(${skip.join(',')})`);
        const { data: rows, error } = await q;
        if (error) throw error;
        const row = rows?.[0];
        if (!row) return json(200, { job: null });
        const uploads: Record<string, string> = {};
        for (const [k, path] of Object.entries(files(row.wallet))) {
          const { data, error: e } = await db.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: true });
          if (e) throw e;
          uploads[k] = data.signedUrl;
        }
        return json(200, { job: { wallet: row.wallet, vars: row.vars, uploads } });
      }
      const wallet = String(body?.wallet ?? '');
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return json(400, { error: 'bad wallet' });
      const { data: list, error } = await db.storage.from(BUCKET).list(wallet);
      if (error) throw error;
      const have = new Set((list ?? []).filter((f) => (f.metadata?.size ?? 0) > 100_000).map((f) => f.name));
      if (!have.has('landscape.mp4') || !have.has('portrait.mp4')) return json(409, { error: 'files missing' });
      const v = Date.now().toString(36); // a new url when a video is re-rendered, past any cache
      const url = (p: string) => db.storage.from(BUCKET).getPublicUrl(p).data.publicUrl + '?v=' + v;
      const f = files(wallet);
      const { error: e2 } = await db.from('ore_wrapped').update({ video_landscape: url(f.landscape), video_portrait: url(f.portrait) }).eq('wallet', wallet);
      if (e2) throw e2;
      return json(200, { ok: true });
    }
    if (!cron) return json(401, { error: 'not allowed' });
    if (action === 'tick') {
      const end = Date.now() + 40_000;
      const { data: rows } = await db.from('ore_wrapped').select('wallet,scan').in('status', ['queued', 'scanning']).order('updated_at').limit(3);
      const report: Record<string, unknown> = {};
      for (const r of (rows ?? []) as { wallet: string; scan: Scan }[]) {
        if (Date.now() > end) break;
        let done = false;
        try { done = await step(r.wallet, r.scan, end); } catch (e) { console.error('scan', r.wallet.slice(0, 6), scrub(e)); }
        const patch: Record<string, unknown> = { scan: r.scan, status: 'scanning', updated_at: new Date().toISOString() };
        if (done) Object.assign(patch, await finish(r.wallet, r.scan));
        const { error } = await db.from('ore_wrapped').update(patch).eq('wallet', r.wallet);
        if (error) throw error;
        await db.from('ore_wrapped').update({ read: r.scan.next, of: r.scan.sigs?.length ?? null }).eq('wallet', r.wallet);
        report[r.wallet.slice(0, 6)] = { read: r.scan.next, of: r.scan.sigs?.length, done };
      }
      return json(200, report);
    }
    if (action === 'ranks') {
      const r = await rpc('getProgramAccounts', [ORE_PROGRAM, { encoding: 'base64', filters: [{ dataSize: 752 }], dataSlice: { offset: 728, length: 24 } }]) as { pubkey: string; account: { data: [string, string] } }[];
      const rows = r.map((a) => { const d = Uint8Array.from(atob(a.account.data[0]), (c) => c.charCodeAt(0)); const v = new DataView(d.buffer);
        return { miner: a.pubkey, ore: v.getBigUint64(0, true).toString(), deployed: v.getBigUint64(8, true).toString() }; })
        .filter((x) => x.deployed !== '0');
      const at = new Date().toISOString();
      for (let i = 0; i < rows.length; i += 1000) {
        const { error } = await db.from('ore_miner_ranks').upsert(rows.slice(i, i + 1000).map((x) => ({ ...x, at })), { onConflict: 'miner' });
        if (error) throw error;
      }
      return json(200, { miners: rows.length });
    }
    return json(400, { error: 'unknown action' });
  } catch (e) {
    console.error('ore-wrapped failed:', scrub(e));
    return json(500, { error: scrub(e) });
  }
});
