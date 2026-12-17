// Waitlist email broadcasts for the admin page (admin.gali.lol, Growth > Broadcast).
// Signs in with the same 12-hour team session as the `team` function; only roles with the
// `waitlist` capability (owner, admin) can use it. The Resend key is the RESEND_API_KEY secret and
// never leaves this function.
// Emails live on email.gali.lol: templates.json lists them, each with an .html and a .txt beside it.
// Making a new email = design it, deploy it to email.gali.lol, add a line to templates.json.
// Or fill the form in the admin page: it draws a ready-made Gali template as images, uploads them (and any
// video) to the public bucket gali-email, and saves the email in email_drafts. Drafts show up as "d:<id>".
import { createClient } from 'npm:@supabase/supabase-js@2';
import { cors, reply } from '../_shared/solana.ts';

const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const RESEND_KEY = Deno.env.get('RESEND_API_KEY') ?? '';
const db = createClient(Deno.env.get('SUPABASE_URL')!, SERVICE_KEY);
const EMAIL_SITE = 'https://email.gali.lol/';
const FROM = Deno.env.get('GALI_FROM') ?? 'Gali <hello@gali.lol>';
const AUDIENCE = 'Gali waitlist';
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const BUCKET = 'gali-email';
const UPLOAD_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/webm': 'webm' };
const UUID_RE = /^[0-9a-f-]{36}$/;
const BROADCAST_ROLES = ['owner', 'admin']; // the roles whose CAPS include 'waitlist' in the team function

/* ---------- team session (same scheme as functions/team) ---------- */
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
let keyP: Promise<CryptoKey> | null = null;
const sessionKey = () =>
  (keyP ??= crypto.subtle
    .digest('SHA-256', enc.encode(`gali-team-session:${SERVICE_KEY}`))
    .then((raw) => crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])));
const tagOf = async (wallet: string, exp: number) => hex(await crypto.subtle.sign('HMAC', await sessionKey(), enc.encode(`${wallet}.${exp}`)));

async function sessionMember(session: unknown) {
  const [wallet, exp, tag] = String(session ?? '').split('.');
  if (!wallet || !exp || !tag || Number(exp) < Date.now()) return null;
  if ((await tagOf(wallet, Number(exp))) !== tag) return null;
  const { data, error } = await db.from('team_members').select('wallet,name,role').eq('wallet', wallet).maybeSingle();
  if (error) throw error;
  return data as { wallet: string; name: string | null; role: string } | null;
}

/* ---------- Resend (about 2 requests a second on this plan) ---------- */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let last = 0;
async function resend(method: string, path: string, body?: unknown) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const wait = 550 - (Date.now() - last);
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const r = await fetch(`https://api.resend.com${path}`, {
      method,
      headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429) { await sleep(1500 * (attempt + 1)); continue; }
    const text = await r.text();
    const data = text ? JSON.parse(text) : {};
    if (!r.ok) {
      const e = new Error(`Resend: ${data.message || data.name || r.status}`) as Error & { status?: number };
      e.status = r.status;
      throw e;
    }
    return data;
  }
  throw new Error('Resend is rate limiting us. Try again in a minute.');
}

async function audience() {
  const { data = [] } = await resend('GET', '/audiences');
  return (data as { id: string; name: string }[]).find((a) => a.name === AUDIENCE) ?? null;
}

async function contacts(audienceId: string) {
  const all: { id: string; email: string; unsubscribed: boolean }[] = [];
  let after = '';
  for (;;) {
    const q = new URLSearchParams({ limit: '100', ...(after ? { after } : {}) });
    const page = await resend('GET', `/audiences/${audienceId}/contacts?${q}`);
    all.push(...(page.data ?? []));
    if (!page.has_more || !page.data?.length) break;
    after = page.data[page.data.length - 1].id;
  }
  return all;
}

