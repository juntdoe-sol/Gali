import * as path from 'path';
/**
 * Gali's tests, against the ORE-backed program.
 *
 * Gali no longer runs a round, so there is no round to test. What is worth testing
 * is the seam: does the program read ORE's accounts correctly, does it award the
 * right points off them, does the SKR jackpot split the way ORE split the ORE, and
 * does it refuse what it should refuse.
 *
 * ORE's accounts are fabricated by the `ore-mock` program, deployed at ORE's own
 * address on the validator. That makes rare cases reachable: ORE's motherlode hits
 * one round in 500, and a named wallet taking a solo square is rarer still. It does
 * not prove Gali works against the real ORE program, only that it reads the layout
 * right and does the right arithmetic on it. The layout itself is checked against
 * mainnet separately, by scripts/ore-probe.ts.
 */
import * as anchor from '@coral-xyz/anchor';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createMint,
  getAccount,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from '@solana/web3.js';
import { expect } from 'chai';
import galiIdl from '../target/idl/gali.json';
import oreIdl from '../target/idl/ore_mock.json';
import {
  boardBytes,
  minerBytes,
  ONE_DAY_SLOTS,
  oreBoardPda,
  oreMinerPda,
  oreRoundPda,
  roundBytes,
  zeros25,
} from './ore-fixtures';

const BN = anchor.BN;
const SKR_DECIMALS = 6;
const ORE_DECIMALS = 11;

/** One whole token in its own smallest unit. */
const whole = (n: number, decimals: number) => BigInt(Math.round(n * 10 ** decimals));

