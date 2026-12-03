// Clan Pool worker, called every minute by pg_cron; each call works for about 45 seconds.
// Secrets: CLAN_KEY (every pool wallet comes from it), EXECUTOR_KEY (pays network fees), RPC_URL, CRON_SECRET,
// CLAN_POOL ('on' to mine; anything else finishes open rounds and still pays members, but starts nothing new).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { Connection, Keypair } from './deps.ts';
import { scan, step, type Claim, type Ctx, type Payout, type Pool, type Round } from './core.ts';
import { loadKey } from '../autopilot/core.ts';
import { clanSeed } from '../_shared/clanKey.ts';
import { scrub } from '../_shared/scrub.ts';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const ok = <T>(r: { data: T; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data; };

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret || req.headers.get('x-cron-secret') !== secret) return json(401, { error: 'not allowed' });
  const url = Deno.env.get('RPC_URL'), raw = Deno.env.get('EXECUTOR_KEY'), clanKey = Deno.env.get('CLAN_KEY');
  if (!url || !raw || !clanKey) return json(500, { error: 'missing secrets' });
  const holder = crypto.randomUUID();
  if (!ok(await db.rpc('gali_clan_lease_take', { p_holder: holder, p_secs: 90 }))) return json(200, { busy: true });
  const ctx: Ctx = {
    conn: new Connection(url, 'confirmed'), payer: loadKey(raw), mine: Deno.env.get('CLAN_POOL') === 'on', oreSol: null,
    keyOf: (id) => Keypair.fromSeed(clanSeed(clanKey, id)),
    db: {
      pools: async () => ok(await db.from('gali_clan_pools').select('clan_id, address, lamports, round_bps, skip_expensive, active, open_round')) as Pool[],
      round: async (c) => ok(await db.from('gali_clan_rounds').select('*').eq('clan_id', c).eq('status', 'open').maybeSingle()) as Round | null,
      payouts: async (c) => ok(await db.from('gali_clan_payouts').select('id, wallet, kind, amount::text, sig, tx, last_valid').eq('clan_id', c).eq('status', 'ready').lte('retry_at', new Date().toISOString()).order('id').limit(10)) as unknown as Payout[],
      claim: async (c) => ok(await db.from('gali_clan_claims').select('id, wallet, part, sig, tx, last_valid').eq('clan_id', c).eq('status', 'open').order('id').limit(1).maybeSingle()) as Claim | null,
      rpc: async <T>(fn: string, args: Record<string, unknown>) => ok(await db.rpc(fn, args)) as T,
    },
  };
  const log: Record<string, string> = {};
  const end = Date.now() + 38_000;
  try {
    // a wrong network would count fake SOL as real
    if ((await ctx.conn.getGenesisHash()) !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') return json(500, { error: 'RPC_URL is not mainnet' });
    while (Date.now() < end) {
      const m = ok(await db.from('gali_ore_market').select('sol_usd, ore_usd, prices_at').eq('id', 1).maybeSingle());
      ctx.oreSol = m && m.sol_usd > 0 && Date.now() - Date.parse(m.prices_at) < 30 * 60_000 ? m.ore_usd / m.sol_usd : null;
      const pools = await ctx.db.pools();
      for (let i = 0; i < pools.length && Date.now() < end; i += 5) {
        await Promise.all(pools.slice(i, i + 5).map(async (p) => {
          try { log[p.clan_id] = await step(ctx, p); } catch (e) { log[p.clan_id] = `error ${scrub(e, 140)}`; }
        }));
      }
      await new Promise((r) => setTimeout(r, 4000));
    }
    // after the money work: about 10 seconds looking for deposits the app never reported, a random pool first
    const all = (ok(await db.from('gali_clan_pools').select('clan_id, address, scan_sig')) as { clan_id: number; address: string; scan_sig: string | null }[]).sort(() => Math.random() - 0.5);
    const stop = Date.now() + 10_000;
    for (const p of all) {
      if (Date.now() > stop) break;
      try {
        const who = new Set<string>();
        for (const t of ['gali_clan_members', 'gali_clan_past']) for (const x of ok(await db.from(t).select('wallet').eq('clan_id', p.clan_id)) as { wallet: string }[]) who.add(x.wallet);
        const r = await scan(ctx, p, who, Math.min(stop, Date.now() + 4000), async (sig) => { ok(await db.from('gali_clan_pools').update({ scan_sig: sig }).eq('clan_id', p.clan_id)); });
        if (r !== 'scanned') log[`scan ${p.clan_id}`] = r;
      } catch (e) { log[`scan ${p.clan_id}`] = scrub(e, 140); }
    }
    const stuck = ok(await db.from('gali_clan_rounds').select('clan_id, round_id').eq('status', 'open').lt('opened_at', new Date(Date.now() - 30 * 60_000).toISOString())) as unknown[];
    if (stuck.length) console.error('POOL ROUNDS STUCK over 30 minutes', JSON.stringify(stuck));
  } finally {
    await db.rpc('gali_clan_lease_take', { p_holder: holder, p_secs: 0 });
  }
  console.log(JSON.stringify(log));
  return json(200, log);
});