// Resend refuses a broadcast when the audience holds a reserved test address (example.com etc.)
const TEST_DOMAIN_RE = /@([^@]+\.)?(example\.(com|org|net)|test|invalid|localhost)$/i;
const PRUNE_MAX = 25; // safety: never delete more than this in one go (a broken waitlist read must not wipe the list)

/**
 * Keep the Resend audience equal to the waitlist: copy sign-ups that are missing (at most `max` per call)
 * and delete subscribed contacts that are no longer on the waitlist or use a test domain.
 * Unsubscribed contacts are kept so their opt-out sticks.
 */
async function syncMissing(audId: string, max: number) {
  const people = await contacts(audId);
  const have = new Set(people.map((c) => c.email.toLowerCase()));
  const { data, error } = await db.from('waitlist').select('email,x_handle').order('id', { ascending: true }).limit(5000);
  if (error) throw error;
  const onList = new Set((data ?? []).map((r) => String(r.email ?? '').trim().toLowerCase()));
  const seen = new Set<string>();
  const missing = (data ?? []).filter((r) => {
    const e = String(r.email ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(e) || TEST_DOMAIN_RE.test(e) || have.has(e) || seen.has(e)) return false;
    seen.add(e);
    return true;
  });
  let added = 0, failed = 0, removed = 0, removeFailed = 0;
  const extra = people.filter((c) => !c.unsubscribed && (TEST_DOMAIN_RE.test(c.email) || !onList.has(c.email.toLowerCase())));
  if (extra.length && extra.length <= PRUNE_MAX && onList.size > 0) {
    for (const c of extra) {
      try { await resend('DELETE', `/audiences/${audId}/contacts/${c.id}`); removed++; } catch { removeFailed++; }
    }
  }
  for (const r of missing.slice(0, max)) {
    const handle = String(r.x_handle ?? '').replace(/^@+/, '').trim();
    try {
      await resend('POST', `/audiences/${audId}/contacts`, { email: String(r.email).trim().toLowerCase(), unsubscribed: false, ...(handle ? { first_name: `@${handle}` } : {}) });
      added++;
    } catch (e) {
      if ((e as { status?: number }).status === 409) added++; else failed++;
    }
  }
  return { added, removed, failed: failed + removeFailed, left: Math.max(0, missing.length - added - failed), extra: extra.length - removed };
}

/* ---------- templates on email.gali.lol ---------- */
type Template = { key: string; name: string; subject: string; html: string; text?: string; preview?: string; added?: string };
const siteUrl = (p: string) => {
  const u = new URL(p, EMAIL_SITE);
  if (u.origin + '/' !== EMAIL_SITE) throw new Error('Templates must live on email.gali.lol');
  return u.toString();
};
async function templates(): Promise<Template[]> {
  const r = await fetch(`${EMAIL_SITE}templates.json?t=${Date.now()}`);
  if (!r.ok) throw new Error(`Could not read templates.json (${r.status})`);
  const j = await r.json();
  return (j.templates ?? []).map((t: Template) => ({ ...t, html: siteUrl(t.html), text: t.text ? siteUrl(t.text) : undefined, preview: t.preview ? siteUrl(t.preview) : undefined }));
}
async function load(key: string) {
  if (key.startsWith('d:')) {
    const id = key.slice(2);
    if (!UUID_RE.test(id)) throw new Error('Pick an email.');
    const { data, error } = await db.from('email_drafts').select('id,name,subject,html,text_body').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!data?.html) throw new Error('That email has not been saved yet.');
    return { key, name: data.name, subject: data.subject, html: '', htmlBody: data.html as string, textBody: (data.text_body as string) || undefined, draftId: data.id as string };
  }
  const t = (await templates()).find((x) => x.key === key);
  if (!t) throw new Error('Pick an email.');
  const html = await (await fetch(t.html)).text();
  const text = t.text ? await (await fetch(t.text)).text() : undefined;
  return { ...t, htmlBody: html, textBody: text, draftId: null as string | null };
}
// A test copy has no contact, so fill Resend's merge tags by hand.
const fillForTest = (s: string) =>
  s.replace(/\{\{\{\s*RESEND_UNSUBSCRIBE_URL\s*\}\}\}/g, 'https://gali.lol')
    .replace(/\{\{\{\s*[A-Z_]+\s*\|\s*([^}]*?)\s*\}\}\}/g, '$1')
    .replace(/\{\{\{\s*[A-Z_]+\s*\}\}\}/g, '');
