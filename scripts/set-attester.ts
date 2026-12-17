/**
 * Names the one key allowed to claim Gali's jackpot for players (claim_jackpot's attester): the autopilot server key,
 * which gali-jackpot signs with after checking each wallet mined the round through Gali. Upgrade authority only.
 *   RPC_URL=https://api.mainnet-beta.solana.com ATTESTER=<pubkey> npx ts-node scripts/set-attester.ts
 */
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { pda, program, PROGRAM_ID } from './common';

async function main() {
  const rpc = process.env.RPC_URL ?? '';
  if (!/mainnet/.test(rpc)) throw new Error('RPC_URL must be a mainnet RPC');
  const attester = new PublicKey(process.env.ATTESTER ?? '');
  const { program: gali, wallet } = program(rpc);
  const [attesterPda] = PublicKey.findProgramAddressSync([Buffer.from('attester')], PROGRAM_ID);
  const sig = await gali.methods
    .setAttester(attester)
    .accountsStrict({ authority: wallet.publicKey, config: pda.config(), attester: attesterPda, systemProgram: SystemProgram.programId })
    .rpc({ commitment: 'confirmed' });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const a = await (gali.account as any).attester.fetch(attesterPda, 'confirmed');
  const cfg = await (gali.account as any).config.fetch(pda.config(), 'confirmed');
  console.log('set_attester', sig, 'attester now', a.key.toBase58(), 'paused', cfg.paused);
}
main().catch((e) => { console.error(e); process.exit(1); });
