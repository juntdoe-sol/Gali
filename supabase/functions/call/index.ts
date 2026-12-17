// Video calls for the Gali team page (admin.gali.lol, Talk tab). Every member sets online or offline; while
// online they can be called. A direct call rings one person (any of the owner's wallets rings all the owner's
// pages); a team call is a room anyone can start and anyone can join while it is live. The browsers talk WebRTC
// to each other (one connection per pair); this function only carries the small signalling messages (offer,
// answer, ICE candidates) through team_calls, team_call_members and team_call_signals. Media never passes here;
// it goes browser to browser, through Cloudflare TURN when two networks need a relay.
// Sessions are the `team` function's 12-hour sessions, checked the same way (HMAC of wallet.exp with a key
// derived from the service key), so nothing here answers to anyone who is not signed in as a team member.
import { createClient } from 'npm:@supabase/supabase-js@2';

const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const db = createClient(Deno.env.get('SUPABASE_URL')!, SERVICE_KEY);
/** Cloudflare Realtime TURN: a key id and its API token (`cf realtime turn keys create`). */
const TURN_KEY_ID = Deno.env.get('CF_TURN_KEY_ID') || '';
const TURN_TOKEN = Deno.env.get('CF_TURN_API_TOKEN') || '';
const RING_MS = 45_000; // nobody answered: missed
const QUIET_RING_MS = 20_000; // the caller's page stopped asking: cancelled
const QUIET_MS = 40_000; // a page in a call that stopped asking this long has left; a call with nobody left has ended
const SEEN_MS = 75_000; // an online page says hello every few seconds; silence this long means offline
const WALLET_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const LIVE = ['ringing', 'live'];

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (status: number, error: string) => reply(status, { ok: false, error });
const nowIso = () => new Date().toISOString();

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
let keyP: Promise<CryptoKey> | null = null;
const sessionKey = () =>
  (keyP ??= crypto.subtle
    .digest('SHA-256', enc.encode(`gali-team-session:${SERVICE_KEY}`))
    .then((raw) => crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])));
const tagOf = async (wallet: string, exp: number) => hex(await crypto.subtle.sign('HMAC', await sessionKey(), enc.encode(`${wallet}.${exp}`)));

type Member = { wallet: string; name: string | null; role: string };
async function sessionWallet(session: unknown): Promise<string | null> {
  const [wallet, exp, tag] = String(session ?? '').split('.');
  if (!wallet || !exp || !tag || Number(exp) < Date.now()) return null;
  if ((await tagOf(wallet, Number(exp))) !== tag) return null;
  return wallet;
}

/** All members, and the owner's wallets: every owner-role member plus the owner's own wallets listed for the stand phone. */
async function team() {
  const [{ data: setting }, { data: group }, { data: rows, error }] = await Promise.all([
    db.from('team_settings').select('value').eq('key', 'stand_key').maybeSingle(),
    db.from('team_settings').select('value').eq('key', 'ring_group').maybeSingle(),
    db.from('team_members').select('wallet,name,role').order('added_at'),
  ]);
  if (error) throw error;
  const members = (rows ?? []) as Member[];
  // the wallets that ring together: team_settings 'ring_group' (one person's own wallets). Every co-founder is an
  // owner now, so the owner role can no longer mean "the same person".
  const listed = (group?.value as { wallets?: unknown } | null)?.wallets;
  const owners = new Set<string>(Array.isArray(listed) ? listed.map(String).filter((w) => members.some((m) => m.wallet === w)) : members.filter((m) => m.role === 'owner').map((m) => m.wallet));
  const extra = (setting?.value as { wallets?: unknown } | null)?.wallets;
  for (const w of Array.isArray(extra) ? extra : []) if (WALLET_RE.test(String(w)) && members.some((m) => m.wallet === w)) owners.add(String(w));
  return { members, owners: [...owners] };
}
/** The wallets whose pages ring for a call to `wallet`: the owner's wallets ring together. */
const ringGroup = (wallet: string, owners: string[]) => (owners.includes(wallet) ? owners : [wallet]);

/** Who is online right now, per wallet; the owner's wallets count as online together. */
async function onlineMap(owners: string[]) {
  const { data, error } = await db.from('team_presence').select('wallet,online,seen');
  if (error) throw error;
  const out: Record<string, boolean> = {};
  const cut = Date.now() - SEEN_MS;
  for (const p of data ?? []) if (p.online && new Date(p.seen).getTime() > cut) out[p.wallet] = true;
  if (owners.some((w) => out[w])) for (const w of owners) out[w] = true;
  return out;
}