const subjectOf = (v: unknown, fallback: string) => String(v ?? '').trim().slice(0, 150) || fallback;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  try {
    const body = await req.json();
    const me = await sessionMember(body.session);
    if (!me) return reply(401, { error: 'Sign in again.' });
    if (!BROADCAST_ROLES.includes(me.role)) return reply(403, { error: 'Your role cannot send broadcasts. Ask the owner.' });
    if (!RESEND_KEY) return reply(500, { error: 'The RESEND_API_KEY secret is not set on Supabase yet.' });
    const action = String(body.action ?? '');

    switch (action) {
      // everything the tab needs on open: emails, audience size, waitlist size, recent broadcasts
      case 'overview': {
        const [list, aud, wl, hist, drafts] = await Promise.all([
          templates(),
          audience(),
          db.from('waitlist').select('email', { count: 'exact', head: true }),
          resend('GET', '/broadcasts'),
          db.from('email_drafts').select('id,name,subject,status,updated_at,updated_by,sent_at,sent_by').order('updated_at', { ascending: false }).limit(50),
        ]);
        if (drafts.error) throw drafts.error;
        const people = aud ? await contacts(aud.id) : [];
        return reply(200, {
          from: FROM,
          audience: AUDIENCE,
          templates: list,
          drafts: drafts.data ?? [],
          subscribed: people.filter((c) => !c.unsubscribed).length,
          contacts: people.length,
          waitlist: wl.count ?? 0,
          broadcasts: (hist.data ?? []).slice(0, 20),
        });
      }
      case 'test': {
        const to = String(body.to ?? '').trim().toLowerCase();
        if (!EMAIL_RE.test(to)) return reply(400, { error: 'Enter an email address for the test.' });
        const t = await load(String(body.key));
        const subject = subjectOf(body.subject, t.subject);
        const r = await resend('POST', '/emails', {
          from: FROM, to: [to], subject: `[TEST] ${subject}`, html: fillForTest(t.htmlBody),
          ...(t.textBody ? { text: fillForTest(t.textBody) } : {}),
        });
        return reply(200, { ok: true, id: r.id });
      }
      // copy waitlist sign-ups that are not in the Resend audience yet; a few dozen per call, the page repeats
      case 'sync': {
        const aud = await audience();
        if (!aud) return reply(400, { error: `No "${AUDIENCE}" audience in Resend.` });
        return reply(200, await syncMissing(aud.id, 40));
      }
      case 'send': {
        if (body.confirm !== 'SEND') return reply(400, { error: 'Type SEND to confirm.' });
        const t = await load(String(body.key));
        const aud = await audience();
        if (!aud) return reply(400, { error: `No "${AUDIENCE}" audience in Resend.` });
        // every broadcast goes to everyone on the waitlist: new sign-ups are added first
        const synced = await syncMissing(aud.id, 150);
        if (synced.left) return reply(400, { error: `Still adding ${synced.left} new sign-ups to the email list. Press Broadcast again in a minute.` });
        if (synced.extra) return reply(400, { error: `${synced.extra} people on the email list are not on the waitlist (or use a test address). Remove them in Resend, then press Broadcast again.` });
        const live = (await contacts(aud.id)).filter((c) => !c.unsubscribed).length;
        if (!live) return reply(400, { error: 'Nobody to send to.' });
        const subject = subjectOf(body.subject, t.subject);
        const b = await resend('POST', '/broadcasts', {
          audience_id: aud.id, from: FROM, subject, html: t.htmlBody, ...(t.textBody ? { text: t.textBody } : {}),
          name: `${t.name} (by ${me.name || me.wallet.slice(0, 4)})`,
        });
        await resend('POST', `/broadcasts/${b.id}/send`, {});
        if (t.draftId) {
          await db.from('email_drafts').update({ status: 'sent', sent_at: new Date().toISOString(), sent_by: me.name || me.wallet, broadcast_id: b.id }).eq('id', t.draftId);
        }
        return reply(200, { ok: true, id: b.id, to: live, added: synced.added });
      }
      // ---------- emails made from the form ----------
      case 'draft-get': {
        const id = String(body.id ?? '');
        if (!UUID_RE.test(id)) return reply(400, { error: 'No such email.' });
        const { data, error } = await db.from('email_drafts').select('*').eq('id', id).maybeSingle();
        if (error) throw error;
        if (!data) return reply(404, { error: 'No such email.' });
        return reply(200, { draft: data });
      }
      // signed upload URLs for the section images and the video; files land under email/<draft id>/
      case 'upload': {
        const id = UUID_RE.test(String(body.id ?? '')) ? String(body.id) : crypto.randomUUID();
        const files = Array.isArray(body.files) ? body.files.slice(0, 12) : [];
        const out = [];
        for (const f of files) {
          const ext = UPLOAD_EXT[String(f?.type)];
          if (!ext) return reply(400, { error: 'Images must be PNG, JPG, GIF or WebP, and videos MP4 or WebM.' });
          const path = `email/${id}/${crypto.randomUUID().slice(0, 8)}.${ext}`;
          const up = await db.storage.from(BUCKET).createSignedUploadUrl(path);
          if (up.error) throw up.error;
          out.push({ path, url: up.data.signedUrl, public: db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl });
        }
        return reply(200, { id, uploads: out });
      }
      case 'draft-save': {
        const id = String(body.id ?? '');
        if (!UUID_RE.test(id)) return reply(400, { error: 'Upload the images first.' });
        const name = String(body.name ?? '').trim().slice(0, 120);
        const subject = String(body.subject ?? '').trim().slice(0, 150);
        const html = String(body.html ?? '');
        if (!name || !subject) return reply(400, { error: 'Give the email a name and a subject.' });
        if (html.length < 200 || html.length > 300_000) return reply(400, { error: 'The email HTML looks wrong. Build it again.' });
        const { data: was } = await db.from('email_drafts').select('status').eq('id', id).maybeSingle();
        if (was?.status === 'sent') return reply(400, { error: 'That email was already sent. Duplicate it to make a new one.' });
        const row = {
          id, name, subject, html, fields: body.fields ?? {}, text_body: String(body.text ?? '').slice(0, 50_000),
          updated_by: me.name || me.wallet, updated_at: new Date().toISOString(), ...(was ? {} : { created_by: me.name || me.wallet }),
        };
        const { error } = await db.from('email_drafts').upsert(row);
        if (error) throw error;
        return reply(200, { ok: true, id, key: `d:${id}` });
      }
      case 'draft-delete': {
        const id = String(body.id ?? '');
        if (!UUID_RE.test(id)) return reply(400, { error: 'No such email.' });
        const { data: was } = await db.from('email_drafts').select('status').eq('id', id).maybeSingle();
        if (was?.status === 'sent') return reply(400, { error: 'Sent emails stay, so their images keep loading in inboxes.' });
        const { data: files } = await db.storage.from(BUCKET).list(`email/${id}`);
        if (files?.length) await db.storage.from(BUCKET).remove(files.map((f) => `email/${id}/${f.name}`));
        const { error } = await db.from('email_drafts').delete().eq('id', id);
        if (error) throw error;
        return reply(200, { ok: true });
      }
      default:
        return reply(400, { error: 'unknown action' });
    }
  } catch (e) {
    return reply(500, { error: String((e as Error).message ?? e) });
  }
});
