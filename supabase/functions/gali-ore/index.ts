// ORE mined in Gali only. Hourly from pg_cron (job gali-ore-sync, x-cron-secret).
// 1. Finds new Gali wallets: anyone whose ORE transaction paid Gali's 1% to the revenue wallet.
// 2. Reads each Gali wallet's ORE miner-account history from where it stopped, and records per round:
//    - deploys: Gali's when the wallet signed and paid Gali's fee in the same transaction, or (autopilot) when an
//      executor pressed it for an automation whose newest setup or top-up paid Gali's fee (rule of _shared/galiMined.ts)
//    - ORE: what ORE's own checkpoint logged for that round ("... rewards: X ORE")
// 3. Every minute (job gali-ore-live, action "fast"): records each new Gali mining start from the revenue wallet as an
//    event ("NAME started mining X SOL"; Gali's fee is exactly 1% of what was put in) and counts who is mining in Gali now.
// 4. "Own at least 1 ORE" campaign: while switch one_ore is on, each "fast" run saves every Gali player's unrefined ORE
//    to gali_ore_holdings (read by gali_one_ore()).
// The total is public through gali_ore_mined(), the live part through gali_mining_live(). Self-contained: no _shared imports.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { ed25519 } from 'npm:@noble/curves@2.4.0/ed25519.js';
import bs58 from 'npm:bs58@6';
import { closesAutomation, setupPaid } from '../_shared/galiMined.ts';

const ORE_PROGRAM = 'oreV3EG1i9BEgiAJ8b177Z2S2rMarzak4NMv1kULvWv';
const REVENUE_WALLET = 'HDa2MTDdZXnrjTs6RRUUzEqCcrWMWu1fM673Cg7pzQMw';
/** Gali's retired AI mining key: it only ever played automations made in Gali. */
const AI_EXECUTOR = '24k5E2QeRzEMcxMATQC9uS9tiV5sPxX19rD4eBQoHtmR';
const MAX_TX = 1000, RUN_MS = 50_000; // per run: catches up faster after a gap, still capped
const BOARD = 'BrcSxdp1nXFzou1YyDnQJcPNBNHgoypZmTsyKBSLLXzi';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const RPC = Deno.env.get('RPC_URL') ?? '';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
// an RPC error can quote its URL, and the URL carries the key: keep the host only
const scrub = (e: unknown) => String((e as Error)?.message ?? e).replace(/(https?:\/\/[^\s/?#"']+)[^\s"']*/g, '$1').slice(0, 200);

async function rpc(method: string, params: unknown[]) {
  for (let i = 0; ; i++) {
    let r: Response;
    try { r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); }
    catch (e) { if (i < 4) { await sleep(800 * 2 ** i); continue; } throw e; }
    if (r.status === 429 && i < 4) { await r.body?.cancel(); await sleep(800 * 2 ** i); continue; }
    if (!r.ok) throw new Error(`${method}: RPC HTTP ${r.status}`);
    const j = await r.json();
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result;
  }
}

/* the miner PDA: Solana's find_program_address */
const PROGRAM = bs58.decode(ORE_PROGRAM);
const PDA_TAIL = new TextEncoder().encode('ProgramDerivedAddress');
async function pdaOf(seed: string, wallet: string) {
  const seeds = [...new TextEncoder().encode(seed), ...bs58.decode(wallet)];
  for (let bump = 255; bump >= 0; bump--) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([...seeds, bump, ...PROGRAM, ...PDA_TAIL])));
    try { ed25519.Point.fromBytes(h); } catch { return bs58.encode(h); }
  }
  throw new Error('no PDA');
}
const minerPda = (wallet: string) => pdaOf('miner', wallet);

/** "0.00192731011" ORE → grams (1e-11), exact */
const grams = (s: string) => { const [a, b = ''] = s.split('.'); return BigInt(a || '0') * 100_000_000_000n + BigInt((b + '00000000000').slice(0, 11)); };
const oreText = (g: bigint) => `${g / 100_000_000_000n}.${(g % 100_000_000_000n).toString().padStart(11, '0')}`;

type Ix = { programId?: string; program?: string; accounts?: string[]; data?: string; parsed?: { type?: string; info?: { source?: string; destination?: string; lamports?: number } } };
interface Tx { ixs: Ix[]; signers: string[]; logs: string[][]; err: boolean; time: number | null }

