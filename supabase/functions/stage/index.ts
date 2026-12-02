// The live stage on gali.lol/event. A Gali team member goes live from Gali Ops (screen + mic); viewers watch in the
// browser with no install, peer to peer through Cloudflare TURN, up to MAX_VIEWERS at once, with a live chat.
// Signalling: the host and each viewer swap one offer and one answer here (full ICE gathered first, no trickle), so
// only a signed-in team member (the `team` function's 12-hour session) can ever be the host.
// Deploy: npx supabase functions deploy stage --no-verify-jwt   (tables: sql/stage-stream.sql)
import { createClient } from 'npm:@supabase/supabase-js@2';

const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const db = createClient(Deno.env.get('SUPABASE_URL')!, SERVICE_KEY);
const TURN_KEY_ID = Deno.env.get('CF_TURN_KEY_ID') || '';
const TURN_TOKEN = Deno.env.get('CF_TURN_API_TOKEN') || '';
const MAX_VIEWERS = 20;
const ALIVE_MS = 25_000; // a viewer or host not heard from for this long is gone

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (status: number, error: string) => reply(status, { ok: false, error });

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
let keyP: Promise<CryptoKey> | null = null;
const sessionKey = () =>
  (keyP ??= crypto.subtle.digest('SHA-256', enc.encode(`gali-team-session:${SERVICE_KEY}`))
    .then((raw) => crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])));
async function teamMember(session: unknown): Promise<{ wallet: string; name: string } | null> {
  const [wallet, exp, tag] = String(session ?? '').split('.');
  if (!wallet || !exp || !tag || Number(exp) < Date.now()) return null;
  if (hex(await crypto.subtle.sign('HMAC', await sessionKey(), enc.encode(`${wallet}.${exp}`))) !== tag) return null;
  const { data } = await db.from('team_members').select('wallet,name').eq('wallet', wallet).maybeSingle();
  return data ? { wallet: data.wallet, name: data.name || 'Gali team' } : null;
}

const STUN = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
let turnCache: { at: number; servers: unknown[] } | null = null;
async function iceServers() {
  if (!TURN_KEY_ID || !TURN_TOKEN) return STUN;
  if (turnCache && Date.now() - turnCache.at < 50 * 60_000) return [...STUN, ...turnCache.servers];
  const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${TURN_KEY_ID}/credentials/generate-ice-servers`, {
    method: 'POST', headers: { Authorization: `Bearer ${TURN_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: 3 * 3600 }),
  });
  if (!r.ok) { console.error('turn', r.status); return STUN; }
  const j = await r.json();
  const servers: unknown[] = Array.isArray(j.iceServers) ? j.iceServers : j.iceServers ? [j.iceServers] : [];
  turnCache = { at: Date.now(), servers };
  return [...STUN, ...servers];
}

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const UUID = /^[0-9a-f-]{36}$/;
const cleanText = (s: unknown, max: number) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/https?:\/\/\S+|www\.\S+/gi, '[link]').replace(/\s+/g, ' ').trim().slice(0, max);
const sdpOk = (s: unknown) => typeof s === 'string' && s.length > 50 && s.length < 60_000 && s.startsWith('v=0');

