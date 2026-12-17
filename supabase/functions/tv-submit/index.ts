// Fan art sent in from tv.gali.lol (Memes & Fan Art). No sign-in: one picture or video a week per name
// ("Made by", so @juntdoe and juntdoe count as one) and per browser, plus a per-network backstop so one person
// can't flood the review queue. IPs and browser ids are stored only as salted hashes. The file goes straight to
// the private gali-tv-submissions bucket through a signed upload URL, and nothing airs until a Gali TV admin
// approves it on the admin page (tv-admin).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { cors, reply } from '../_shared/solana.ts';
import { scrub } from '../_shared/scrub.ts';

const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const db = createClient(Deno.env.get('SUPABASE_URL')!, SERVICE_KEY);
const BUCKET = 'gali-tv-submissions';
const WEEK_MS = 7 * 864e5;
const PER_NETWORK = 3; // a week, so a family or a cafe on one connection still gets a few posts
const DAILY_CAP = 150; // everyone together, so storage can't be filled
const VIDEO: Record<string, string> = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
const IMAGE: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_IMAGE = 10 * 1024 * 1024;
const MAX_VIDEO = 50 * 1024 * 1024;
const MAX_SECONDS = 180;

const clean = (v: unknown, max: number) => String(v ?? '').trim().replace(/[<>]/g, '').slice(0, max);
const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const salted = (kind: string, v: string) => sha(`gali-tv-fan:${kind}:${v}:${SERVICE_KEY.slice(-24)}`);
/** "@Juntdoe", "juntdoe" and "x.com/juntdoe" are the same person. */
const handleNorm = (c: string) => c.toLowerCase().replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//, '').replace(/^@/, '').replace(/[^a-z0-9_]/g, '');
const ipOf = (req: Request) => (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || req.headers.get('cf-connecting-ip') || '';
const since = () => new Date(Date.now() - WEEK_MS).toISOString();
const DONE = ['pending', 'approved', 'rejected'];

/** The last finished post in the past 7 days from this browser or this name, and when the next one opens. */
async function lastFor(filters: { device_hash?: string; handle_norm?: string }) {
  const ors = Object.entries(filters).filter(([, v]) => v).map(([k, v]) => `${k}.eq.${v}`);
  if (!ors.length) return { last: null, next_at: null };
  const { data, error } = await db.from('gali_tv_submissions').select('id,title,credit,status,reason,created_at')
    .or(ors.join(',')).in('status', DONE).gte('created_at', since())
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  return data ? { last: data, next_at: new Date(new Date(data.created_at).getTime() + WEEK_MS).toISOString() } : { last: null, next_at: null };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  try {
    const body = await req.json();
    const action = String(body.action ?? '');
    const device = clean(body.device, 64);
    const device_hash = /^[a-z0-9-]{16,64}$/i.test(device) ? await salted('device', device) : '';

    if (action === 'status') return reply(200, await lastFor({ device_hash }));

    if (action === 'start') {
      if (!device_hash) return reply(400, { error: 'Reload the page and try again.' });
      const title = clean(body.title, 80), credit = clean(body.credit, 40), description = clean(body.description, 300);
      if (!title) return reply(400, { error: 'Give it a title.' });
      const handle_norm = handleNorm(credit);
      if (handle_norm.length < 2) return reply(400, { error: 'Say who made it: your X handle or a name.' });
      const type = String(body.type ?? ''), size = Number(body.size);
      const ext = VIDEO[type] ?? IMAGE[type];
      if (!ext) return reply(400, { error: 'Send a PNG, JPG or WebP picture, or an MP4, WebM or MOV video.' });
      const isVideo = Boolean(VIDEO[type]);
      if (!(size > 0) || size > (isVideo ? MAX_VIDEO : MAX_IMAGE)) return reply(400, { error: isVideo ? 'Videos can be up to 50 MB.' : 'Pictures can be up to 10 MB.' });
      const duration = num(body.duration_s);
      if (isVideo && duration && duration > MAX_SECONDS + 1) return reply(400, { error: 'Videos can be up to 3 minutes.' });

      const { last, next_at } = await lastFor({ device_hash, handle_norm });
      if (last) return reply(429, { error: 'One fan art a week per person.', last, next_at });
      const ip = ipOf(req);
      const ip_hash = ip ? await salted('ip', ip) : null;
      if (ip_hash) {
        const { count } = await db.from('gali_tv_submissions').select('id', { count: 'exact', head: true }).eq('ip_hash', ip_hash).in('status', DONE).gte('created_at', since());
        if ((count ?? 0) >= PER_NETWORK) return reply(429, { error: 'This connection already sent a few posts this week. Try again next week.' });
      }
      const { count } = await db.from('gali_tv_submissions').select('id', { count: 'exact', head: true }).gte('created_at', new Date(Date.now() - 864e5).toISOString());
      if ((count ?? 0) >= DAILY_CAP) return reply(429, { error: 'Gali TV got a lot of fan art today. Try again tomorrow.' });

      // an earlier try from this browser that never finished uploading gets replaced
      const { data: stale } = await db.from('gali_tv_submissions').select('id,file_path').eq('device_hash', device_hash).eq('status', 'uploading');
      if (stale?.length) {
        await db.storage.from(BUCKET).remove(stale.map((s) => s.file_path));
        await db.from('gali_tv_submissions').delete().in('id', stale.map((s) => s.id));
      }

      const id = crypto.randomUUID();
      const token = crypto.randomUUID();
      const path = `${id}.${ext}`;
      const up = await db.storage.from(BUCKET).createSignedUploadUrl(path);
      if (up.error) throw up.error;
      const { error } = await db.from('gali_tv_submissions').insert({
        id, title, credit, description, handle_norm, device_hash, ip_hash, file_path: path, file_type: type, file_size: size,
        width: num(body.width), height: num(body.height), duration_s: isVideo ? duration : null, token_hash: await sha(token),
      });
      if (error) throw error;
      return reply(200, { id, token, url: up.data.signedUrl });
    }

    if (action === 'finish') {
      const id = String(body.id ?? ''), token = String(body.token ?? '');
      const { data: row } = await db.from('gali_tv_submissions').select('*').eq('id', id).maybeSingle();
      if (!row || row.status !== 'uploading' || row.token_hash !== (await sha(token))) return reply(404, { error: 'That upload was not found. Send it again.' });
      if (Date.now() - new Date(row.created_at).getTime() > 3 * 3600_000) return reply(410, { error: 'That upload took too long. Send it again.' });
      const { data: files, error: le } = await db.storage.from(BUCKET).list('', { search: row.file_path, limit: 1 });
      if (le) throw le;
      if (!files?.some((f) => f.name === row.file_path)) return reply(400, { error: 'The file did not arrive. Send it again.' });
      const { error } = await db.from('gali_tv_submissions').update({ status: 'pending', created_at: new Date().toISOString(), token_hash: null }).eq('id', id);
      if (error) throw error;
      return reply(200, { ok: true, next_at: new Date(Date.now() + WEEK_MS).toISOString() });
    }

    return reply(400, { error: 'unknown action' });
  } catch (e) {
    console.error('tv-submit', scrub(e)); // the real error goes to the log only
    return reply(500, { error: 'Something went wrong. Try again.' });
  }
});
