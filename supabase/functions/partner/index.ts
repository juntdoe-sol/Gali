// The partner page (admin.gali.lol/ORE): live Gali numbers, updates, meeting minutes and the plan for one partner team.
// The partner opens it with a passcode the team gave them; the server checks it (sha256 in partner_access) on every
// call. Numbers are totals only (partner_stats): never a wallet, name or email. Wrong passcodes are counted per
// network (salted IP hash) and blocked after 10 an hour. Posts are written by the team on the admin page (team function).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { scrub } from '../_shared/scrub.ts';

const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const db = createClient(Deno.env.get('SUPABASE_URL')!, SERVICE_KEY);
const ORIGINS = ['https://admin.gali.lol'];
const WRONG_PER_HOUR = 10;

const corsFor = (req: Request) => {
  const o = req.headers.get('origin') ?? '';
  return {
    'Access-Control-Allow-Origin': ORIGINS.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o) ? o : ORIGINS[0],
    'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
};
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
/** Compare two hex strings in constant time. */
const same = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};
const ipOf = (req: Request) => (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || req.headers.get('cf-connecting-ip') || 'unknown';

Deno.serve(async (req) => {
  const cors = corsFor(req);
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } });
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  try {
    if (Number(req.headers.get('content-length') ?? 0) > 2000) return reply(413, { error: 'too big' });
    const body = await req.json().catch(() => ({}));
    const partner = String(body.partner ?? '').toLowerCase();
    const code = String(body.code ?? '').trim().toLowerCase().slice(0, 200);
    if (!/^[a-z0-9-]{2,30}$/.test(partner) || !code) return reply(400, { error: 'Enter the passcode.' });

    const ipHash = await sha(`gali-partner:${ipOf(req)}:${SERVICE_KEY.slice(-24)}`);
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await db.from('partner_tries').select('id', { count: 'exact', head: true }).eq('ip_hash', ipHash).gte('at', since);
    if ((count ?? 0) >= WRONG_PER_HOUR) return reply(429, { error: 'Too many wrong passcodes. Try again in an hour.' });

    const { data: access, error: ae } = await db.from('partner_access').select('partner, code_sha256, targets').eq('partner', partner).maybeSingle();
    if (ae) throw ae;
    if (!access || !same(await sha(code), access.code_sha256)) {
      await db.from('partner_tries').insert({ ip_hash: ipHash, partner });
      return reply(401, { error: 'That passcode is not right.' });
    }

    const [stats, posts] = await Promise.all([
      db.rpc('partner_stats'),
      db.from('partner_posts').select('id, kind, title, body, happened_on, posted_by, updated_at').eq('partner', partner).order('happened_on', { ascending: false }).order('id', { ascending: false }).limit(200),
    ]);
    if (stats.error) throw stats.error;
    if (posts.error) throw posts.error;
    return reply(200, { partner, stats: stats.data, targets: access.targets, posts: posts.data });
  } catch (e) {
    console.error('partner', scrub(e));
    return reply(500, { error: 'Something went wrong. Try again.' });
  }
});
