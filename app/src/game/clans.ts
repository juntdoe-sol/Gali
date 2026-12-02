/**
 * Social clans through the `clan` function (supabase/functions/clan). Each call carries the sign-in pass from
 * game/play.ts, so the server only acts for the signed-in wallet. The Clan Pool's calls are in game/clanPool.ts.
 */
import { publicKey, restBase } from './world';
import { playPass } from './play';

export type ClanPeriod = 'week' | 'all';
export interface ClanRow { id: number; name: string; tag: string; members: number; ore: number; rank: number }
export interface ClanMember { wallet: string; name: string; level: number; owner: boolean; me: boolean; week: number; total: number }
export interface ClanRequest { wallet: string; name: string; level: number; kind: 'invite' | 'apply' }
export interface ClanView {
  level: number | null;
  invites: { id: number; name: string; tag: string }[];
  applied: number[];
  clan?: { id: number; name: string; tag: string; owner: boolean; rankWeek: number; rankAll: number };
  members?: ClanMember[];
  requests?: ClanRequest[];
}
type Act = 'view' | 'list' | 'create' | 'invite' | 'answer' | 'apply' | 'unapply' | 'review' | 'leave' | 'kick' | 'pool' | 'deposit' | 'withdraw' | 'claim' | 'settings' | 'logo';

/** One clan call: the reply with ok, or the error the player should read. */
export async function clanAsk<T = object>(a: Act, body: Record<string, unknown> = {}): Promise<(T & { ok: true }) | { ok?: false; error: string }> {
  const base = restBase();
  const pass = playPass();
  if (!base || !pass) return { error: 'Sign in first.' };
  try {
    const r = await fetch(`${base}/functions/v1/clan`, {
      method: 'POST',
      headers: { apikey: publicKey(), authorization: `Bearer ${publicKey()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, a, pass }),
    });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (r.ok && j.ok) return j as T & { ok: true };
    return { error: typeof j.error === 'string' ? j.error : 'Could not send. Try again.' };
  } catch {
    return { error: 'No connection. Try again.' };
  }
}

export const clanView = () => clanAsk<ClanView>('view');
export const clanList = (period: ClanPeriod, q: string) => clanAsk<{ clans: ClanRow[] }>('list', { period, q });