type Call = { id: number; kind: string; caller: string; callee: string | null; meeting_id: string | null; state: string; created_at: string; touched_at: string; answered_by: string | null; answered_at: string | null; ended_by: string | null; ended_at: string | null };
type Seat = { call_id: number; wallet: string; left_at: string | null; touched_at: string };
const ended = (state: string, by: string | null) => ({ state, ended_by: by, ended_at: nowIso() });

/** Live calls (ringing or live) with their present members, after closing stale ones. */
async function liveCalls(): Promise<{ calls: Call[]; seats: Seat[] }> {
  const { data, error } = await db.from('team_calls').select('*').in('state', LIVE).order('id');
  if (error) throw error;
  const calls = (data ?? []) as Call[];
  if (!calls.length) return { calls: [], seats: [] };
  const { data: seatRows, error: e2 } = await db.from('team_call_members').select('call_id,wallet,left_at,touched_at').in('call_id', calls.map((c) => c.id)).is('left_at', null);
  if (e2) throw e2;
  const now = Date.now();
  let seats = (seatRows ?? []) as Seat[];
  // pages that stopped asking have left
  const gone = seats.filter((s) => now - new Date(s.touched_at).getTime() > QUIET_MS);
  for (const s of gone) await db.from('team_call_members').update({ left_at: nowIso() }).eq('call_id', s.call_id).eq('wallet', s.wallet);
  seats = seats.filter((s) => !gone.includes(s));
  const out: Call[] = [];
  for (const c of calls) {
    const age = now - new Date(c.created_at).getTime(), quiet = now - new Date(c.touched_at).getTime();
    let over: string | null = null;
    if (c.state === 'ringing' && age > RING_MS) over = 'missed';
    else if (c.state === 'ringing' && quiet > QUIET_RING_MS) over = 'cancelled';
    else if (c.state === 'live' && !seats.some((s) => s.call_id === c.id) && quiet > QUIET_MS) over = 'ended';
    else if (c.state === 'live' && c.kind === 'direct' && seats.filter((s) => s.call_id === c.id).length < 2 && now - new Date(c.answered_at ?? c.created_at).getTime() > 5_000) over = 'ended'; // the other side left a two-person call
    if (over) { await db.from('team_calls').update(ended(over, null)).eq('id', c.id); continue; }
    out.push(c);
  }
  return { calls: out, seats: seats.filter((s) => out.some((c) => c.id === s.call_id)) };
}
async function callById(id: unknown): Promise<Call | null> {
  if (!Number.isInteger(Number(id)) || Number(id) <= 0) return null;
  const { data, error } = await db.from('team_calls').select('*').eq('id', Number(id)).maybeSingle();
  if (error) throw error;
  return data as Call | null;
}
async function seatsOf(callId: number): Promise<string[]> {
  const { data, error } = await db.from('team_call_members').select('wallet').eq('call_id', callId).is('left_at', null).order('joined_at');
  if (error) throw error;
  return (data ?? []).map((s) => s.wallet);
}
/** The pages a ringing direct call rings: the callee's group minus the caller's own wallet (the owner can test alone). */
const ringsFor = (c: Call, owners: string[]) => (c.callee ? ringGroup(c.callee, owners).filter((w) => w !== c.caller) : []);
/** Who may read and write a call. */
const party = (c: Call, me: string, owners: string[], present: string[]) =>
  c.kind === 'team' ? c.state === 'live' : c.caller === me || present.includes(me) || (c.state === 'ringing' && ringsFor(c, owners).includes(me));
const view = (c: Call | null, present: string[] = []) => c && { id: c.id, kind: c.kind, caller: c.caller, callee: c.callee, meeting_id: c.meeting_id, state: c.state, created_at: c.created_at, answered_by: c.answered_by, members: present };
/** Someone who is in a live call or has a direct call ringing is busy. */
const busy = (w: string, calls: Call[], seats: Seat[], owners: string[]) =>
  seats.some((s) => s.wallet === w) || calls.some((c) => c.state === 'ringing' && (c.caller === w || ringsFor(c, owners).includes(w)));