async function liveSession() {
  const { data } = await db.from('stage_sessions').select('id,title,host,started_at,touched_at').is('ended_at', null).gt('touched_at', ago(ALIVE_MS * 2)).order('id', { ascending: false }).limit(1).maybeSingle();
  return data;
}
async function chatSince(session: number, since: number) {
  const { data } = await db.from('stage_chat').select('id,name,body,host,at').eq('session', session).gt('id', since).order('id', { ascending: false }).limit(60);
  return (data ?? []).reverse();
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail(405, 'POST only');
  try {
    if (Number(req.headers.get('content-length') ?? 0) > 70_000) return fail(413, 'Too big.');
    const q = await req.json().catch(() => ({}));
    const a = String(q.a ?? '');

    // ---------- viewers (public) ----------
    if (a === 'state') {
      const s = await liveSession();
      if (!s) return reply(200, { ok: true, live: false });
      const { count } = await db.from('stage_viewers').select('id', { count: 'exact', head: true }).eq('session', s.id).gt('seen_at', ago(ALIVE_MS));
      return reply(200, { ok: true, live: true, session: s.id, title: s.title, started_at: s.started_at, viewers: count ?? 0, max: MAX_VIEWERS, chat: await chatSince(s.id, Number(q.since) || 0) });
    }
    if (a === 'join') {
      const s = await liveSession();
      if (!s) return reply(200, { ok: false, error: 'The stage is not live right now.' });
      const { count } = await db.from('stage_viewers').select('id', { count: 'exact', head: true }).eq('session', s.id).gt('seen_at', ago(ALIVE_MS));
      if ((count ?? 0) >= MAX_VIEWERS) return reply(200, { ok: false, full: true, error: 'The stage is full right now. Try again in a minute.' });
      const { data, error } = await db.from('stage_viewers').insert({ session: s.id }).select('id').single();
      if (error) throw error;
      return reply(200, { ok: true, viewer: data.id, session: s.id, ice: await iceServers() });
    }
    if (a === 'poll' || a === 'answer' || a === 'leave' || a === 'chat') {
      if (!UUID.test(String(q.viewer ?? ''))) return fail(400, 'Who are you?');
      const { data: v } = await db.from('stage_viewers').select('id,session,offer,answer').eq('id', q.viewer).maybeSingle();
      if (!v) return reply(200, { ok: false, gone: true });
      const { data: s } = await db.from('stage_sessions').select('id,ended_at,touched_at').eq('id', v.session).maybeSingle();
      const over = !s || s.ended_at || Date.parse(s.touched_at) < Date.now() - ALIVE_MS * 2;
      if (a === 'leave') { await db.from('stage_viewers').delete().eq('id', v.id); return reply(200, { ok: true }); }
      if (over) return reply(200, { ok: false, ended: true });
      if (a === 'poll') {
        await db.from('stage_viewers').update({ seen_at: new Date().toISOString() }).eq('id', v.id);
        return reply(200, { ok: true, offer: v.answer ? null : v.offer });
      }
      if (a === 'answer') {
        if (!sdpOk(q.sdp)) return fail(400, 'Bad answer.');
        await db.from('stage_viewers').update({ answer: q.sdp, seen_at: new Date().toISOString() }).eq('id', v.id);
        return reply(200, { ok: true });
      }
      // chat: one line every 3 seconds per viewer
      const name = cleanText(q.name, 20), body = cleanText(q.body, 200);
      if (!name || !body) return fail(400, 'Type a name and a message.');
      const { data: last } = await db.from('stage_chat').select('at').eq('viewer', v.id).order('id', { ascending: false }).limit(1).maybeSingle();
      if (last && Date.now() - Date.parse(last.at) < 3000) return fail(429, 'Slow down a little.');
      const { error } = await db.from('stage_chat').insert({ session: v.session, viewer: v.id, name, body });
      if (error) throw error;
      return reply(200, { ok: true });
    }

    // ---------- the host (a signed-in team member) ----------
    const me = await teamMember(q.session);
    if (!me) return fail(401, 'Sign in again.');
    if (a === 'golive') {
      await db.from('stage_sessions').update({ ended_at: new Date().toISOString() }).is('ended_at', null);
      const { data, error } = await db.from('stage_sessions').insert({ title: cleanText(q.title, 80) || 'Gali live', host: me.wallet }).select('id').single();
      if (error) throw error;
      return reply(200, { ok: true, sid: data.id, ice: await iceServers() });
    }
    const sid = Number(q.sid);
    const { data: own } = await db.from('stage_sessions').select('id,host,ended_at').eq('id', sid).maybeSingle();
    if (!own || own.ended_at) return fail(409, 'That stream has ended.');
    if (a === 'host-poll') {
      await db.from('stage_sessions').update({ touched_at: new Date().toISOString() }).eq('id', sid);
      const { data: vs } = await db.from('stage_viewers').select('id,offer,answer').eq('session', sid).gt('seen_at', ago(ALIVE_MS));
      return reply(200, { ok: true, viewers: (vs ?? []).map((v) => ({ id: v.id, offered: Boolean(v.offer), answer: v.answer })), chat: await chatSince(sid, Number(q.since) || 0) });
    }
    if (a === 'offer') {
      if (!UUID.test(String(q.viewer ?? '')) || !sdpOk(q.sdp)) return fail(400, 'Bad offer.');
      await db.from('stage_viewers').update({ offer: q.sdp, answer: null }).eq('id', q.viewer).eq('session', sid);
      return reply(200, { ok: true });
    }
    if (a === 'host-chat') {
      const body = cleanText(q.body, 200);
      if (!body) return fail(400, 'Type a message.');
      await db.from('stage_chat').insert({ session: sid, name: me.name.slice(0, 20), body, host: true });
      return reply(200, { ok: true });
    }
    if (a === 'end') {
      await db.from('stage_sessions').update({ ended_at: new Date().toISOString() }).eq('id', sid);
      await db.from('stage_viewers').delete().eq('session', sid);
      return reply(200, { ok: true });
    }
    return fail(400, 'Unknown action.');
  } catch (e) {
    console.error('stage', e instanceof Error ? e.message : e);
    return fail(500, 'Something went wrong.');
  }
});
