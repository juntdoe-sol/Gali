// Gali clans (sql/clans.sql) and the Clan Pool's requests (sql/clan-pool.sql). This function never sends money: it checks
// deposits on chain and writes requests down; the clan-pool worker does the sending.
// Signed in with the same pass as play and dm (../_shared/pass.ts); every action is for the pass's own wallet.
//
// Calls (POST, JSON body with `a` for the action and `pass`):
//   view    {}                   this wallet's clan (members, ORE, ranks), invites to it, clans it applied to;
//                                the owner also gets open applications and invites
//   list    { period, q? }       clans by rank: period 'week' (from Monday 00:00 UTC) or 'all'; q searches name/tag
//   create  { name, tag }        make a clan (level 10+, not in a clan)
//   invite  { name }             owner: invite a player by Gali name
//   answer  { clan, yes }        accept or decline an invite to this wallet
//   apply   { clan }             ask to join a clan
//   unapply { clan }             withdraw that ask
//   review  { wallet, yes }      owner: approve or reject an application (no also cancels an invite)
//   leave   {}                   leave the clan (owner: the longest member takes over; alone: the clan is deleted)
//   kick    { wallet }           owner: remove a member
//   pool    {}                   this wallet's pools: stake, ORE share, payouts, rounds, and the pool's signed address
//   deposit { clan, sig }        count a SOL transfer from this wallet to the pool
//   withdraw{ lamports }         ask for SOL back
//   claim   { clan, part }       ask for 1-100 percent of this wallet's ORE (also after leaving)
//   settings{ bps, skip }        owner: percent of the pool per round, skip expensive rounds
//   logo    { image }            owner: base64 PNG or JPEG, up to 300 KB and 1024 px
// Deploy: npx supabase functions deploy clan
// Secrets: DM_SECRET (shared with dm and play), CLAN_KEY (pool wallets), TICKET_KEY (signs pool addresses), SOLANA_RPC
import { createClient } from 'npm:@supabase/supabase-js@2';
import { isWallet, readPass } from '../_shared/pass.ts';
import { scrub } from '../_shared/scrub.ts';
import { rpc as chain } from '../_shared/solana.ts';
import { clanSeed } from '../_shared/clanKey.ts';
import { cleanLogo } from '../_shared/imageType.ts';
import { ed25519 } from 'npm:@noble/curves@2.4.0/ed25519.js';
import bs58 from 'npm:bs58@6';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
function fail(e: unknown) {
  console.error('clan', scrub(e));
  return reply(500, { error: 'Something went wrong. Try again.' });
}

// Keep in step with app/src/game/clanRules.ts and gali_clan_create in sql/clans.sql (the database has the last word).
const cleanName = (n: unknown) => String(n ?? '').trim().replace(/\s+/g, ' ');
const NAME_RE = /^[A-Za-z0-9 ]{3,16}$/;
const TAG_RE = /^[A-Z0-9]{2,4}$/;
const clanId = (v: unknown) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** Run a clan function. A P0001 error is a message for the player; anything else is ours. */
async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    if (error.code === 'P0001') return { bad: reply(400, { error: error.message }) };
    throw error;
  }
  return { data };
}

