// Connect Discord: gives the signed-in wallet a short code to type in Discord as /link CODE (sql/discord-link.sql).
// Same pass as play, dm and clan (../_shared/pass.ts); every action is for the pass's own wallet.
//
// Calls (POST, JSON body with `a` and `pass`):
//   status {}   { linked: 'discord name' | null }
//   code   {}   { code, expires }   a new code replaces the old one
//   unlink {}   { unlinked }        the bot takes back the roles it gave
// Deploy: npx supabase functions deploy discord-link
// Secrets: DM_SECRET (shared with dm and play)
import { createClient } from 'npm:@supabase/supabase-js@2';
import { readPass } from '../_shared/pass.ts';
import { scrub } from '../_shared/scrub.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

// 32 letters and digits that can't be mixed up (no I, L, O or U), so a byte & 31 is an even pick
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => ABC[b & 31]).join('');
const sha = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))), (b) => b.toString(16).padStart(2, '0')).join('');

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  try {
    if (Number(req.headers.get('content-length') ?? 0) > 4_000) return reply(413, { error: 'too big' });
    const q = await req.json().catch(() => null);
    const me = await readPass(q?.pass);
    if (!me) return reply(401, { error: 'Sign in again.' });

    if (q.a === 'status') {
      const { data, error } = await db.rpc('discord_link_status', { p_wallet: me });
      if (error) throw error;
      return reply(200, { ok: true, linked: data ?? null });
    }
    if (q.a === 'code') {
      const code = newCode();
      const { data, error } = await db.rpc('discord_link_code', { p_wallet: me, p_hash: await sha(code) });
      if (error?.code === 'P0001') return reply(400, { error: error.message });
      if (error) throw error;
      return reply(200, { ok: true, code: `${code.slice(0, 4)}-${code.slice(4)}`, expires: data });
    }
    if (q.a === 'unlink') {
      const { data, error } = await db.rpc('discord_unlink_wallet', { p_wallet: me });
      if (error) throw error;
      return reply(200, { ok: true, unlinked: data === true });
    }
    return reply(400, { error: 'unknown action' });
  } catch (e) {
    console.error('discord-link', scrub(e));
    return reply(500, { error: 'Something went wrong. Try again.' });
  }
});
