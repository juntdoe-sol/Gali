/**
 * Pauses or unpauses Gali's program (jackpot claims and every other instruction that checks it). Upgrade authority only.
 *   RPC_URL=https://api.mainnet-beta.solana.com PAUSED=false npx ts-node scripts/set-paused.ts
 */
import { pda, program } from './common';

async function main() {
  const rpc = process.env.RPC_URL ?? '';
  if (!/mainnet/.test(rpc)) throw new Error('RPC_URL must be a mainnet RPC');
  if (process.env.PAUSED !== 'true' && process.env.PAUSED !== 'false') throw new Error('set PAUSED=true or PAUSED=false');
  const paused = process.env.PAUSED === 'true';
  const { program: gali, wallet } = program(rpc);
  const sig = await gali.methods.setPaused(paused).accountsStrict({ authority: wallet.publicKey, config: pda.config() }).rpc({ commitment: 'confirmed' });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cfg = await (gali.account as any).config.fetch(pda.config(), 'confirmed');
  console.log('set_paused', sig, 'paused now', cfg.paused, 'skr reserved', cfg.skrReserved.toString(), 'ore reserved', cfg.oreReserved.toString());
}
main().catch((e) => { console.error(e); process.exit(1); });
