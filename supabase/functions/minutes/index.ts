// Meeting minutes for the Gali team page (admin.gali.lol, Meetings tab). A team call opened from a meeting records
// each participant's own microphone in short segments (the `call` function stores them in the private bucket
// meeting-audio). After the meeting anyone on the team presses "Generate minutes": this function turns the
// segments into text through the gali-minutes Worker (Whisper on Cloudflare Workers AI), a few segments per call
// so no request runs long, then asks Claude for the minutes and writes them onto the meeting (team_meetings.summary).
// Sessions are the `team` function's 12-hour sessions, checked the same way, so nothing here is public.
// Automatic: pg_cron calls this every 2 minutes with x-cron-secret (action auto). A meeting whose call has ended and
// whose last segment is 2+ minutes old gets transcribed and summarised with no one pressing anything.
import { createClient } from 'npm:@supabase/supabase-js@2';
import Anthropic from 'npm:@anthropic-ai/sdk@1.3.0';

const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const db = createClient(Deno.env.get('SUPABASE_URL')!, SERVICE_KEY);
const MINUTES_URL = Deno.env.get('MINUTES_URL') || 'https://minutes.gali.lol';
const MINUTES_KEY = Deno.env.get('MINUTES_KEY') || '';
const MODEL = Deno.env.get('MINUTES_MODEL') || 'claude-sonnet-5-5';
const PER_CALL = 4; // segments transcribed per request; the page calls again until all are done
const BUDGET_MS = 90_000;
const CRON_SECRET = Deno.env.get('CRON_SECRET') || '';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (status: number, error: string) => reply(status, { ok: false, error });
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
let keyP: Promise<CryptoKey> | null = null;
const sessionKey = () =>
  (keyP ??= crypto.subtle
    .digest('SHA-256', enc.encode(`gali-team-session:${SERVICE_KEY}`))
    .then((raw) => crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])));
const tagOf = async (wallet: string, exp: number) => hex(await crypto.subtle.sign('HMAC', await sessionKey(), enc.encode(`${wallet}.${exp}`)));
async function sessionWallet(session: unknown): Promise<string | null> {
  const [wallet, exp, tag] = String(session ?? '').split('.');
  if (!wallet || !exp || !tag || Number(exp) < Date.now()) return null;
  if ((await tagOf(wallet, Number(exp))) !== tag) return null;
  return wallet;
}

type Seg = { id: number; wallet: string; path: string; started_at: string; seconds: number; transcript: string | null };
type Meeting = { id: string; title: string; agenda: string; starts_at: string; minutes: number; summary: string | null; summary_at: string | null; summary_by: string | null };

async function segments(meeting: string): Promise<Seg[]> {
  const { data, error } = await db.from('team_call_audio').select('id,wallet,path,started_at,seconds,transcript').eq('meeting_id', meeting).order('started_at');
  if (error) throw error;
  return (data ?? []) as Seg[];
}
const status = (m: Meeting, segs: Seg[]) => ({
  ok: true, meeting: m.id, segments: segs.length, transcribed: segs.filter((s) => s.transcript !== null).length,
  summary: m.summary, summary_at: m.summary_at, summary_by: m.summary_by,
});

/** One segment through Whisper on the gali-minutes Worker: a 10-minute signed link, nothing else leaves the bucket. */
async function transcribe(seg: Seg): Promise<string> {
  const { data: signed, error } = await db.storage.from('meeting-audio').createSignedUrl(seg.path, 600);
  if (error || !signed?.signedUrl) throw new Error('Could not read the recording.');
  const r = await fetch(MINUTES_URL, { method: 'POST', headers: { Authorization: `Bearer ${MINUTES_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ url: signed.signedUrl }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Transcription answered ${r.status}`);
  return String(j.text ?? '').trim();
}

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
function transcriptText(segs: Seg[], names: Record<string, string>) {
  return segs.filter((s) => s.transcript).map((s) => `[${hhmm(s.started_at)}] ${names[s.wallet] || s.wallet.slice(0, 4)}: ${s.transcript}`).join('\n');
}

async function summarise(m: Meeting, transcript: string, names: Record<string, string>, present: string[]) {
  const client = new Anthropic();
  const when = new Date(m.starts_at).toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'short', timeZone: 'UTC' });
  const prompt = `You write the minutes of a small startup team's meeting (Gali, a mobile mining game on Solana). Below is the meeting and a transcript made from each person's own microphone, so speaker names are reliable but the text can have transcription mistakes, overlaps and filler. Always write the minutes in English, even when people speak Malay or mix languages (translate what they said; keep names, product terms and numbers as said). Be concrete and short; never invent things that are not in the transcript. If the transcript is too thin to tell what happened, say so in one line instead of guessing.

Format, plain text with these headings:
Summary - 3 to 6 sentences.
Decisions - bullet list, "- " per line; "none" if there were none.
Action items - bullet list, one per line: who, what, by when if said.
Open questions - bullet list; "none" if there were none.

Meeting: ${m.title}
When: ${when} UTC, planned ${m.minutes} min
Agenda: ${m.agenda || '(none)'}
Took part: ${present.map((w) => names[w] || w.slice(0, 4)).join(', ') || '(unknown)'}

Transcript:
${transcript.slice(0, 180_000)}`;
  const res = await client.messages.create({ model: MODEL, max_tokens: 1800, messages: [{ role: 'user', content: prompt }] });
  const text = res.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n').trim();
  if (!text) throw new Error('Claude gave no text.');
  return text;
}