const poolAddress = (clan: number) => bs58.encode(ed25519.getPublicKey(clanSeed(Deno.env.get('CLAN_KEY'), clan)));
/** The app only sends SOL to a pool address signed with the key whose public half is built into it (game/ticket.ts). */
function signPool(clan: number, address: string): string {
  const hex = Deno.env.get('TICKET_KEY') ?? '';
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('TICKET_KEY is not set');
  const seed = Uint8Array.from(hex.match(/../g)!, (x) => parseInt(x, 16));
  return btoa(String.fromCharCode(...ed25519.sign(new TextEncoder().encode(`gali-clan-pool|${clan}|${address}`), seed)));
}
/** SOLANA_RPC must be mainnet: on any other network fake SOL would count as real. Checked once per start. */
let mainnet = false;
async function needMainnet() {
  if (!mainnet && (await chain('getGenesisHash', [])) !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') throw new Error('SOLANA_RPC is not mainnet');
  mainnet = true;
}
type Ix = { program?: string; parsed?: { type?: string; info?: { source?: string; destination?: string; lamports?: number } } };
/** Lamports `wallet` sent to `to` with top-level transfers in finalized transaction `sig`, or what to tell the player. */
async function sentTo(sig: string, wallet: string, to: string): Promise<number | string> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(sig)) return 'That payment does not look right.';
  const tx = await chain('getTransaction', [sig, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]);
  if (!tx) return 'The payment is not final yet. Wait a moment.';
  if (tx.meta?.err) return 'That payment failed on chain.';
  let got = 0;
  for (const ix of (tx.transaction?.message?.instructions ?? []) as Ix[]) {
    const i = ix.parsed?.info;
    if (ix.program === 'system' && ix.parsed?.type === 'transfer' && i?.source === wallet && i?.destination === to) got += Number(i.lamports) || 0;
  }
  return got > 0 ? got : 'That payment did not go to this clan pool.';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  try {
    if (Number(req.headers.get('content-length') ?? 0) > 420_000) return reply(413, { error: 'too big' });
    const q = await req.json();
    const me = await readPass(q?.pass);
    if (!me) return reply(401, { error: 'Sign in again.' });
    const a = String(q?.a ?? '');

    if (a === 'view') {
      const r = await rpc('gali_clan_view', { p_wallet: me });
      return r.bad ?? reply(200, { ok: true, ...(r.data as Record<string, unknown>) });
    }
    if (a === 'list') {
      const period = q.period === 'week' ? 'week' : 'all';
      const search = cleanName(q.q).replace(/[^A-Za-z0-9 ]/g, '').slice(0, 16);
      const r = await rpc('gali_clan_list', { p_period: period, p_search: search, p_limit: 50 });
      return r.bad ?? reply(200, { ok: true, clans: r.data ?? [] });
    }
    if (a === 'pool') {
      // an owner whose clan has no pool yet (made before pools, or a crash while making it) gets one
      const { data: own } = await db.from('gali_clans').select('id').eq('owner', me).maybeSingle();
      if (own) { const x = await rpc('gali_clan_pool_open', { p_clan: own.id, p_owner: me, p_address: poolAddress(own.id) }); if (x.bad) return x.bad; }
      const r = await rpc('gali_clan_pool_view', { p_wallet: me });
      if (r.bad) return r.bad;
      return reply(200, { ok: true, pools: (r.data as { clan: number; address: string }[]).map((p) => { const address = poolAddress(p.clan); return { ...p, address, sig: signPool(p.clan, address) }; }) });
    }
    let r: { bad?: Response; data?: unknown };
    switch (a) {
      case 'create': {
        const name = cleanName(q.name);
        const tag = String(q.tag ?? '').trim().toUpperCase();
        if (!NAME_RE.test(name)) return reply(400, { error: 'Name: 3-16 letters, numbers or spaces.' });
        if (!TAG_RE.test(tag)) return reply(400, { error: 'Tag: 2-4 letters or numbers.' });
        clanSeed(Deno.env.get('CLAN_KEY'), 1); // no pool key, no new clans
        r = await rpc('gali_clan_create', { p_wallet: me, p_name: name, p_tag: tag });
        if (!r.bad) r = await rpc('gali_clan_pool_open', { p_clan: r.data, p_owner: me, p_address: poolAddress(Number(r.data)) });
        break;
      }
      case 'invite': {
        const name = String(q.name ?? '').trim().slice(0, 24);
        if (!name) return reply(400, { error: 'Type a Gali name.' });
        r = await rpc('gali_clan_invite', { p_owner: me, p_name: name });
        break;
      }
      case 'answer':
      case 'apply':
      case 'unapply': {
        const clan = clanId(q.clan);
        if (!clan) return reply(400, { error: 'Pick a clan.' });
        r = a === 'answer'
          ? await rpc('gali_clan_answer', { p_wallet: me, p_clan: clan, p_yes: q.yes === true })
          : await rpc(a === 'apply' ? 'gali_clan_apply' : 'gali_clan_unapply', { p_wallet: me, p_clan: clan });
        break;
      }
      case 'review':
      case 'kick': {
        if (!isWallet(q.wallet)) return reply(400, { error: 'Pick a player.' });
        r = a === 'review'
          ? await rpc('gali_clan_review', { p_owner: me, p_wallet: q.wallet, p_yes: q.yes === true })
          : await rpc('gali_clan_kick', { p_owner: me, p_wallet: q.wallet });
        break;
      }
      case 'deposit': {
        const clan = clanId(q.clan);
        if (!clan) return reply(400, { error: 'Pick a clan.' });
        const sig = String(q.sig ?? '');
        await needMainnet();
        const got = await sentTo(sig, me, poolAddress(clan));
        if (typeof got === 'string') return reply(400, { error: got });
        r = await rpc('gali_clan_deposit', { p_clan: clan, p_wallet: me, p_sig: sig, p_lamports: got });
        break;
      }
      case 'withdraw':
        r = await rpc('gali_clan_withdraw', { p_wallet: me, p_lamports: Number.isSafeInteger(q.lamports) ? q.lamports : 0 });
        break;
      case 'claim': {
        const clan = clanId(q.clan);
        if (!clan) return reply(400, { error: 'Pick a clan.' });
        r = await rpc('gali_clan_claim', { p_wallet: me, p_clan: clan, p_part: Number.isInteger(q.part) ? q.part : 0 });
        break;
      }
      case 'settings':
        r = await rpc('gali_clan_settings', { p_owner: me, p_bps: Number.isInteger(q.bps) ? q.bps : 0, p_skip: q.skip === true });
        break;
      case 'logo': {
        const { data: c } = await db.from('gali_clans').select('id, logo, logo_at').eq('owner', me).maybeSingle();
        if (c?.logo_at && Date.now() - Date.parse(c.logo_at) < 3_600_000) return reply(400, { error: 'Change the logo once an hour.' });
        if (!c) return reply(400, { error: 'Only the clan owner can do that.' });
        let img: Uint8Array;
        try { img = Uint8Array.from(atob(String(q.image ?? '')), (x) => x.charCodeAt(0)); } catch { return reply(400, { error: 'That picture could not be read.' }); }
        if (img.length > 300 * 1024) return reply(400, { error: 'Use a picture under 300 KB.' });
        const pic = cleanLogo(img);
        if (!pic) return reply(400, { error: 'Use a PNG or JPEG picture, up to 1024 by 1024.' });
        const type = pic.type;
        const path = `${c.id}-${crypto.randomUUID()}.${type}`;
        const up = await db.storage.from('clan-logos').upload(path, pic.data, { contentType: `image/${type}` });
        if (up.error) throw up.error;
        r = await rpc('gali_clan_logo', { p_owner: me, p_url: db.storage.from('clan-logos').getPublicUrl(path).data.publicUrl });
        const old = String(c.logo ?? '').split('/clan-logos/')[1];
        if (!r.bad && old) await db.storage.from('clan-logos').remove([old]);
        break;
      }
      case 'leave': {
        // an owner alone may drop a clan only while its pool wallet is empty, so an unreported deposit is never left behind
        const { data: own } = await db.from('gali_clans').select('id').eq('owner', me).maybeSingle();
        if (own) {
          const { count } = await db.from('gali_clan_members').select('wallet', { count: 'exact', head: true }).eq('clan_id', own.id);
          if ((count ?? 0) <= 1 && Number((await chain('getBalance', [poolAddress(own.id), { commitment: 'confirmed' }]))?.value ?? 1) > 0) return reply(400, { error: "A clan can't be closed. Invite a member who can take over first." });
        }
        r = await rpc('gali_clan_leave', { p_wallet: me });
        break;
      }
      default:
        return reply(400, { error: 'unknown action' });
    }
    return r.bad ?? reply(200, { ok: true });
  } catch (e) {
    return fail(e);
  }
});
