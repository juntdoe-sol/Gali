// Each clan's pool wallet, derived from one secret (CLAN_KEY, 64 hex characters or more) and the clan's id.
// The same secret and id always give the same wallet. Losing CLAN_KEY loses every pool: keep a copy offline.
import { createHmac } from 'node:crypto';

export function clanSeed(secret: string | undefined, clanId: number | bigint): Uint8Array {
  if (!secret || !/^[0-9a-f]{64,}$/i.test(secret.trim())) throw new Error('CLAN_KEY is not set');
  const id = BigInt(clanId);
  if (id <= 0n) throw new Error('bad clan');
  return new Uint8Array(createHmac('sha256', secret.trim().toLowerCase()).update(`gali-clan-pool:${id}`).digest());
}