/** Transcribe a few more segments; once all are done, write the minutes. 'none' when the meeting has no recording. */
async function work(meeting: Meeting, names: Record<string, string>, by: string | null, redo: boolean) {
  const id = meeting.id;
  let segs = await segments(id);
  if (!segs.length) return 'none' as const;
  const t0 = Date.now();
  let n = 0;
  for (const seg of segs.filter((s) => s.transcript === null)) {
    if (n >= PER_CALL || Date.now() - t0 > BUDGET_MS) break;
    const text = await transcribe(seg);
    await db.from('team_call_audio').update({ transcript: text, transcribed_at: new Date().toISOString() }).eq('id', seg.id);
    n++;
  }
  segs = await segments(id);
  const left = segs.filter((s) => s.transcript === null).length;
  if (left) return { ...status(meeting, segs), done: false };
  if (meeting.summary && !redo) return { ...status(meeting, segs), done: true };
  const text = transcriptText(segs, names);
  const present = [...new Set(segs.map((s) => s.wallet))];
  const summary = text.trim() ? await summarise(meeting, text, names, present) : 'No speech was picked up in this meeting\'s recording.';
  const now = new Date().toISOString();
  const { error } = await db.from('team_meetings').update({ summary, summary_at: now, summary_by: by }).eq('id', id);
  if (error) throw error;
  return { ...status({ ...meeting, summary, summary_at: now, summary_by: by }, segs), done: true };
}

/** pg_cron, every 2 minutes: meetings with a recording, no minutes yet, no live call, and no new audio for 2 minutes. */
async function auto() {
  if (!MINUTES_KEY) return { ok: false, error: 'MINUTES_KEY missing' };
  const since = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const { data: rows, error } = await db.from('team_call_audio').select('meeting_id,created_at').gte('created_at', since);
  if (error) throw error;
  const last = new Map<string, number>();
  for (const r of rows ?? []) last.set(r.meeting_id, Math.max(last.get(r.meeting_id) ?? 0, new Date(r.created_at).getTime()));
  const quiet = [...last].filter(([, t]) => Date.now() - t > 120_000).map(([m]) => m);
  if (!quiet.length) return { ok: true, checked: 0 };
  const { data: open } = await db.from('team_calls').select('meeting_id').in('meeting_id', quiet).eq('state', 'live');
  const live = new Set((open ?? []).map((c) => c.meeting_id));
  const { data: ms } = await db.from('team_meetings').select('id,title,agenda,starts_at,minutes,summary,summary_at,summary_by').in('id', quiet.filter((m) => !live.has(m))).is('summary', null);
  if (!ms?.length) return { ok: true, checked: quiet.length, todo: 0 };
  const { data: members } = await db.from('team_members').select('wallet,name');
  const names: Record<string, string> = Object.fromEntries((members ?? []).map((x) => [x.wallet, x.name || `${x.wallet.slice(0, 4)}…${x.wallet.slice(-4)}`]));
  const out = [];
  for (const m of ms.slice(0, 2)) {
    const r = await work(m as Meeting, names, null, false);
    out.push({ meeting: m.id, ...(r === 'none' ? { none: true } : { done: r.done, transcribed: r.transcribed, segments: r.segments }) });
  }
  return { ok: true, checked: quiet.length, out };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail(405, 'POST only');
  try {
    if (CRON_SECRET && req.headers.get('x-cron-secret') === CRON_SECRET) {
      const r = await auto();
      console.log('minutes auto', JSON.stringify(r));
      return reply(200, r);
    }
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action ?? '');
    const me = await sessionWallet(body.session);
    const { data: members } = await db.from('team_members').select('wallet,name');
    if (!me || !(members ?? []).some((x) => x.wallet === me)) return fail(401, 'Sign in again.');
    const names: Record<string, string> = Object.fromEntries((members ?? []).map((x) => [x.wallet, x.name || `${x.wallet.slice(0, 4)}…${x.wallet.slice(-4)}`]));
    const id = String(body.meeting ?? '');
    if (!/^[0-9a-f-]{36}$/.test(id)) return fail(400, 'Which meeting?');
    const { data: m, error } = await db.from('team_meetings').select('id,title,agenda,starts_at,minutes,summary,summary_at,summary_by').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!m) return fail(404, 'That meeting is gone.');
    const meeting = m as Meeting;

    switch (action) {
      case 'status': return reply(200, status(meeting, await segments(id)));
      case 'transcript': {
        const segs = await segments(id);
        return reply(200, { ok: true, transcript: transcriptText(segs, names), segments: segs.length });
      }
      /** Transcribe a few more segments; once all are done, write the minutes. The page calls this until done:true. */
      case 'generate':
      case 'regenerate': {
        if (!MINUTES_KEY) return fail(500, 'The transcription service is not set up.');
        const r = await work(meeting, names, me, action === 'regenerate');
        if (r === 'none') return fail(409, 'No recording was found for this meeting. Minutes can only be made for meetings held in the team call opened from the meeting.');
        return reply(200, r);
      }
      default: return fail(400, 'Unknown action.');
    }
  } catch (e) {
    console.error('minutes', e);
    return fail(500, e instanceof Error && e.message ? e.message : 'Something went wrong.');
  }
});
