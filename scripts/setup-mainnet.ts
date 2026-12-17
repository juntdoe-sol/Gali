/**
 * One-time mainnet setup for Gali's program, jackpot only:
 *  1. initialises the config with the real SKR and ORE mints (fixed forever), today's prices, and every gear
 *     price at 0, so the old on-chain gear shop refuses every sale (gear is NFTs now)
 *  2. pauses the program straight away: nothing pays out until someone unpauses it on purpose
 *  3. seeds the SKR and ORE jackpot pools from this wallet: SKR_SEED and ORE_SEED (whole tokens), optional
 *
 * Run from the repo root, with the upgrade authority's key in ANCHOR_WALLET (default ~/.config/solana/id.json):
 *   RPC_URL=https://api.mainnet-beta.solana.com SKR_USD=0.00868 ORE_USD=80.56 SKR_SEED=290 ORE_SEED=0.031 \
 *     npx ts-node scripts/setup-mainnet.ts
 * Safe to re-run: an existing config is left alone (and never unpaused here).
 */
import * as anchor from '@coral-xyz/anchor';
import { getAssociatedTokenAddressSync, getMint, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { BASE_POINTS, BOOST_TIERS, GEAR, MOTHERLODE_POINTS, MOTHERLODE_POOL_SHARE } from '../app/src/game/constants';
import { pda, program, PROGRAM_ID } from './common';

const SKR_MINT = new PublicKey('SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3');
const ORE_MINT = new PublicKey('oreoU2P8bN6jkk3jbaiVxYnG1dCXcYxwhwyK9jSybcp');
const BPF_UPGRADEABLE_LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');

const need = (k: string) => {
  const v = Number(process.env[k]);
  if (!Number.isFinite(v) || v <= 0) throw new Error(`set ${k} (a positive number)`);
  return v;
};
const units = (whole: number, decimals: number) => new anchor.BN(whole.toFixed(decimals).replace('.', ''));
const micro = (dollars: number) => new anchor.BN(Math.round(dollars * 1_000_000));

async function main() {
  const rpc = process.env.RPC_URL ?? '';
  if (!/mainnet/.test(rpc)) throw new Error('RPC_URL must be a mainnet RPC (this script never runs on devnet)');
  const { provider, program: gali, wallet } = program(rpc);
  const conn = provider.connection;
  console.log('wallet', wallet.publicKey.toBase58(), 'program', PROGRAM_ID.toBase58());

  const [skr, ore] = await Promise.all([getMint(conn, SKR_MINT), getMint(conn, ORE_MINT)]);
  if (skr.decimals !== 6 || ore.decimals !== 11) throw new Error(`unexpected decimals: SKR ${skr.decimals}, ORE ${ore.decimals}`);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const accounts = gali.account as any;
  const existing = await accounts.config.fetchNullable(pda.config());
  if (existing) {
    console.log('config already exists; paused =', existing.paused);
  } else {
    const skrUsd = need('SKR_USD');
    const oreUsd = need('ORE_USD');
    const gearSlots = Math.max(...GEAR.map((g) => g.id)) + 1;
    const sig = await gali.methods
      .initConfig({
        basePoints: new anchor.BN(BASE_POINTS),
        motherlodePoints: new anchor.BN(MOTHERLODE_POINTS),
        boostTier1: units(BOOST_TIERS[1].min, 6),
        boostTier2: units(BOOST_TIERS[2].min, 6),
        oreBoostTier1: units(1, 11),
        oreBoostTier2: units(10, 11),
        gearPricesUsd: new Array(gearSlots).fill(new anchor.BN(0)), // the on-chain shop sells nothing
        skrPriceMicro: micro(skrUsd),
        orePriceMicro: micro(oreUsd),
        priceMaxAgeSecs: 86_400,
        motherlodePoolBps: Math.round(MOTHERLODE_POOL_SHARE * 10_000),
        oreMotherlodeBps: 5_000,
      })
      .accountsStrict({
        authority: wallet.publicKey,
        program: PROGRAM_ID,
        programData: PublicKey.findProgramAddressSync([PROGRAM_ID.toBuffer()], BPF_UPGRADEABLE_LOADER)[0],
        config: pda.config(),
        skrMint: SKR_MINT,
        vault: pda.vault(),
        treasury: pda.treasury(),
        motherlode: pda.motherlode(),
        oreMint: ORE_MINT,
        oreVault: pda.oreVault(),
        oreTreasury: pda.oreTreasury(),
        oreMotherlode: pda.oreMotherlode(),
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    console.log('config initialised', sig);
  }

  const cfg = await accounts.config.fetch(pda.config());
  if (!cfg.paused) {
    const sig = await gali.methods.setPaused(true).accountsStrict({ authority: wallet.publicKey, config: pda.config() }).rpc();
    console.log('paused', sig);
  }

  const skrSeed = Number(process.env.SKR_SEED ?? 0);
  if (skrSeed > 0) {
    const sig = await gali.methods
      .fundMotherlode(units(skrSeed, 6))
      .accountsStrict({ funder: wallet.publicKey, config: pda.config(), skrMint: SKR_MINT, funderAta: getAssociatedTokenAddressSync(SKR_MINT, wallet.publicKey), motherlode: pda.motherlode(), tokenProgram: TOKEN_PROGRAM_ID })
      .rpc();
    console.log(`SKR pool seeded with ${skrSeed} SKR`, sig);
  }
  const oreSeed = Number(process.env.ORE_SEED ?? 0);
  if (oreSeed > 0) {
    const sig = await gali.methods
      .fundOre(units(oreSeed, 11))
      .accountsStrict({ funder: wallet.publicKey, config: pda.config(), oreMint: ORE_MINT, funderAta: getAssociatedTokenAddressSync(ORE_MINT, wallet.publicKey), oreMotherlode: pda.oreMotherlode(), tokenProgram: TOKEN_PROGRAM_ID })
      .rpc();
    console.log(`ORE pool seeded with ${oreSeed} ORE`, sig);
  }

  // The app finds this program through deployment.json's mainnetProgramId (jackpot claims only); its `cluster`
  // stays as is, because chainReady on mainnet would switch on the old session flow.
  console.log('done: set mainnetProgramId in app/src/chain/deployment.json to', PROGRAM_ID.toBase58());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