describe('gali on ORE', () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new anchor.Program(galiIdl as anchor.Idl, provider);
  const ore = new anchor.Program(oreIdl as anchor.Idl, provider);
  const conn = provider.connection;
  const admin = (provider.wallet as anchor.Wallet).payer;

  const find = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, program.programId)[0];
  const config = find(Buffer.from('config'));
  const treasury = find(Buffer.from('treasury'));
  const motherlode = find(Buffer.from('motherlode'));
  const vault = find(Buffer.from('vault'));
  const oreTreasury = find(Buffer.from('ore_treasury'));
  const oreMotherlode = find(Buffer.from('ore_motherlode'));
  const oreVault = find(Buffer.from('ore_vault'));
  const playerPda = (owner: PublicKey) => find(Buffer.from('player'), owner.toBuffer());
  const jackpotPda = (roundId: number) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(roundId));
    return find(Buffer.from('jackpot'), b);
  };
  const acc = program.account as any;

  let skrMint: PublicKey;
  let oreMint: PublicKey;

  /** $3.60, $36 and $270 in millionths of a dollar: the shop's cheapest, middle and dearest. */
  const GEAR_USD = [3_600_000, 36_000_000, 270_000_000];
  /** 1 SKR = $0.018, 1 ORE = $61. */
  const SKR_MICRO = 18_000;
  const ORE_MICRO = 61_000_000;

  const balance = async (ata: PublicKey) => (await getAccount(conn, ata)).amount;

  /** Must match RELEASE_AFTER_ROUNDS in the program. */
  const RELEASE_AFTER_ROUNDS = 10_000;
  /** A price max age long enough that no test run goes stale by accident (the program refuses 0). */
  const LONG_MAX_AGE = 10 * 365 * 86_400;

  /** What the program charges for `item`: usd_micro * 10^decimals / rate_micro, floored. */
  const priceOf = (item: number, rateMicro: number, decimals: number) =>
    (BigInt(GEAR_USD[item]) * 10n ** BigInt(decimals)) / BigInt(rateMicro);

  /** SKR and ORE already promised to snapshotted jackpots. */
  const reserved = async () => {
    const c = await acc.config.fetch(config);
    return { skr: BigInt(c.skrReserved.toString()), ore: BigInt(c.oreReserved.toString()) };
  };

  /** The Gali events a confirmed transaction emitted, by name. */
  const eventsOf = async (sig: string) => {
    await conn.confirmTransaction(sig, 'confirmed');
    const tx = await conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
    const parser = new anchor.EventParser(program.programId, program.coder);
    return [...parser.parseLogs(tx?.meta?.logMessages ?? [])];
  };

  /** ConfigUpdate is one struct of Options, so absent fields go on the wire as null. */
  const configUpdate = (patch: Record<string, unknown>) => ({
    basePoints: null,
    motherlodePoints: null,
    boostTier1: null,
    boostTier2: null,
    oreBoostTier1: null,
    oreBoostTier2: null,
    gearPricesUsd: null,
    priceMaxAgeSecs: null,
    motherlodePoolBps: null,
    oreMotherlodeBps: null,
    ...patch,
  });

  /** A wallet with SOL and a Player account, but no token accounts at all. */
  async function barePlayer() {
    const kp = Keypair.generate();
    const sig = await conn.requestAirdrop(kp.publicKey, 2 * LAMPORTS_PER_SOL);
    await conn.confirmTransaction(sig, 'confirmed');
    await program.methods
      .initPlayer()
      .accountsStrict({
        payer: kp.publicKey,
        owner: kp.publicKey,
        player: playerPda(kp.publicKey),
        systemProgram: SystemProgram.programId,
      })
      .signers([kp])
      .rpc();
    return kp;
  }

  async function fundedPlayer() {
    const kp = await barePlayer();
    const skrAta = (await getOrCreateAssociatedTokenAccount(conn, admin, skrMint, kp.publicKey)).address;
    const oreAta = (await getOrCreateAssociatedTokenAccount(conn, admin, oreMint, kp.publicKey)).address;
    await mintTo(conn, admin, skrMint, skrAta, admin, 5_000_000 * 10 ** SKR_DECIMALS);
    await mintTo(conn, admin, oreMint, oreAta, admin, Number(whole(50, ORE_DECIMALS)));
    return { kp, skrAta, oreAta };
  }

  const setBoard = (roundId: number) =>
    ore.methods
      .putBoard(Buffer.from(boardBytes({ roundId })))
      .accountsStrict({
        payer: admin.publicKey,
        account: oreBoardPda(),
        systemProgram: SystemProgram.programId,
      })
      .rpc();

  const setRound = (f: Parameters<typeof roundBytes>[0]) =>
    ore.methods
      .putRound(new BN(f.id), Buffer.from(roundBytes(f)))
      .accountsStrict({
        payer: admin.publicKey,
        account: oreRoundPda(f.id),
        systemProgram: SystemProgram.programId,
      })
      .rpc();

  const setMiner = (f: Parameters<typeof minerBytes>[0]) =>
    ore.methods
      .putMiner(f.authority, Buffer.from(minerBytes(f)))
      .accountsStrict({
        payer: admin.publicKey,
        account: oreMinerPda(f.authority),
        systemProgram: SystemProgram.programId,
      })
      .rpc();

  const recordRound = (owner: PublicKey, roundId: number) =>
    program.methods
      .recordOreRound(new BN(roundId))
      .accountsStrict({
        cranker: admin.publicKey,
        config,
        player: playerPda(owner),
        oreBoard: oreBoardPda(),
        oreRound: oreRoundPda(roundId),
        oreMiner: oreMinerPda(owner),
      })
      .rpc();

  /** Defaults the most the buyer accepts to the current price, so the shop tests are unaffected. */
  const buySkr = (kp: Keypair, ata: PublicKey, item: number, maxPrice?: bigint) =>
    program.methods
      .buyGear(item, new BN((maxPrice ?? priceOf(item, SKR_MICRO, SKR_DECIMALS)).toString()))
      .accountsStrict({
        owner: kp.publicKey,
        config,
        player: playerPda(kp.publicKey),
        skrMint,
        userAta: ata,
        treasury,
        motherlode,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([kp])
      .rpc();

  /**
   * The config can be created once, so the refusals are tried first, before the
   * real init, and their errors kept for the tests below. A refused init creates
   * nothing, which is also what lets the real one go through afterwards.
   */
  const zeroRateErrors: string[] = [];

  const initConfig = (rates: { skr: number; ore: number }) =>
    program.methods
      .initConfig({
        basePoints: new BN(10),
        motherlodePoints: new BN(500),
        boostTier1: new BN(5_000 * 10 ** SKR_DECIMALS),
        boostTier2: new BN(50_000 * 10 ** SKR_DECIMALS),
        oreBoostTier1: new BN(whole(1, ORE_DECIMALS).toString()),
        oreBoostTier2: new BN(whole(10, ORE_DECIMALS).toString()),
        gearPricesUsd: GEAR_USD.map((v) => new BN(v)),
        skrPriceMicro: new BN(rates.skr),
        orePriceMicro: new BN(rates.ore),
        priceMaxAgeSecs: LONG_MAX_AGE,
        motherlodePoolBps: 7_000,
        oreMotherlodeBps: 5_000,
      })
      .accountsStrict({
        authority: admin.publicKey,
        program: program.programId,
        programData: PublicKey.findProgramAddressSync(
          [program.programId.toBuffer()],
          new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'),
        )[0],
        config,
        skrMint,
        vault,
        treasury,
        motherlode,
        oreMint,
        oreVault,
        oreTreasury,
        oreMotherlode,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

  before(async () => {
    skrMint = await createMint(conn, admin, admin.publicKey, null, SKR_DECIMALS);
    oreMint = await createMint(conn, admin, admin.publicKey, null, ORE_DECIMALS);

    for (const rates of [{ skr: 0, ore: ORE_MICRO }, { skr: SKR_MICRO, ore: 0 }]) {
      try {
        await initConfig(rates);
        zeroRateErrors.push('accepted');
      } catch (e) {
        zeroRateErrors.push(String(e));
      }
    }
    await initConfig({ skr: SKR_MICRO, ore: ORE_MICRO });
  });

  describe('config and sessions', () => {
    it('refuses to initialise with a zero SKR or ORE rate', () => {
      expect(zeroRateErrors).to.have.length(2);
      for (const err of zeroRateErrors) expect(err).to.match(/BadAmount/);
    });

    const setSession = (kp: Keypair, expiresAt: number) =>
      program.methods
        .setSession(kp.publicKey, new BN(expiresAt), new BN(0))
        .accountsStrict({
          owner: kp.publicKey,
          player: playerPda(kp.publicKey),
          session: kp.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .signers([kp])
        .rpc();

    it('refuses a session that has already expired', async () => {
      const kp = await barePlayer();
      const now = (await conn.getBlockTime(await conn.getSlot()))!;
      try {
        await setSession(kp, now - 60);
        expect.fail('an expired session key should never be authorised');
      } catch (e) {
        expect(String(e)).to.match(/BadSession/);
      }
      await setSession(kp, now + 3_600); // a live one still goes through
      const p = await acc.player.fetch(playerPda(kp.publicKey));
      expect(p.sessionExpires.toNumber()).to.equal(now + 3_600);
    });

    it('reports the old and new value of every setting a config update changes', async () => {
      const sig = await program.methods
        .updateConfig(configUpdate({ basePoints: new BN(11) }) as any)
        .accountsStrict({ authority: admin.publicKey, config })
        .rpc();
      const ev = (await eventsOf(sig)).find((e) => e.name === 'configUpdated')!;
      expect(ev.data.old.basePoints.toNumber()).to.equal(10);
      expect(ev.data.new.basePoints.toNumber()).to.equal(11);
      expect(ev.data.old.motherlodePoints).to.equal(null); // untouched fields stay empty
      await program.methods
        .updateConfig(configUpdate({ basePoints: new BN(10) }) as any)
        .accountsStrict({ authority: admin.publicKey, config })
        .rpc();
    });
  });

  describe('gear is priced in dollars', () => {
    it('charges the SKR that dollar price works out to, and sends 70% to the jackpot', async () => {
      const { kp, skrAta } = await fundedPlayer();
      const before = await balance(skrAta);
      const poolBefore = await balance(motherlode);
      const treasuryBefore = await balance(treasury);

      await buySkr(kp, skrAta, 1);

      // $36 at $0.018 a SKR is 2,000 SKR.
      const spent = before - (await balance(skrAta));
      expect(spent).to.equal(BigInt(2_000 * 10 ** SKR_DECIMALS));
      expect((await balance(motherlode)) - poolBefore).to.equal(BigInt(1_400 * 10 ** SKR_DECIMALS));
      expect((await balance(treasury)) - treasuryBefore).to.equal(BigInt(600 * 10 ** SKR_DECIMALS));
    });

    it('charges the ORE the same dollar price works out to', async () => {
      const { kp, oreAta } = await fundedPlayer();
      const before = await balance(oreAta);

      await program.methods
        .buyGearOre(1, new BN(priceOf(1, ORE_MICRO, ORE_DECIMALS).toString()))
        .accountsStrict({
          owner: kp.publicKey,
          config,
          player: playerPda(kp.publicKey),
          oreMint,
          userAta: oreAta,
          oreTreasury,
          oreMotherlode,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([kp])
        .rpc();

      const spent = before - (await balance(oreAta));
      const expected = (BigInt(GEAR_USD[1]) * 10n ** BigInt(ORE_DECIMALS)) / BigInt(ORE_MICRO);
      expect(spent).to.equal(expected);
      // ORE splits on its own knob: half the jackpot, half the platform.
      expect(await balance(oreMotherlode)).to.equal(expected / 2n);
      expect(await balance(oreTreasury)).to.equal(expected - expected / 2n);
      // The same $36, so neither token is the cheap way in.
      const asUsd = (Number(spent) / 10 ** ORE_DECIMALS) * (ORE_MICRO / 1_000_000);
      expect(asUsd).to.be.closeTo(36, 0.0001);
    });

    it('refuses a sale priced off a rate nobody has refreshed', async () => {
      await program.methods
        .updateConfig(configUpdate({ priceMaxAgeSecs: 1 }) as any)
        .accountsStrict({ authority: admin.publicKey, config })
        .rpc();
      await new Promise((r) => setTimeout(r, 2_500));

      const { kp, skrAta } = await fundedPlayer();
      try {
        await buySkr(kp, skrAta, 2);
        expect.fail('a stale rate should close the shop');
      } catch (e) {
        expect(String(e)).to.match(/PriceStale/);
      }

      await program.methods
        .setTokenPrices(new BN(SKR_MICRO), new BN(ORE_MICRO))
        .accountsStrict({ authority: admin.publicKey, config })
        .rpc();
      await buySkr(kp, skrAta, 2); // refreshing re-opens it

      await program.methods
        .updateConfig(configUpdate({ priceMaxAgeSecs: LONG_MAX_AGE }) as any)
        .accountsStrict({ authority: admin.publicKey, config })
        .rpc();
    });

    it('refuses to turn the staleness check off', async () => {
      try {
        await program.methods
          .updateConfig(configUpdate({ priceMaxAgeSecs: 0 }) as any)
          .accountsStrict({ authority: admin.publicKey, config })
          .rpc();
        expect.fail('a zero max age would let a forgotten rate sell gear forever');
      } catch (e) {
        expect(String(e)).to.match(/BadConfig/);
      }
    });

    it('refuses a sale priced above the most the buyer said they would pay', async () => {
      // Item 2, since every player starts out owning item 0 (the starter pickaxe).
      const { kp, skrAta, oreAta } = await fundedPlayer();
      const skrPrice = priceOf(2, SKR_MICRO, SKR_DECIMALS);
      const before = await balance(skrAta);
      try {
        await buySkr(kp, skrAta, 2, skrPrice - 1n);
        expect.fail('a price one unit above max_price should be refused');
      } catch (e) {
        expect(String(e)).to.match(/PriceAboveMax/);
      }
      expect(await balance(skrAta)).to.equal(before);

      const orePrice = priceOf(2, ORE_MICRO, ORE_DECIMALS);
      try {
        await program.methods
          .buyGearOre(2, new BN((orePrice - 1n).toString()))
          .accountsStrict({
            owner: kp.publicKey,
            config,
            player: playerPda(kp.publicKey),
            oreMint,
            userAta: oreAta,
            oreTreasury,
            oreMotherlode,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .signers([kp])
          .rpc();
        expect.fail('the ORE path should refuse the same way');
      } catch (e) {
        expect(String(e)).to.match(/PriceAboveMax/);
      }

      // Exactly the price, or more slack than needed, goes through and charges the real price.
      await buySkr(kp, skrAta, 2, skrPrice + skrPrice / 50n);
      expect(before - (await balance(skrAta))).to.equal(skrPrice);
    });

    it('refuses a rate change of more than 50% in one update', async () => {
      const setPrices = (skr: number, oreRate: number) =>
        program.methods
          .setTokenPrices(new BN(skr), new BN(oreRate))
          .accountsStrict({ authority: admin.publicKey, config })
          .rpc();
      for (const [skr, oreRate] of [
        [SKR_MICRO * 2, ORE_MICRO],
        [SKR_MICRO, Math.floor(ORE_MICRO / 2) - 1],
        [Math.floor((SKR_MICRO * 3) / 2) + 1, ORE_MICRO],
      ]) {
        try {
          await setPrices(skr, oreRate);
          expect.fail(`a move to ${skr}/${oreRate} should be capped`);
        } catch (e) {
          expect(String(e)).to.match(/PriceMoveTooLarge/);
        }
      }
      // Exactly +50% and exactly -50% are allowed; then back to the test rates.
      await setPrices((SKR_MICRO * 3) / 2, ORE_MICRO / 2);
      let c = await acc.config.fetch(config);
      expect(c.skrPriceMicro.toNumber()).to.equal((SKR_MICRO * 3) / 2);
      expect(c.orePriceMicro.toNumber()).to.equal(ORE_MICRO / 2);
      await setPrices(SKR_MICRO, ORE_MICRO / 2 + ORE_MICRO / 4);
      await setPrices(SKR_MICRO, ORE_MICRO);
      c = await acc.config.fetch(config);
      expect(c.skrPriceMicro.toNumber()).to.equal(SKR_MICRO);
      expect(c.orePriceMicro.toNumber()).to.equal(ORE_MICRO);
    });
  });

  describe('recording a round played on ORE', () => {
    it('awards points for a win and none for a loss', async () => {
      const winner = await fundedPlayer();
      const loser = await fundedPlayer();
      const roundId = 1_000;
      const deployed = zeros25();
      deployed[7] = 3 * LAMPORTS_PER_SOL;
      deployed[8] = 1 * LAMPORTS_PER_SOL;

      await setBoard(roundId + 1);
      await setRound({ id: roundId, deployed, winningSquare: 7, totalMiners: 2, endSlot: 10 });

      const wMine = zeros25();
      wMine[7] = 1 * LAMPORTS_PER_SOL;
      await setMiner({ authority: winner.kp.publicKey, roundId, deployed: wMine });
      const lMine = zeros25();
      lMine[8] = 1 * LAMPORTS_PER_SOL;
      await setMiner({ authority: loser.kp.publicKey, roundId, deployed: lMine });

      await recordRound(winner.kp.publicKey, roundId);
      await recordRound(loser.kp.publicKey, roundId);

      const w = await acc.player.fetch(playerPda(winner.kp.publicKey));
      const l = await acc.player.fetch(playerPda(loser.kp.publicKey));
      // One square covered, so the full scaling applies: 10 base * 25 / 1.
      expect(w.points.toNumber()).to.equal(250);
      expect(w.wins).to.equal(1);
      expect(l.points.toNumber()).to.equal(0);
      // Both played, so both get the round and the day streak.
      expect(l.rounds).to.equal(1);
      expect(l.streak).to.equal(1);
    });

    it('scales points down as more squares are covered', async () => {
      const p = await fundedPlayer();
      const roundId = 1_010;
      const deployed = zeros25().map(() => LAMPORTS_PER_SOL);
      await setBoard(roundId + 1);
      await setRound({ id: roundId, deployed, winningSquare: 3, endSlot: 10 });
      const mine = zeros25();
      for (let i = 0; i < 5; i++) mine[i] = LAMPORTS_PER_SOL;
      await setMiner({ authority: p.kp.publicKey, roundId, deployed: mine });

      await recordRound(p.kp.publicKey, roundId);
      expect((await acc.player.fetch(playerPda(p.kp.publicKey))).points.toNumber()).to.equal(50);
    });

    it('adds the motherlode points when ORE hit its motherlode', async () => {
      const p = await fundedPlayer();
      const roundId = 1_020;
      const deployed = zeros25();
      deployed[4] = LAMPORTS_PER_SOL;
      await setBoard(roundId + 1);
      await setRound({
        id: roundId,
        deployed,
        winningSquare: 4,
        motherlode: whole(3, ORE_DECIMALS),
        endSlot: 10,
      });
      const mine = zeros25();
      mine[4] = LAMPORTS_PER_SOL;
      await setMiner({ authority: p.kp.publicKey, roundId, deployed: mine });

      await recordRound(p.kp.publicKey, roundId);
      expect((await acc.player.fetch(playerPda(p.kp.publicKey))).points.toNumber()).to.equal(750);
    });

    it('records a round only once', async () => {
      const p = await fundedPlayer();
      const roundId = 1_030;
      const deployed = zeros25();
      deployed[1] = LAMPORTS_PER_SOL;
      await setBoard(roundId + 1);
      await setRound({ id: roundId, deployed, winningSquare: 1, endSlot: 10 });
      const mine = zeros25();
      mine[1] = LAMPORTS_PER_SOL;
      await setMiner({ authority: p.kp.publicKey, roundId, deployed: mine });

      await recordRound(p.kp.publicKey, roundId);
      try {
        await recordRound(p.kp.publicKey, roundId);
        expect.fail('a round should pay points once');
      } catch (e) {
        expect(String(e)).to.match(/OreRoundAlreadyRecorded/);
      }
    });

    it('refuses the live round', async () => {
      const p = await fundedPlayer();
      const roundId = 1_040;
      const deployed = zeros25();
      deployed[2] = LAMPORTS_PER_SOL;
      await setBoard(roundId); // the round asked about is the one still running
      await setRound({ id: roundId, deployed, winningSquare: 2, endSlot: 10 });
      const mine = zeros25();
      mine[2] = LAMPORTS_PER_SOL;
      await setMiner({ authority: p.kp.publicKey, roundId, deployed: mine });

      try {
        await recordRound(p.kp.publicKey, roundId);
        expect.fail('a live round has no settled result to award from');
      } catch (e) {
        expect(String(e)).to.match(/OreRoundStillLive/);
      }
    });

    it('refuses a round ORE has not drawn', async () => {
      const p = await fundedPlayer();
      const roundId = 1_050;
      const deployed = zeros25();
      deployed[2] = LAMPORTS_PER_SOL;
      await setBoard(roundId + 1);
      await setRound({ id: roundId, deployed, endSlot: 10 }); // entropy still zero
      const mine = zeros25();
      mine[2] = LAMPORTS_PER_SOL;
      await setMiner({ authority: p.kp.publicKey, roundId, deployed: mine });

      try {
        await recordRound(p.kp.publicKey, roundId);
        expect.fail('an undrawn round has no result');
      } catch (e) {
        expect(String(e)).to.match(/OreRoundUnsettled/);
      }
    });

    it('refuses a miner ORE has not checkpointed', async () => {
      const p = await fundedPlayer();
      const roundId = 1_060;
      const deployed = zeros25();
      deployed[5] = LAMPORTS_PER_SOL;
      await setBoard(roundId + 1);
      await setRound({ id: roundId, deployed, winningSquare: 5, endSlot: 10 });
      const mine = zeros25();
      mine[5] = LAMPORTS_PER_SOL;
      await setMiner({
        authority: p.kp.publicKey,
        roundId,
        deployed: mine,
        checkpointId: roundId - 1,
      });

      try {
        await recordRound(p.kp.publicKey, roundId);
        expect.fail('an unsettled miner has no final result');
      } catch (e) {
        expect(String(e)).to.match(/OreNotCheckpointed/);
      }
    });

    it('refuses an earlier round once a later one is recorded (a skipped round is forfeit)', async () => {
      // One last_ore_round per player keeps recording cheap, at a price: rounds go in
      // order, so a round nobody recorded before the next deploy can never be.
      const p = await fundedPlayer();
      const n = 1_070;
      const deployed = zeros25();
      deployed[3] = LAMPORTS_PER_SOL;
      const mine = zeros25();
      mine[3] = LAMPORTS_PER_SOL;
      await setBoard(n + 2);
      await setRound({ id: n, deployed, winningSquare: 3, endSlot: 10 });
      await setRound({ id: n + 1, deployed, winningSquare: 3, endSlot: 10 });

      await setMiner({ authority: p.kp.publicKey, roundId: n + 1, deployed: mine });
      await recordRound(p.kp.publicKey, n + 1);

      await setMiner({ authority: p.kp.publicKey, roundId: n, deployed: mine });
      try {
        await recordRound(p.kp.publicKey, n);
        expect.fail('an earlier round should not be recordable after a later one');
      } catch (e) {
        expect(String(e)).to.match(/OreRoundAlreadyRecorded/);
      }
      expect((await acc.player.fetch(playerPda(p.kp.publicKey))).rounds).to.equal(1);
    });

    it('treats an impossible expiry or motherlode as a layout change', async () => {
      const p = await fundedPlayer();
      const slot = await conn.getSlot();
      const deployed = zeros25();
      deployed[4] = LAMPORTS_PER_SOL;
      const mine = zeros25();
      mine[4] = LAMPORTS_PER_SOL;

      // Ten days of slots out: no real round expires that far from now.
      const far = 1_080;
      await setBoard(far + 1);
      await setRound({ id: far, deployed, winningSquare: 4, endSlot: slot + 10 * ONE_DAY_SLOTS });
      await setMiner({ authority: p.kp.publicKey, roundId: far, deployed: mine });
      try {
        await recordRound(p.kp.publicKey, far);
        expect.fail('an expiry ten days out should not decode as a round');
      } catch (e) {
        expect(String(e)).to.match(/BadOreLayout/);
      }

      // A motherlode above ORE's whole 3M supply cannot be a real payout.
      const rich = 1_090;
      await setBoard(rich + 1);
      await setRound({
        id: rich,
        deployed,
        winningSquare: 4,
        motherlode: whole(3_000_001, ORE_DECIMALS),
        endSlot: 10,
      });
      await setMiner({ authority: p.kp.publicKey, roundId: rich, deployed: mine });
      try {
        await recordRound(p.kp.publicKey, rich);
        expect.fail('a motherlode above max supply should not decode');
      } catch (e) {
        expect(String(e)).to.match(/BadOreLayout/);
      }
    });
  });

  describe('the SKR jackpot', () => {
    const fundJackpot = async (wholeSkr: number) => {
      const ata = (await getOrCreateAssociatedTokenAccount(conn, admin, skrMint, admin.publicKey)).address;
      await mintTo(conn, admin, skrMint, ata, admin, wholeSkr * 10 ** SKR_DECIMALS);
      await program.methods
        .fundMotherlode(new BN(wholeSkr * 10 ** SKR_DECIMALS))
        .accountsStrict({
          funder: admin.publicKey,
          config,
          skrMint,
          funderAta: ata,
          motherlode,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();
    };

    const fundOrePool = async (raw: bigint) => {
      const ata = (await getOrCreateAssociatedTokenAccount(conn, admin, oreMint, admin.publicKey)).address;
      await mintTo(conn, admin, oreMint, ata, admin, raw);
      await program.methods
        .fundOre(new BN(raw.toString()))
        .accountsStrict({
          funder: admin.publicKey,
          config,
          oreMint,
          funderAta: ata,
          oreMotherlode,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();
    };

    const attesterPda = find(Buffer.from('attester'));
    const claimPda = (roundId: number, owner: PublicKey) => {
      const b = Buffer.alloc(8);
      b.writeBigUInt64LE(BigInt(roundId));
      return find(Buffer.from('claim'), b, owner.toBuffer());
    };
    // Gali's records for each round: every Gali wallet's SOL on the winning square (the server's job in production)
    const galiStakes = new Map<number, Map<string, number>>();
    const galiTotal = (roundId: number) => [...(galiStakes.get(roundId)?.values() ?? [])].reduce((a, b) => a + b, 0);

    before(async () => {
      // the test wallet plays Gali's server
      await program.methods.setAttester(admin.publicKey).accountsStrict({ authority: admin.publicKey, config, attester: attesterPda, systemProgram: SystemProgram.programId }).rpc();
    });

    const claimAs = (cranker: Keypair | null, owner: PublicKey, skrAta: PublicKey, oreAta: PublicKey, roundId: number, stake: number, total: number) => {
      const m = program.methods
        .claimJackpot(new BN(roundId), new BN(stake), new BN(total))
        .accountsStrict({
          cranker: cranker ? cranker.publicKey : admin.publicKey,
          attester: attesterPda,
          owner,
          config,
          receipt: claimPda(roundId, owner),
          jackpot: jackpotPda(roundId),
          skrMint,
          oreMint,
          motherlode,
          oreMotherlode,
          ownerSkr: skrAta,
          ownerOre: oreAta,
          oreBoard: oreBoardPda(),
          oreRound: oreRoundPda(roundId),
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        });
      return cranker ? m.signers([cranker]).rpc() : m.rpc();
    };
    /** Gali's server pays `owner` their recorded share of the round. */
    const claim = (owner: Keypair, skrAta: PublicKey, oreAta: PublicKey, roundId: number) =>
      claimAs(null, owner.publicKey, skrAta, oreAta, roundId, galiStakes.get(roundId)?.get(owner.publicKey.toBase58()) ?? 0, galiTotal(roundId));

    /**
     * A round where ORE's motherlode hit. `stakes` are Gali players with `lamports` on the winning square;
     * `others` is SOL on that square from miners who did not play through Gali.
     */
    const motherlodeRound = async (roundId: number, square: number, stakes: PublicKey[], lamports: number[], others = 0) => {
      const deployed = zeros25();
      deployed[square] = lamports.reduce((a, b) => a + b, 0) + others;
      await setBoard(roundId + 1);
      await setRound({ id: roundId, deployed, winningSquare: square, motherlode: whole(1, ORE_DECIMALS), endSlot: 10 });
      galiStakes.set(roundId, new Map(stakes.map((k, i) => [k.toBase58(), lamports[i]])));
    };

    it('splits among Gali players only, by their share of Gali SOL on the square, from a pool frozen at the first claim', async () => {
      const big = await fundedPlayer();
      const small = await fundedPlayer();
      const roundId = 2_000;
      // 3 SOL and 1 SOL from Gali players, 6 SOL from miners elsewhere: Gali splits the whole jackpot 3:1
      await motherlodeRound(roundId, 9, [big.kp.publicKey, small.kp.publicKey], [3 * LAMPORTS_PER_SOL, LAMPORTS_PER_SOL], 6 * LAMPORTS_PER_SOL);

      const r0 = await reserved();
      const poolBefore = (await balance(motherlode)) - r0.skr;
      const orePoolBefore = (await balance(oreMotherlode)) - r0.ore;
      const bigBefore = await balance(big.skrAta);
      const smallBefore = await balance(small.skrAta);
      const bigOreBefore = await balance(big.oreAta);

      await claim(big.kp, big.skrAta, big.oreAta, roundId);
      // Top-ups between the two claims must not change what the second is paid.
      await fundJackpot(1_000);
      await claim(small.kp, small.skrAta, small.oreAta, roundId);

      expect((await balance(big.skrAta)) - bigBefore).to.equal((poolBefore * 3n) / 4n);
      expect((await balance(small.skrAta)) - smallBefore).to.equal(poolBefore / 4n);
      expect((await balance(big.oreAta)) - bigOreBefore).to.equal((orePoolBefore * 3n) / 4n);
      const receipt = await (acc as any).jackpotClaim.fetch(claimPda(roundId, big.kp.publicKey));
      expect(receipt.stake.toString()).to.equal(String(3 * LAMPORTS_PER_SOL));
    });

    it('refuses a claim from anyone but Gali\'s server, even the winner', async () => {
      const p = await fundedPlayer();
      const roundId = 2_005;
      await fundJackpot(1_000);
      await motherlodeRound(roundId, 4, [p.kp.publicKey], [LAMPORTS_PER_SOL]);
      try {
        await claimAs(p.kp, p.kp.publicKey, p.skrAta, p.oreAta, roundId, LAMPORTS_PER_SOL, LAMPORTS_PER_SOL);
        expect.fail('only the attester may claim');
      } catch (e) {
        expect(String(e)).to.match(/NotAttester/);
      }
      // a miner who never played Gali has no record, so the server never sends theirs; and nobody else can
      const outsider = Keypair.generate();
      await conn.confirmTransaction(await conn.requestAirdrop(outsider.publicKey, LAMPORTS_PER_SOL), 'confirmed');
      const oSkr = getAssociatedTokenAddressSync(skrMint, outsider.publicKey);
      const oOre = getAssociatedTokenAddressSync(oreMint, outsider.publicKey);
      try {
        await claimAs(outsider, outsider.publicKey, oSkr, oOre, roundId, LAMPORTS_PER_SOL, LAMPORTS_PER_SOL);
        expect.fail('an outsider cannot claim');
      } catch (e) {
        expect(String(e)).to.match(/NotAttester/);
      }
    });

    it('refuses stake numbers that do not fit ORE\'s round, and a total that changes between claims', async () => {
      const a = await fundedPlayer();
      const b = await fundedPlayer();
      const roundId = 2_015;
      await fundJackpot(1_000);
      await motherlodeRound(roundId, 5, [a.kp.publicKey, b.kp.publicKey], [LAMPORTS_PER_SOL, LAMPORTS_PER_SOL]); // 2 SOL on the square
      const bad = async (stake: number, total: number, who = a) => {
        try {
          await claimAs(null, who.kp.publicKey, who.skrAta, who.oreAta, roundId, stake, total);
          expect.fail(`stake ${stake} of ${total} should be refused`);
        } catch (e) {
          expect(String(e)).to.match(/BadStake/);
        }
      };
      await bad(0, 2 * LAMPORTS_PER_SOL); // nothing staked
      await bad(2 * LAMPORTS_PER_SOL, LAMPORTS_PER_SOL); // more than the Gali total
      await bad(LAMPORTS_PER_SOL, 3 * LAMPORTS_PER_SOL); // more Gali SOL than the square holds
      await claimAs(null, a.kp.publicKey, a.skrAta, a.oreAta, roundId, LAMPORTS_PER_SOL, 2 * LAMPORTS_PER_SOL);
      await bad(LAMPORTS_PER_SOL, LAMPORTS_PER_SOL, b); // the round's total was fixed by the first claim
    });

    it('never pays out more stake than the round\'s Gali total, and pays later claims after ORE closes the round', async () => {
      const a = await fundedPlayer();
      const b = await fundedPlayer();
      const c = await fundedPlayer();
      const roundId = 2_017;
      await fundJackpot(1_000);
      await motherlodeRound(roundId, 8, [a.kp.publicKey, b.kp.publicKey], [3 * LAMPORTS_PER_SOL, LAMPORTS_PER_SOL]);
      const total = 4 * LAMPORTS_PER_SOL;
      await claimAs(null, a.kp.publicKey, a.skrAta, a.oreAta, roundId, 3 * LAMPORTS_PER_SOL, total);
      // ORE closes its round account about a day later: here it no longer even shows a motherlode
      const deployed = zeros25();
      await setRound({ id: roundId, deployed, winningSquare: 8, endSlot: 10 });
      await claimAs(null, b.kp.publicKey, b.skrAta, b.oreAta, roundId, LAMPORTS_PER_SOL, total);
      expect((await acc.jackpot.fetch(jackpotPda(roundId))).stakeClaimed.toString()).to.equal(String(total));
      // a third wallet cannot be paid out of a total the first two used up
      try {
        await claimAs(null, c.kp.publicKey, c.skrAta, c.oreAta, roundId, 1, total);
        expect.fail('the stakes paid can never add up past the total');
      } catch (e) {
        expect(String(e)).to.match(/BadStake/);
      }
    });

    it('pays nothing on a round where ORE did not hit its motherlode', async () => {
      const p = await fundedPlayer();
      const roundId = 2_010;
      const deployed = zeros25();
      deployed[11] = LAMPORTS_PER_SOL;
      await setBoard(roundId + 1);
      await setRound({ id: roundId, deployed, winningSquare: 11, endSlot: 10 });
      try {
        await claimAs(null, p.kp.publicKey, p.skrAta, p.oreAta, roundId, LAMPORTS_PER_SOL, LAMPORTS_PER_SOL);
        expect.fail('there is no Gali jackpot without an ORE motherlode');
      } catch (e) {
        expect(String(e)).to.match(/NothingToClaim/);
      }
    });

    it('refuses the live round', async () => {
      const p = await fundedPlayer();
      const roundId = 2_025;
      await motherlodeRound(roundId, 6, [p.kp.publicKey], [LAMPORTS_PER_SOL]);
      await setBoard(roundId);
      try {
        await claim(p.kp, p.skrAta, p.oreAta, roundId);
        expect.fail('a round still being played cannot pay');
      } catch (e) {
        expect(String(e)).to.match(/OreRoundStillLive/);
      }
    });

    it('pays a round only once per player', async () => {
      const p = await fundedPlayer();
      await fundJackpot(1_000);
      const roundId = 2_030;
      await motherlodeRound(roundId, 14, [p.kp.publicKey], [LAMPORTS_PER_SOL]);
      await claim(p.kp, p.skrAta, p.oreAta, roundId);
      try {
        await claim(p.kp, p.skrAta, p.oreAta, roundId);
        expect.fail('the jackpot should pay a player once per round');
      } catch (e) {
        expect(String(e)).to.match(/already in use/);
      }
    });

    it('pays nothing while the program is paused', async () => {
      const p = await fundedPlayer();
      await fundJackpot(1_000);
      const roundId = 2_035;
      await motherlodeRound(roundId, 7, [p.kp.publicKey], [LAMPORTS_PER_SOL]);
      await program.methods.setPaused(true).accountsStrict({ authority: admin.publicKey, config }).rpc();
      try {
        await claim(p.kp, p.skrAta, p.oreAta, roundId);
        expect.fail('a paused program pays nothing');
      } catch (e) {
        expect(String(e)).to.match(/Paused/);
      } finally {
        await program.methods.setPaused(false).accountsStrict({ authority: admin.publicKey, config }).rpc();
      }
    });

    it("the server's own claim (supabase/functions/autopilot/jackpot.ts) lands, pays only the player, and is sent once", async () => {
      // bundle the server module for node, swapping its Deno deps for node's (the test's own @solana/web3.js)
      const out = path.join(__dirname, '../target/gali-jackpot-test.cjs'); // beside node_modules, so the external web3 resolves
      const appDir = path.join(__dirname, '../app');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      await require(require.resolve('esbuild', { paths: [appDir] })).build({
        entryPoints: [path.join(__dirname, '../supabase/functions/autopilot/jackpot.ts')],
        bundle: true, platform: 'node', format: 'cjs', outfile: out, external: ['@solana/web3.js'], nodePaths: [path.join(__dirname, '../node_modules')], logLevel: 'error',
        plugins: [{ name: 'deps', setup(b: any) {
          b.onResolve({ filter: /deps\.ts$/ }, () => ({ path: 'deps', namespace: 'deps' }));
          b.onLoad({ filter: /.*/, namespace: 'deps' }, () => ({ contents: "export { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js'; export { Buffer } from 'node:buffer';", resolveDir: path.join(__dirname, '..') }));
        } }],
      });
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const J = require(out);
      const a = Keypair.generate().publicKey; // never signs, has no token accounts
      const b = Keypair.generate().publicKey;
      await fundJackpot(10_000);
      const roundId = 2_540;
      await motherlodeRound(roundId, 3, [a, b], [3 * LAMPORTS_PER_SOL, LAMPORTS_PER_SOL], 4 * LAMPORTS_PER_SOL);
      const st = await J.programState(conn, program.programId, admin.publicKey);
      expect(st.ok, st.why).to.equal(true);
      expect((await J.programState(conn, program.programId, Keypair.generate().publicKey)).why).to.match(/not the attester/);
      expect(await J.fixedTotal(conn, program.programId, BigInt(roundId))).to.equal(null);
      const r0 = await reserved();
      const pool = (await balance(motherlode)) - r0.skr;
      const total = BigInt(4 * LAMPORTS_PER_SOL);
      const ra = await J.sendClaim(conn, st.program, admin, a, BigInt(roundId), BigInt(3 * LAMPORTS_PER_SOL), total);
      expect(ra.result, ra.note).to.equal('claimed');
      expect(await J.fixedTotal(conn, program.programId, BigInt(roundId))).to.equal(total);
      // a total that differs from the one the first claim fixed is refused
      const rb = await J.sendClaim(conn, st.program, admin, b, BigInt(roundId), BigInt(LAMPORTS_PER_SOL), total + 1n);
      expect(rb.result).to.equal('failed');
      expect(rb.note).to.match(/BadStake|6026/);
      const rb2 = await J.sendClaim(conn, st.program, admin, b, BigInt(roundId), BigInt(LAMPORTS_PER_SOL), total);
      expect(rb2.result, rb2.note).to.equal('claimed');
      expect(await balance(getAssociatedTokenAddressSync(skrMint, a))).to.equal((pool * 3n) / 4n);
      expect(await balance(getAssociatedTokenAddressSync(skrMint, b))).to.equal(pool / 4n);
      const again = await J.sendClaim(conn, st.program, admin, a, BigInt(roundId), BigInt(3 * LAMPORTS_PER_SOL), total);
      expect(again.result).to.equal('already');
      await program.methods.setPaused(true).accountsStrict({ authority: admin.publicKey, config }).rpc({ commitment: 'confirmed', preflightCommitment: 'confirmed' });
      try {
        expect((await J.programState(conn, program.programId, admin.publicKey)).why).to.equal('program paused');
      } finally {
        await program.methods.setPaused(false).accountsStrict({ authority: admin.publicKey, config }).rpc({ commitment: 'confirmed', preflightCommitment: 'confirmed' });
      }
    });

    it('lets only the upgrade authority name the server key', async () => {
      const intruder = Keypair.generate();
      await conn.confirmTransaction(await conn.requestAirdrop(intruder.publicKey, LAMPORTS_PER_SOL), 'confirmed');
      try {
        await program.methods.setAttester(intruder.publicKey).accountsStrict({ authority: intruder.publicKey, config, attester: attesterPda, systemProgram: SystemProgram.programId }).signers([intruder]).rpc();
        expect.fail('only the config authority may set the attester');
      } catch (e) {
        expect(String(e)).to.match(/ConstraintHasOne|has_one|2001/);
      }
    });

    it('pays a winner who has never held SKR or ORE, creating their token accounts', async () => {
      const kp = await barePlayer();
      const roundId = 2_040;
      await fundJackpot(10_000);
      await fundOrePool(whole(2, ORE_DECIMALS));
      await motherlodeRound(roundId, 15, [kp.publicKey], [LAMPORTS_PER_SOL]);

      const skrAta = getAssociatedTokenAddressSync(skrMint, kp.publicKey);
      const oreAta = getAssociatedTokenAddressSync(oreMint, kp.publicKey);
      expect(await conn.getAccountInfo(skrAta)).to.equal(null);
      expect(await conn.getAccountInfo(oreAta)).to.equal(null);
      const r0 = await reserved();
      const skrPool = (await balance(motherlode)) - r0.skr;
      const orePool = (await balance(oreMotherlode)) - r0.ore;

      await claim(kp, skrAta, oreAta, roundId);
      // Sole winner on the square, so the whole of both pools' unpromised balance.
      expect(await balance(skrAta)).to.equal(skrPool);
      expect(await balance(oreAta)).to.equal(orePool);
    });

    it('pays each stake its exact fraction of the square, never more than the snapshot', async () => {
      // 1, 2 and 4 SOL on a 7 SOL square, plus a 1-lamport dust stake that bps
      // rounding would have floored to nothing.
      const players = [await fundedPlayer(), await fundedPlayer(), await fundedPlayer(), await fundedPlayer()];
      const lamports = [1 * LAMPORTS_PER_SOL, 2 * LAMPORTS_PER_SOL, 4 * LAMPORTS_PER_SOL, 1];
      const total = BigInt(lamports.reduce((a, b) => a + b, 0));
      const roundId = 2_050;
      await fundJackpot(10_007);
      await fundOrePool(whole(3, ORE_DECIMALS) + 7n);
      await motherlodeRound(roundId, 16, players.map((p) => p.kp.publicKey), lamports);

      const r0 = await reserved();
      const poolBefore = await balance(motherlode);
      const orePoolBefore = await balance(oreMotherlode);
      const skrSnap = poolBefore - r0.skr;
      const oreSnap = orePoolBefore - r0.ore;
      let skrPaid = 0n;
      let orePaid = 0n;
      const got: bigint[] = [];
      for (const p of players) {
        const skrBefore = await balance(p.skrAta);
        const oreBefore = await balance(p.oreAta);
        await claim(p.kp, p.skrAta, p.oreAta, roundId);
        const g = (await balance(p.skrAta)) - skrBefore;
        got.push(g);
        skrPaid += g;
        orePaid += (await balance(p.oreAta)) - oreBefore;
      }

      lamports.forEach((l, i) => expect(got[i]).to.equal((skrSnap * BigInt(l)) / total));
      expect(got[3] > 0n).to.equal(true); // the dust stake is paid
      const expectOre = lamports.reduce((a, l) => a + (oreSnap * BigInt(l)) / total, 0n);
      expect(orePaid).to.equal(expectOre);

      const jackpot = await acc.jackpot.fetch(jackpotPda(roundId));
      expect(BigInt(jackpot.skrSnapshot.toString())).to.equal(skrSnap);
      expect(BigInt(jackpot.skrPaid.toString())).to.equal(skrPaid);
      expect(BigInt(jackpot.orePaid.toString())).to.equal(orePaid);
      expect(skrPaid <= skrSnap).to.equal(true);
      expect(orePaid <= oreSnap).to.equal(true);
      // Never overdrawn, and the rounding dust stays reserved until released.
      expect(await balance(motherlode)).to.equal(poolBefore - skrPaid);
      expect(await balance(oreMotherlode)).to.equal(orePoolBefore - orePaid);
      const r1 = await reserved();
      expect(r1.skr).to.equal(r0.skr + skrSnap - skrPaid);
      expect(r1.ore).to.equal(r0.ore + oreSnap - orePaid);
    });

    it('does not let a second jackpot snapshot tokens an earlier one has promised', async () => {
      const a1 = await fundedPlayer();
      const a2 = await fundedPlayer();
      const b = await fundedPlayer();
      const first = 2_060;
      const second = 2_070;
      await fundJackpot(20_000);

      // First hit: two equal stakes. Only one claims before the second hit lands.
      await motherlodeRound(first, 17, [a1.kp.publicKey, a2.kp.publicKey], [LAMPORTS_PER_SOL, LAMPORTS_PER_SOL]);
      const r0 = await reserved();
      const firstSnap = (await balance(motherlode)) - r0.skr;
      const a1Before = await balance(a1.skrAta);
      await claim(a1.kp, a1.skrAta, a1.oreAta, first);
      const a1Got = (await balance(a1.skrAta)) - a1Before;
      expect(a1Got).to.equal(firstSnap / 2n);

      // Gear sales top the pool up, then a second motherlode hits with a sole winner.
      await fundJackpot(3_000);
      await motherlodeRound(second, 18, [b.kp.publicKey], [LAMPORTS_PER_SOL]);
      const r1 = await reserved();
      const pool = await balance(motherlode);
      // a2's half of the first jackpot is still promised, so it is not in the second snapshot.
      expect(r1.skr >= firstSnap - a1Got).to.equal(true);
      const secondSnap = pool - r1.skr;
      const bBefore = await balance(b.skrAta);
      await claim(b.kp, b.skrAta, b.oreAta, second);
      expect((await balance(b.skrAta)) - bBefore).to.equal(secondSnap);

      // The earlier winner who claimed late is paid in full.
      const a2Before = await balance(a2.skrAta);
      await claim(a2.kp, a2.skrAta, a2.oreAta, first);
      expect((await balance(a2.skrAta)) - a2Before).to.equal(firstSnap / 2n);
      const r2 = await reserved();
      expect(r2.skr <= (await balance(motherlode))).to.equal(true);
    });

    it('releases an unclaimed jackpot once, and only after the delay', async () => {
      const claimer = await fundedPlayer();
      const absent = await fundedPlayer();
      const roundId = 2_080;
      await fundJackpot(5_000);
      await motherlodeRound(roundId, 19, [claimer.kp.publicKey, absent.kp.publicKey], [LAMPORTS_PER_SOL, 3 * LAMPORTS_PER_SOL]);
      await claim(claimer.kp, claimer.skrAta, claimer.oreAta, roundId);

      const release = () =>
        program.methods
          .releaseJackpot(new BN(roundId))
          .accountsStrict({ config, jackpot: jackpotPda(roundId), oreBoard: oreBoardPda() })
          .rpc();

      // One round short of the delay: still claimable, so still reserved.
      await setBoard(roundId + RELEASE_AFTER_ROUNDS - 1);
      try {
        await release();
        expect.fail('a jackpot should stay reserved until the delay has passed');
      } catch (e) {
        expect(String(e)).to.match(/ReleaseTooEarly/);
      }

      const jp = await acc.jackpot.fetch(jackpotPda(roundId));
      const unpaidSkr = BigInt(jp.skrSnapshot.toString()) - BigInt(jp.skrPaid.toString());
      const unpaidOre = BigInt(jp.oreSnapshot.toString()) - BigInt(jp.orePaid.toString());
      expect(unpaidSkr > 0n).to.equal(true);
      const before = await reserved();
      const poolBefore = await balance(motherlode);

      await setBoard(roundId + RELEASE_AFTER_ROUNDS);
      await release();
      const after = await reserved();
      expect(after.skr).to.equal(before.skr - unpaidSkr);
      expect(after.ore).to.equal(before.ore - unpaidOre);
      expect(await balance(motherlode)).to.equal(poolBefore); // bookkeeping only, no tokens move
      expect((await acc.jackpot.fetch(jackpotPda(roundId))).released).to.equal(true);

      try {
        await release();
        expect.fail('a jackpot should release once');
      } catch (e) {
        expect(String(e)).to.match(/AlreadyReleased/);
      }
      expect((await reserved()).skr).to.equal(after.skr);

      // The winner who never showed up can no longer claim what was released.
      try {
        await claim(absent.kp, absent.skrAta, absent.oreAta, roundId);
        expect.fail('a released jackpot should not pay');
      } catch (e) {
        expect(String(e)).to.match(/ClaimWindowClosed/);
      }
    });
  });

  describe('staking boosts, but only from before the round', () => {
    const stake = (owner: Keypair, ata: PublicKey, raw: bigint) =>
      program.methods
        .stakeSkr(new BN(raw.toString()))
        .accountsStrict({
          owner: owner.publicKey,
          config,
          player: playerPda(owner.publicKey),
          skrMint,
          userAta: ata,
          vault,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([owner])
        .rpc();

    it('applies the boost when the stake predates the round', async () => {
      const p = await fundedPlayer();
      await stake(p.kp, p.skrAta, whole(5_000, SKR_DECIMALS));

      const slot = await conn.getSlot();
      const roundId = 3_000;
      const deployed = zeros25();
      deployed[6] = LAMPORTS_PER_SOL;
      await setBoard(roundId + 1);
      // A round that closed well after the stake went in.
      await setRound({ id: roundId, deployed, winningSquare: 6, endSlot: slot + 100_000 });
      const mine = zeros25();
      mine[6] = LAMPORTS_PER_SOL;
      await setMiner({ authority: p.kp.publicKey, roundId, deployed: mine });

      await recordRound(p.kp.publicKey, roundId);
      // 250 at the 1.25x tier.
      expect((await acc.player.fetch(playerPda(p.kp.publicKey))).points.toNumber()).to.equal(312);
    });

    it('ignores a stake that only arrived after the round ended', async () => {
      const p = await fundedPlayer();
      await stake(p.kp, p.skrAta, whole(50_000, SKR_DECIMALS));

      const roundId = 3_010;
      const deployed = zeros25();
      deployed[6] = LAMPORTS_PER_SOL;
      await setBoard(roundId + 1);
      // This round closed at slot 10, long before the stake existed.
      await setRound({ id: roundId, deployed, winningSquare: 6, endSlot: 10 });
      const mine = zeros25();
      mine[6] = LAMPORTS_PER_SOL;
      await setMiner({ authority: p.kp.publicKey, roundId, deployed: mine });

      await recordRound(p.kp.publicKey, roundId);
      // Unboosted: the same tokens cannot be walked from wallet to wallet.
      expect((await acc.player.fetch(playerPda(p.kp.publicKey))).points.toNumber()).to.equal(250);
    });

    it('emits Unstaked with the amount taken out and what stays staked', async () => {
      const p = await fundedPlayer();
      await stake(p.kp, p.skrAta, whole(300, SKR_DECIMALS));
      const sig = await program.methods
        .unstakeSkr(new BN(whole(100, SKR_DECIMALS).toString()))
        .accountsStrict({
          owner: p.kp.publicKey,
          config,
          player: playerPda(p.kp.publicKey),
          skrMint,
          userAta: p.skrAta,
          vault,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .signers([p.kp])
        .rpc();
      const ev = (await eventsOf(sig)).find((e) => e.name === 'unstaked')!;
      expect(ev.data.amount.toString()).to.equal(whole(100, SKR_DECIMALS).toString());
      expect(ev.data.total.toString()).to.equal(whole(200, SKR_DECIMALS).toString());
    });

    it('boosts a stake made one slot before the round closed, not one made at the close', async () => {
      const p = await fundedPlayer();
      await stake(p.kp, p.skrAta, whole(5_000, SKR_DECIMALS));
      const stakeSlot = (await acc.player.fetch(playerPda(p.kp.publicKey))).stakeSlot.toNumber();
      const deployed = zeros25();
      deployed[6] = LAMPORTS_PER_SOL;
      const mine = zeros25();
      mine[6] = LAMPORTS_PER_SOL;

      // Closed in the very slot the stake landed: the rule is strictly "before".
      const atClose = 3_020;
      await setBoard(atClose + 1);
      await setRound({ id: atClose, deployed, winningSquare: 6, endSlot: stakeSlot });
      await setMiner({ authority: p.kp.publicKey, roundId: atClose, deployed: mine });
      await recordRound(p.kp.publicKey, atClose);
      expect((await acc.player.fetch(playerPda(p.kp.publicKey))).points.toNumber()).to.equal(250);

      // Closed one slot later, so the stake came one slot before the close.
      const after = 3_030;
      await setBoard(after + 1);
      await setRound({ id: after, deployed, winningSquare: 6, endSlot: stakeSlot + 1 });
      await setMiner({ authority: p.kp.publicKey, roundId: after, deployed: mine });
      await recordRound(p.kp.publicKey, after);
      expect((await acc.player.fetch(playerPda(p.kp.publicKey))).points.toNumber()).to.equal(250 + 312);
    });
  });

  describe('accounts that are not ORE\'s', () => {
    it('rejects a round account owned by something else', async () => {
      const p = await fundedPlayer();
      const roundId = 4_000;
      await setBoard(roundId + 1);
      const mine = zeros25();
      mine[0] = LAMPORTS_PER_SOL;
      await setMiner({ authority: p.kp.publicKey, roundId, deployed: mine });

      try {
        await program.methods
          .recordOreRound(new BN(roundId))
          .accountsStrict({
            cranker: admin.publicKey,
            config,
            player: playerPda(p.kp.publicKey),
            oreBoard: oreBoardPda(),
            // A real account, but Gali's own rather than ORE's.
            oreRound: config,
            oreMiner: oreMinerPda(p.kp.publicKey),
          })
          .rpc();
        expect.fail('a non-ORE account should never be decoded');
      } catch (e) {
        expect(String(e)).to.match(/BadOreAccount/);
      }
    });

    it('rejects being credited from another wallet\'s miner account', async () => {
      const a = await fundedPlayer();
      const b = await fundedPlayer();
      const roundId = 4_010;
      const deployed = zeros25();
      deployed[0] = LAMPORTS_PER_SOL;
      await setBoard(roundId + 1);
      await setRound({ id: roundId, deployed, winningSquare: 0, endSlot: 10 });
      const mine = zeros25();
      mine[0] = LAMPORTS_PER_SOL;
      await setMiner({ authority: b.kp.publicKey, roundId, deployed: mine });

      try {
        await program.methods
          .recordOreRound(new BN(roundId))
          .accountsStrict({
            cranker: admin.publicKey,
            config,
            player: playerPda(a.kp.publicKey),
            oreBoard: oreBoardPda(),
            oreRound: oreRoundPda(roundId),
            oreMiner: oreMinerPda(b.kp.publicKey), // someone else's position
          })
          .rpc();
        expect.fail('one player should not be creditable from another\'s position');
      } catch (e) {
        expect(String(e)).to.match(/BadOreAccount|ConstraintSeeds/);
      }
    });
  });
});