/* ---------- ICE servers: public STUN plus short-lived Cloudflare TURN credentials ---------- */
const STUN = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
let turnCache: { at: number; servers: unknown[] } | null = null;
async function iceServers() {
  if (!TURN_KEY_ID || !TURN_TOKEN) return { iceServers: STUN, turn: false };
  if (turnCache && Date.now() - turnCache.at < 50 * 60_000) return { iceServers: [...STUN, ...turnCache.servers], turn: true };
  const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${TURN_KEY_ID}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TURN_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl: 2 * 3600 }), // two hours, longer than any call
  });
  if (!r.ok) { console.error('turn', r.status, await r.text()); return { iceServers: STUN, turn: false }; }
  const j = await r.json();
  const servers: unknown[] = Array.isArray(j.iceServers) ? j.iceServers : j.iceServers ? [j.iceServers] : [];
  turnCache = { at: Date.now(), servers };
  return { iceServers: [...STUN, ...servers], turn: servers.length > 0 };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail(405, 'POST only');
  try {
    // deno-lint-ignore no-explicit-any
    let body: any = {};
    let file: File | null = null;
    if ((req.headers.get('content-type') || '').startsWith('multipart/form-data')) { // an audio segment with its fields
      const fd = await req.formData().catch(() => null);
      if (!fd) return fail(400, 'Bad upload.');
      for (const [k, v] of fd.entries()) { if (v instanceof File) file = v; else body[k] = v; }
    } else body = await req.json().catch(() => ({}));
    const action = String(body?.action ?? '');
    const me = await sessionWallet(body.session);
    const { members, owners } = await team();
    if (!me || !members.some((m) => m.wallet === me)) return fail(401, 'Sign in again.');
    const nameOf = (w: string) => members.find((m) => m.wallet === w)?.name || `${w.slice(0, 4)}…${w.slice(-4)}`;
    const seat = (callId: number) => db.from('team_call_members').upsert({ call_id: callId, wallet: me, joined_at: nowIso(), left_at: null, touched_at: nowIso() });

    switch (action) {
      /** Everyone's poll: who is online, is there a call for me, is a team call on. hello:true is the heartbeat of an online page. */
      case 'state': {
        if (body.hello === true) await db.from('team_presence').update({ seen: nowIso() }).in('wallet', ringGroup(me, owners)).eq('online', true);
        const { data: mine } = await db.from('team_presence').select('online').eq('wallet', me).maybeSingle();
        const online = await onlineMap(owners);
        const { calls, seats } = await liveCalls();
        const present = (c: Call) => seats.filter((s) => s.call_id === c.id).map((s) => s.wallet);
        const teamCall = calls.find((c) => c.kind === 'team') ?? null;
        const direct = calls.find((c) => c.kind === 'direct' && party(c, me, owners, present(c))) ?? null;
        return reply(200, { ok: true, flag: Boolean(mine?.online), online, owners, team: view(teamCall, teamCall ? present(teamCall) : []), call: view(direct, direct ? present(direct) : []) });
      }
      case 'online-set': {
        const online = body.online === true;
        const { error } = await db.from('team_presence').upsert(ringGroup(me, owners).map((wallet) => ({ wallet, online, seen: nowIso(), updated_at: nowIso() }))); // the owner's wallets share one status
        if (error) throw error;
        if (!online) { // going offline turns away anything still ringing me
          const { calls } = await liveCalls();
          for (const c of calls) if (c.state === 'ringing' && ringsFor(c, owners).includes(me)) await db.from('team_calls').update(ended('declined', me)).eq('id', c.id).eq('state', 'ringing');
        }
        return reply(200, { ok: true, online });
      }
      /** Direct call: rings `to` (all of the owner's pages when `to` is one of the owner's wallets). */
      case 'ring': {
        const to = String(body.to ?? '');
        if (!members.some((m) => m.wallet === to) || to === me) return fail(400, 'Pick someone on the team to call.');
        const online = await onlineMap(owners);
        if (!online[to]) return fail(409, `${nameOf(to)} is offline right now.`);
        const { calls, seats } = await liveCalls();
        if (busy(me, calls, seats, owners)) return fail(409, 'You are already in a call.');
        if (ringGroup(to, owners).filter((w) => w !== me).some((w) => busy(w, calls, seats, owners))) return fail(409, `${nameOf(to)} is on another call.`);
        const { data, error } = await db.from('team_calls').insert({ kind: 'direct', caller: me, callee: to }).select('*').single();
        if (error) throw error;
        return reply(200, { ok: true, call: view(data as Call) });
      }
      case 'answer': {
        const c = await callById(body.call);
        if (!c || c.kind !== 'direct') return fail(404, 'No such call.');
        if (!ringsFor(c, owners).includes(me)) return fail(403, 'This call is not for you.');
        const { data, error } = await db.from('team_calls').update({ state: 'live', answered_by: me, answered_at: nowIso(), touched_at: nowIso() }).eq('id', c.id).eq('state', 'ringing').select('*').maybeSingle();
        if (error) throw error;
        if (!data) return fail(409, c.state === 'live' ? 'Already answered on another tab.' : 'The caller hung up.');
        await db.from('team_call_members').upsert([{ call_id: c.id, wallet: c.caller, joined_at: nowIso(), left_at: null, touched_at: nowIso() }, { call_id: c.id, wallet: me, joined_at: nowIso(), left_at: null, touched_at: nowIso() }]);
        return reply(200, { ok: true, call: view(data as Call, [c.caller]) });
      }
      case 'decline': {
        const c = await callById(body.call);
        if (!c || c.kind !== 'direct') return fail(404, 'No such call.');
        if (!ringsFor(c, owners).includes(me)) return fail(403, 'This call is not for you.');
        await db.from('team_calls').update(ended('declined', me)).eq('id', c.id).eq('state', 'ringing');
        return reply(200, { ok: true });
      }
      /** Team call: start one (or get the one already on), then join it. */
      case 'team-start': {
        const { calls, seats } = await liveCalls();
        let c = calls.find((x) => x.kind === 'team') ?? null;
        const meeting = /^[0-9a-f-]{36}$/.test(String(body.meeting ?? '')) ? String(body.meeting) : null; // opened from a meeting: its minutes get recorded
        if (seats.some((s) => s.wallet === me && s.call_id !== c?.id) || calls.some((x) => x.state === 'ringing' && (x.caller === me || ringsFor(x, owners).includes(me)))) return fail(409, 'You are already in a call.');
        if (!c) {
          const { data, error } = await db.from('team_calls').insert({ kind: 'team', caller: me, state: 'live', meeting_id: meeting }).select('*').single();
          if (error) throw error;
          c = data as Call;
        } else if (meeting && !c.meeting_id) {
          await db.from('team_calls').update({ meeting_id: meeting }).eq('id', c.id);
          c = { ...c, meeting_id: meeting };
        }
        const before = (await seatsOf(c.id)).filter((w) => w !== me);
        await seat(c.id);
        return reply(200, { ok: true, call: view(c, before) });
      }
      case 'join': {
        const c = await callById(body.call);
        if (!c || c.kind !== 'team' || c.state !== 'live') return fail(409, 'That team call is over.');
        const meeting = /^[0-9a-f-]{36}$/.test(String(body.meeting ?? '')) ? String(body.meeting) : null;
        if (meeting && !c.meeting_id) { await db.from('team_calls').update({ meeting_id: meeting }).eq('id', c.id); c.meeting_id = meeting; }
        const { calls, seats } = await liveCalls();
        if (seats.some((s) => s.wallet === me && s.call_id !== c.id) || calls.some((x) => x.state === 'ringing' && (x.caller === me || ringsFor(x, owners).includes(me)))) return fail(409, 'You are already in a call.');
        const before = (await seatsOf(c.id)).filter((w) => w !== me);
        await seat(c.id);
        return reply(200, { ok: true, call: view(c, before) });
      }
      /** Leave or hang up: a direct call ends for both; a team call goes on until the last person leaves. */
      case 'hangup': {
        const c = await callById(body.call);
        if (!c) return fail(404, 'No such call.');
        const present = await seatsOf(c.id);
        if (!party(c, me, owners, present)) return fail(403, 'Not your call.');
        await db.from('team_call_members').update({ left_at: nowIso() }).eq('call_id', c.id).eq('wallet', me).is('left_at', null);
        if (LIVE.includes(c.state)) {
          if (c.kind === 'direct') {
            const state = c.state === 'ringing' ? (c.caller === me ? 'cancelled' : 'declined') : 'ended';
            await db.from('team_calls').update(ended(state, me)).eq('id', c.id).in('state', LIVE);
          } else if (!present.some((w) => w !== me)) {
            await db.from('team_calls').update(ended('ended', me)).eq('id', c.id).eq('state', 'live');
          }
        }
        return reply(200, { ok: true });
      }
      /** One participant posts an offer, an answer or an ICE candidate for one other participant. */
      case 'signal': {
        const c = await callById(body.call);
        if (!c || c.state !== 'live') return fail(409, 'The call is not connected.');
        const present = await seatsOf(c.id);
        const to = String(body.to ?? '');
        if (!present.includes(me)) return fail(403, 'You are not in this call.');
        if (!present.includes(to)) return fail(409, `${nameOf(to)} is not in this call.`);
        const kind = String(body.kind ?? '');
        if (!['offer', 'answer', 'ice'].includes(kind)) return fail(400, 'Unknown signal.');
        if (JSON.stringify(body.payload ?? null).length > 20_000) return fail(413, 'Signal too large.');
        const { error } = await db.from('team_call_signals').insert({ call_id: c.id, sender: me, recipient: to, kind, payload: body.payload ?? {} });
        if (error) throw error;
        return reply(200, { ok: true });
      }
      /** The call's state, who is in it, and my new signals after `after`. Asking also means "my page is still here". */
      case 'signals': {
        const c = await callById(body.call);
        if (!c) return fail(404, 'No such call.');
        let present = await seatsOf(c.id);
        if (!party(c, me, owners, present)) return fail(403, 'Not your call.');
        let cur: Call = c;
        if (LIVE.includes(c.state)) {
          const now = Date.now();
          if (c.state === 'ringing' && now - new Date(c.created_at).getTime() > RING_MS) {
            await db.from('team_calls').update(ended('missed', null)).eq('id', c.id).eq('state', 'ringing');
            cur = { ...c, state: 'missed' };
          } else {
            if (present.includes(me)) await db.from('team_call_members').update({ touched_at: nowIso() }).eq('call_id', c.id).eq('wallet', me);
            if (present.includes(me) || c.caller === me) await db.from('team_calls').update({ touched_at: nowIso() }).eq('id', c.id);
            if (c.state === 'live') { const { calls, seats } = await liveCalls(); const still = calls.find((x) => x.id === c.id); if (!still) cur = (await callById(c.id)) ?? c; else present = seats.filter((s) => s.call_id === c.id).map((s) => s.wallet); }
          }
        }
        const after = Number(body.after ?? 0) || 0;
        const { data, error } = await db.from('team_call_signals').select('id,sender,kind,payload').eq('call_id', c.id).eq('recipient', me).gt('id', after).order('id').limit(200);
        if (error) throw error;
        return reply(200, { ok: true, call: view(cur, present), signals: data ?? [] });
      }
      /** One segment of my own microphone from a meeting call (the page sends one every few minutes, and the last one on hang-up). */
      case 'audio-upload': {
        const c = await callById(body.call);
        if (!c || c.kind !== 'team' || !c.meeting_id) return fail(409, 'Not a meeting call.');
        const { data: mySeat } = await db.from('team_call_members').select('wallet').eq('call_id', c.id).eq('wallet', me).maybeSingle();
        if (!mySeat) return fail(403, 'You were not in this call.');
        if (!file || file.size < 200) return fail(400, 'No audio.');
        if (file.size > 8 * 1024 * 1024) return fail(413, 'Segment too large.');
        const seq = Math.max(0, Math.min(9999, Math.floor(Number(body.seq) || 0)));
        const started = new Date(String(body.started_at ?? ''));
        const type = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav'].find((t) => (file!.type || '').startsWith(t)) ?? 'audio/webm';
        const ext = type === 'audio/ogg' ? 'ogg' : type === 'audio/mp4' ? 'm4a' : type === 'audio/wav' ? 'wav' : 'webm';
        const path = `${c.meeting_id}/${c.id}/${me}-${String(seq).padStart(4, '0')}.${ext}`;
        const { error: upErr } = await db.storage.from('meeting-audio').upload(path, await file.arrayBuffer(), { contentType: type, upsert: true });
        if (upErr) throw upErr;
        const { error } = await db.from('team_call_audio').upsert({ call_id: c.id, meeting_id: c.meeting_id, wallet: me, seq, path, started_at: Number.isNaN(started.getTime()) ? nowIso() : started.toISOString(), seconds: Math.max(0, Math.min(3600, Math.round(Number(body.seconds) || 0))), bytes: file.size }, { onConflict: 'call_id,wallet,seq' });
        if (error) throw error;
        return reply(200, { ok: true, path });
      }
      case 'ice': {
        const { seats } = await liveCalls();
        if (!seats.some((s) => s.wallet === me)) return fail(409, 'No call to connect.');
        return reply(200, { ok: true, ...(await iceServers()) });
      }
      default:
        return fail(400, 'Unknown action.');
    }
  } catch (e) {
    console.error('call', e);
    return fail(500, 'Something went wrong.');
  }
});