async function readTx(sig: string): Promise<Tx | null> {
  const tx = await rpc('getTransaction', [sig, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
  if (!tx) return null;
  // the program logs of each top-level instruction, in order
  const logs: string[][] = [];
  let k = -1;
  for (const x of (tx.meta?.logMessages ?? []) as string[]) {
    if (/^Program \w+ invoke \[1\]$/.test(x)) logs[++k] = [];
    else if (k >= 0 && x.startsWith('Program log: ')) logs[k].push(x.slice(13));
  }
  return {
    ixs: tx.transaction?.message?.instructions ?? [],
    signers: ((tx.transaction?.message?.accountKeys ?? []) as { pubkey: string; signer: boolean }[]).filter((x) => x.signer).map((x) => x.pubkey),
    logs, err: !!tx.meta?.err, time: tx.blockTime ?? null,
  };
}
const opOf = (ix: Ix) => { try { return ix.programId === ORE_PROGRAM && ix.data ? bs58.decode(ix.data)[0] : -1; } catch { return -1; } };
// automate carries the authority first; deploy and checkpoint carry the signer first, then the authority
const authorityOf = (ix: Ix, op: number) => (op === 0 ? ix.accounts?.[0] : ix.accounts?.[1]);
const paysGali = (ixs: Ix[], wallet: string) =>
  ixs.some((ix) => ix.program === 'system' && ix.parsed?.type === 'transfer' && ix.parsed.info?.source === wallet && ix.parsed.info.destination === REVENUE_WALLET && Number(ix.parsed.info.lamports) > 0);

interface WalletRow { wallet: string; miner: string; last_sig: string | null; last_slot: number | null; gali_auto: boolean }

/** Applies one transaction of a Gali wallet's miner history: returns the round rows to upsert. */
function apply(w: WalletRow, sig: string, tx: Tx, slot = 0) {
  // keyed by round: one transaction can carry two entries for the same round (the upsert must touch each row once)
  const dep = new Map<number, Record<string, unknown>>(), ore = new Map<number, bigint>();
  // one row per transaction (the table's key): a second automate in the same transaction replaces the first
  const setups = new Map<string, { wallet: string; sig: string; slot: number; paid: boolean; closes: boolean }>();
  const out = () => ({
    setups: [...setups.values()],
    deploys: [...dep.values()],
    ores: [...ore].filter(([, g]) => g > 0n).map(([round_id, g]) => ({ wallet: w.wallet, round_id, ore: oreText(g), checkpoint_sig: sig })),
  });
  if (tx.err) return out();
  const fee = paysGali(tx.ixs, w.wallet);
  const at = tx.time ? new Date(tx.time * 1000).toISOString() : null;
  tx.ixs.forEach((ix, i) => {
    const op = opOf(ix);
    if (op < 0 || authorityOf(ix, op) !== w.wallet) return;
    const logs = tx.logs[i] ?? [];
    if (op === 0) {
      w.gali_auto = fee;
      // every setup and top-up, paid or not, in order: the jackpot's check reads the newest one before a deploy
      const closes = closesAutomation(ix.accounts);
      setups.set(sig, { wallet: w.wallet, sig, slot, closes, paid: !closes && setupPaid(ix.data ?? '', tx.ixs, w.wallet) });
    }
    else if (op === 6) {
      const m = logs.map((l) => l.match(/^Round #(\d+): deploying ([\d.]+) SOL to (\d+) squares/)).find(Boolean);
      if (!m || Number(m[3]) <= 0) return; // ORE ignores a second deploy in the same round
      const gali = tx.signers.includes(w.wallet) ? fee : w.gali_auto || tx.signers.includes(AI_EXECUTOR);
      const prev = dep.get(Number(m[1]));
      // X is SOL per square: the round's total is X * N (lamports, so the sum stays exact)
      const lam = Math.round(Number(m[2]) * 1e9) * Number(m[3]) + (prev ? Math.round(Number(prev.deployed_sol) * 1e9) : 0);
      const squares = Number(m[3]) + (prev ? Number(prev.squares) || 0 : 0);
      dep.set(Number(m[1]), { wallet: w.wallet, round_id: Number(m[1]), gali: gali || !!prev?.gali, deploy_sig: sig, deployed_sol: String(lam / 1e9), squares, at });
    } else if (op === 2) {
      const r = logs.map((l) => l.match(/^Round ID: (\d+)/)).find(Boolean);
      let g = 0n;
      for (const l of logs) { const x = l.match(/rewards: ([\d.]+) ORE/i); if (x) g += grams(x[1]); }
      if (r) ore.set(Number(r[1]), (ore.get(Number(r[1])) ?? 0n) + g);
    }
  });
  return out();
}

/** New Gali wallets from the revenue wallet: whoever paid Gali's fee in an ORE transaction. */
async function findWallets(budget: { tx: number }) {
  const { data: st } = await db.from('gali_ore_state').select('rev_last_sig').eq('id', 1).maybeSingle();
  const until = st?.rev_last_sig ?? undefined;
  const sigs = (await rpc('getSignaturesForAddress', [REVENUE_WALLET, { limit: 200, ...(until ? { until } : {}), commitment: 'finalized' }])) as { signature: string; slot: number; err: unknown }[];
  let added = 0, last = until;
  for (const s of sigs.reverse()) {
    if (budget.tx <= 0) break;
    if (!s.err) {
      budget.tx--;
      const tx = await readTx(s.signature);
      if (!tx) break; // not readable yet: try again next run
      for (const ix of tx.ixs) {
        const op = opOf(ix);
        const who = op >= 0 ? authorityOf(ix, op) : undefined;
        if (who && paysGali(tx.ixs, who)) {
          const { data } = await db.from('gali_ore_wallets').upsert({ wallet: who, miner: await minerPda(who), last_slot: s.slot - 1 }, { onConflict: 'wallet', ignoreDuplicates: true }).select('wallet');
          added += data?.length ?? 0;
          // a mining start in Gali: the fee is 1% of what the player put in (one deploy, or every round an autopilot buys)
          const fee = tx.ixs.reduce((n, x) => n + (x.program === 'system' && x.parsed?.type === 'transfer' && x.parsed.info?.source === who && x.parsed.info.destination === REVENUE_WALLET ? Number(x.parsed.info.lamports) : 0), 0);
          const { error: ee } = await db.from('gali_mining_events').upsert({ sig: s.signature, at: tx.time ? new Date(tx.time * 1000).toISOString() : new Date().toISOString(), wallet: who, kind: op === 0 ? 'autopilot' : 'deploy', sol: (fee * 100) / 1e9 }, { onConflict: 'sig', ignoreDuplicates: true });
          if (ee) throw ee;
          // a Gali autopilot is now the wallet's newest setup (the hourly history read confirms it in order)
          if (op === 0) await db.from('gali_ore_wallets').update({ gali_auto: true }).eq('wallet', who);
          break;
        }
      }
    }
    last = s.signature;
  }
  if (last && last !== until) await db.from('gali_ore_state').upsert({ id: 1, rev_last_sig: last, updated_at: new Date().toISOString() });
  return added;
}

type Sig = { signature: string; slot: number; err: unknown };
/** An account's transactions after `slot`, newest first. */
async function since(account: string, slot: number) {
  const out: Sig[] = [];
  for (let before: string | undefined, i = 0; i < 20; i++) {
    const p = (await rpc('getSignaturesForAddress', [account, { limit: 1000, ...(before ? { before } : {}), commitment: 'finalized' }])) as Sig[];
    const keep = p.filter((s) => s.slot > slot);
    out.push(...keep);
    if (p.length < 1000 || keep.length < p.length) break;
    before = p[p.length - 1].signature;
  }
  return out;
}

async function syncWallet(w: WalletRow, budget: { tx: number }, end: number) {
  // the miner account's and the automation account's transactions after the cursor slot, oldest first.
  // Both: an automation setup does not always touch the miner account, and it decides whether autopilot rounds are Gali's.
  const from = w.last_slot ?? 0;
  const seen = new Set<string>();
  const fresh = [...(await since(w.miner, from)), ...(await since(await pdaOf('automation', w.wallet), from))]
    .filter((s) => !seen.has(s.signature) && seen.add(s.signature))
    .sort((a, b) => a.slot - b.slot);
  // only whole slots: the cursor is a slot, so stop at a slot boundary
  let stop = fresh.length;
  if (fresh.length > budget.tx) { stop = budget.tx; while (stop > 0 && fresh[stop].slot === fresh[stop - 1].slot) stop--; }
  let done = 0;
  const save = async () => {
    const { error } = await db.from('gali_ore_wallets').update({ last_sig: w.last_sig, last_slot: w.last_slot, gali_auto: w.gali_auto, updated_at: new Date().toISOString() }).eq('wallet', w.wallet);
    if (error) throw error;
  };
  for (let i = 0; i < stop; i++) {
    const s = fresh[i];
    if (Date.now() > end && s.slot !== fresh[i - 1]?.slot) break;
    if (!s.err) {
      budget.tx--;
      const tx = await readTx(s.signature);
      if (!tx) break; // not finalized yet
      const { deploys, ores, setups } = apply(w, s.signature, tx, s.slot);
      if (setups.length) { const { error } = await db.from('gali_auto_setups').upsert(setups, { onConflict: 'wallet,sig' }); if (error) throw error; }
      if (deploys.length) { const { error } = await db.from('gali_round_ore').upsert(deploys, { onConflict: 'wallet,round_id' }); if (error) throw error; }
      if (ores.length) { const { error } = await db.from('gali_round_ore').upsert(ores, { onConflict: 'wallet,round_id' }); if (error) throw error; }
    }
    done++;
    // the cursor moves only past a finished slot
    if (fresh[i + 1]?.slot !== s.slot) { w.last_sig = s.signature; w.last_slot = s.slot; if (done >= 25) { await save(); done = 0; } }
  }
  await save();
  return { left: fresh.length - stop };
}

/** Gali players mining right now: their miner is in this round (or the one just drawn) through a Gali autopilot or a Gali deploy. */
async function miningNow() {
  const { data: ws, error } = await db.from('gali_ore_wallets').select('wallet,miner,gali_auto');
  if (error) throw error;
  const since = new Date(Date.now() - 5 * 60_000).toISOString();
  const { data: ev } = await db.from('gali_mining_events').select('wallet,kind').gte('at', since);
  const manual = new Set((ev ?? []).map((e) => e.wallet));
  const auto = new Set((ev ?? []).filter((e) => e.kind === 'autopilot').map((e) => e.wallet));
  const list = (ws ?? []) as { wallet: string; miner: string; gali_auto: boolean }[];
  const keys = [BOARD, ...list.map((w) => w.miner)];
  const acc: (Uint8Array | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) {
    const r = await rpc('getMultipleAccounts', [keys.slice(i, i + 100), { encoding: 'base64', commitment: 'confirmed' }]);
    for (const v of r.value) acc.push(v ? Uint8Array.from(atob(v.data[0]), (c) => c.charCodeAt(0)) : null);
  }
  const u64 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.length).getBigUint64(o, true);
  const board = acc[0];
  if (!board) throw new Error('board not readable');
  const round = u64(board, 8);
  let n = 0;
  list.forEach((w, i) => {
    const d = acc[i + 1];
    if (!d || d.length < 8 + 664) return;
    const rid = u64(d, 8 + 656);
    let put = 0n;
    for (let k = 0; k < 25; k++) put += u64(d, 8 + 56 + k * 8);
    if (rid + 1n >= round && put > 0n && (w.gali_auto || auto.has(w.wallet) || manual.has(w.wallet))) n++;
  });
  const { error: se } = await db.from('gali_ore_state').update({ mining_now: n, mining_at: new Date().toISOString() }).eq('id', 1);
  if (se) throw se;
  return n;
}

/**
 * "Own at least 1 ORE" campaign: every Gali player's unrefined, unclaimed ORE (Miner.rewards_ore), read from ORE's
 * miner accounts and saved to gali_ore_holdings for gali_one_ore(). Only while the `one_ore` switch is on (or on
 * action "holders", for a test). Bots are skipped. About 2 RPC calls a run for ~200 players.
 */
const pdaCache = new Map<string, string>();
async function holders(force = false) {
  if (!force) {
    const { data: sw } = await db.from('game_switches').select('on').eq('key', 'one_ore').maybeSingle();
    if (sw?.on !== true) return null;
  }
  const [mi, ow, bo] = await Promise.all([
    db.from('gali_miners').select('wallet').limit(5000),
    db.from('gali_ore_wallets').select('wallet,miner'),
    db.from('gali_bots').select('wallet'),
  ]);
  if (mi.error) throw mi.error;
  if (ow.error) throw ow.error;
  const bots = new Set(((bo.data ?? []) as { wallet: string }[]).map((b) => b.wallet));
  for (const w of (ow.data ?? []) as { wallet: string; miner: string }[]) if (w.miner) pdaCache.set(w.wallet, w.miner);
  const wallets = [...new Set([...((mi.data ?? []) as { wallet: string }[]).map((m) => m.wallet), ...pdaCache.keys()])].filter((w) => !bots.has(w));
  const list: { wallet: string; miner: string }[] = [];
  for (const w of wallets) {
    let m = pdaCache.get(w);
    if (!m) {
      try { m = await minerPda(w); pdaCache.set(w, m); } catch { continue; }
    }
    list.push({ wallet: w, miner: m });
  }
  const at = new Date().toISOString();
  const rows: { wallet: string; unrefined: string; at: string }[] = [];
  for (let i = 0; i < list.length; i += 100) {
    const part = list.slice(i, i + 100);
    const r = await rpc('getMultipleAccounts', [part.map((x) => x.miner), { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 8 + 696, length: 8 } }]);
    r.value.forEach((v: { data: [string, string] } | null, k: number) => {
      const d = v ? Uint8Array.from(atob(v.data[0]), (c) => c.charCodeAt(0)) : null;
      const g = d && d.length >= 8 ? new DataView(d.buffer, d.byteOffset, 8).getBigUint64(0, true) : 0n;
      rows.push({ wallet: part[k].wallet, unrefined: g.toString(), at });
    });
  }
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from('gali_ore_holdings').upsert(rows.slice(i, i + 500), { onConflict: 'wallet' });
    if (error) throw error;
  }
  return { read: rows.length, holders: rows.filter((x) => BigInt(x.unrefined) >= 100_000_000_000n).length };
}
/** The campaign read never stops the rest of a run. */
const holdersSafe = (force = false) => holders(force).catch((e) => ({ error: scrub(e) }));

/** Rows saved before squares were stored: re-read each deploy transaction and save the round total. Touches only deployed_sol and squares. */
async function fixTotals(end: number) {
  const { data, error } = await db.from('gali_round_ore').select('wallet,round_id,deploy_sig').is('squares', null).not('deploy_sig', 'is', null)
    .order('gali', { ascending: false, nullsFirst: false }).limit(300);
  if (error) throw error;
  let fixed = 0, missing = 0;
  for (const r of (data ?? []) as { wallet: string; round_id: number; deploy_sig: string }[]) {
    if (Date.now() > end) break;
    const tx = await readTx(r.deploy_sig);
    if (!tx) { missing++; continue; }
    const row = apply({ wallet: r.wallet, miner: '', last_sig: null, last_slot: null, gali_auto: false }, r.deploy_sig, tx).deploys.find((d) => Number(d.round_id) === Number(r.round_id));
    // no deploy log for this round in that transaction: mark it read (squares 0) and leave the amount as it is
    const patch = row ? { deployed_sol: row.deployed_sol, squares: row.squares } : { squares: 0 };
    const { error: ue } = await db.from('gali_round_ore').update(patch).eq('wallet', r.wallet).eq('round_id', r.round_id);
    if (ue) throw ue;
    if (row) fixed++; else missing++;
  }
  const { count } = await db.from('gali_round_ore').select('wallet', { count: 'exact', head: true }).is('squares', null).not('deploy_sig', 'is', null);
  return { fixed, missing, left: count };
}

/**
 * One-off, resumable: for wallets synced before gali_auto_setups existed, record every automation setup and top-up at
 * or before the sync cursor back to the newest close (later ones the sync records). Walks the history newest first.
 */
async function backfillSetups(end: number) {
  const { data, error } = await db.from('gali_ore_wallets').select('wallet,last_slot,setups_before').eq('setups_checked', false);
  if (error) throw error;
  const out: Record<string, string> = {};
  const all = (data ?? []) as { wallet: string; last_slot: number | null; setups_before: string | null }[];
  const runEnd = end;
  for (const [k, w] of all.entries()) {
    if (Date.now() > runEnd) break;
    // a fair share of what is left of the run, so one long history does not hold up the rest
    end = Math.min(runEnd, Date.now() + Math.max(5_000, (runEnd - Date.now()) / (all.length - k)));
    const auto = await pdaOf('automation', w.wallet);
    let before = w.setups_before ?? undefined, found = false, done = false, timedOut = false;
    while (!found && !done && !timedOut) {
      const p = (await rpc('getSignaturesForAddress', [auto, { limit: 1000, ...(before ? { before } : {}), commitment: 'finalized' }])) as Sig[];
      // read 25 at a time, then go through them in order (newest first)
      const want = p.filter((s) => !s.err && (w.last_slot === null || s.slot <= w.last_slot));
      const txs = new Map<string, Tx | null>();
      for (let i = 0; i < want.length && Date.now() < end; i += 25) {
        const part = want.slice(i, i + 25);
        const got = await Promise.all(part.map((s) => readTx(s.signature).catch(() => null)));
        part.forEach((s, j) => txs.set(s.signature, got[j]));
        // stop reading ahead once this part holds a close: nothing older matters
        if (got.some((t) => t && t.signers.includes(w.wallet) && t.ixs.some((x) => opOf(x) === 0 && x.accounts?.[0] === w.wallet && closesAutomation(x.accounts)))) break;
      }
      for (const s of p) {
        if (s.err || (w.last_slot !== null && s.slot > w.last_slot)) { before = s.signature; continue; }
        if (!txs.has(s.signature)) { timedOut = true; break; }
        const tx = txs.get(s.signature) ?? null;
        if (!tx) { timedOut = true; break; } // not readable just now: carry on from here next run
        before = s.signature;
        if (!tx.signers.includes(w.wallet)) continue;
        const ixs = tx.ixs.filter((x) => opOf(x) === 0 && x.accounts?.[0] === w.wallet);
        if (!ixs.length) continue;
        const ix = ixs[ixs.length - 1];
        const closes = closesAutomation(ix.accounts);
        const { error: e2 } = await db.from('gali_auto_setups').upsert({ wallet: w.wallet, sig: s.signature, slot: s.slot, closes, paid: !closes && setupPaid(ix.data ?? '', tx.ixs, w.wallet) }, { onConflict: 'wallet,sig' });
        if (e2) throw e2;
        // everything since the newest close decides; older setups do not matter
        if (closes) { found = true; break; }
      }
      if (p.length < 1000 && !timedOut) done = true;
    }
    if (found || done) {
      await db.from('gali_ore_wallets').update({ setups_checked: true, setups_before: null }).eq('wallet', w.wallet);
      out[w.wallet.slice(0, 6)] = found ? 'back to a close' : 'whole history';
    } else {
      await db.from('gali_ore_wallets').update({ setups_before: before ?? null }).eq('wallet', w.wallet);
      out[w.wallet.slice(0, 6)] = 'continues next run';
    }
  }
  return out;
}

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret || req.headers.get('x-cron-secret') !== secret) return json(401, { error: 'not allowed' });
  if (!RPC) return json(500, { error: 'missing RPC_URL' });
  const end = Date.now() + RUN_MS, budget = { tx: MAX_TX };
  const body = await req.json().catch(() => ({}));
  const action = String(body?.action ?? '');
  try {
    if (action === 'fix-totals') return json(200, await fixTotals(end));
    if (action === 'holders') return json(200, { holders: await holders(true) });
    if (action === 'setups') return json(200, await backfillSetups(end));
    if (action === 'sync') {
      // gali-jackpot asks for these wallets first: a jackpot verdict waits on their history being read
      const want = body?.wallets;
      const list = Array.isArray(want) ? want.filter((x: unknown) => typeof x === 'string').slice(0, 20) : [];
      const { data: rows, error: se } = await db.from('gali_ore_wallets').select('wallet,miner,last_sig,last_slot,gali_auto').in('wallet', list);
      if (se) throw se;
      const report: Record<string, unknown> = {};
      for (const w of (rows ?? []) as WalletRow[]) {
        if (budget.tx <= 0 || Date.now() > end) break;
        report[w.wallet.slice(0, 6)] = await syncWallet(w, budget, end);
      }
      return json(200, { read: MAX_TX - budget.tx, wallets: report });
    }
    const found = await findWallets(budget);
    if (action === 'fast') return json(200, { found, mining: await miningNow(), holders: await holdersSafe() });
    const { data: wallets, error } = await db.from('gali_ore_wallets').select('wallet,miner,last_sig,last_slot,gali_auto').order('updated_at');
    if (error) throw error;
    const report: Record<string, unknown> = {};
    for (const w of (wallets ?? []) as WalletRow[]) {
      if (budget.tx <= 0 || Date.now() > end) break;
      report[w.wallet.slice(0, 6)] = await syncWallet(w, budget, end);
    }
    return json(200, { found, read: MAX_TX - budget.tx, mining: await miningNow(), wallets: report });
  } catch (e) {
    console.error('gali-ore failed:', scrub(e));
    return json(500, { error: scrub(e) });
  }
});
