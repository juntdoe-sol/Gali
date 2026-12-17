//! Gali: a mining game for Solana Seeker, played on ORE's board.
//!
//! Gali does not run a round. ORE does, on mainnet, in 200-slot rounds that start
//! on their first deploy. Players deploy into ORE's board, get their SOL back less
//! ORE's fees, mine $ORE when their square wins, and claim from ORE's own program. Gali never sits
//! between a player and that position, never custodies it, and takes no cut of it.
//!
//! What this program is, then, is the game around that:
//!
//! * `record_ore_round` reads ORE's finished Round and the player's Miner account
//!   and awards points, wins, day streaks and XP from them. Permissionless, like
//!   ORE's own checkpoint, so a player who closes the app still gets credited, and
//!   a no-op on a round already recorded.
//! * `claim_jackpot` pays Gali's SKR pool when ORE's motherlode hits, to the
//!   same winners, split by the same share of the winning square ORE used for the
//!   ORE. The first claim snapshots the part of each pool no other jackpot has
//!   already promised, and reserves it, so late claimers are not short-changed by
//!   a pool that grew while they waited or by a second hit claiming the same tokens.
//!   `release_jackpot` returns what nobody claimed to the pool once the claim
//!   window has long closed.
//! * Gear (`buy_gear`, `buy_gear_ore`): cosmetics bought with SKR or ORE. Sales
//!   feed the Motherlode Pool and the treasury, so players fund the jackpot they
//!   are chasing.
//! * Staking (`stake_skr`, `stake_ore`): boosts the points a recorded round awards.
//!   The better of the two boosts applies rather than both.
//! * Admin: `update_config` (with hard caps), `set_paused`, `withdraw_treasury`
//!   (treasury tokens only; the pools and staked balances cannot be withdrawn), and
//!   a two-step authority hand-over.
//!
//! Gali mints nothing. Every SKR and ORE it pays out was bought in by a player or
//! funded by someone, and both pool balances are on-chain for anyone to read.
//!
//! Reading ORE: their program is built with Steel, so there is no IDL and no
//! generated client. `ore.rs` decodes their accounts at offsets confirmed against
//! live mainnet accounts, and refuses anything with the wrong owner, length or
//! derivation rather than decoding whatever sits at that address. `scripts/ore-probe.ts`
//! re-runs that check; run it after ORE redeploys.

use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};

pub mod ore;

declare_id!("GALiFdQmBbj9NJFHSs89JSQYoUjMJk4E22YnJWedNF34");

pub const BLOCKS: u32 = 25;
pub const SECONDS_PER_DAY: i64 = 86_400;
pub const BPS: u64 = 10_000;
pub const MAX_SESSION_SECS: i64 = 7 * SECONDS_PER_DAY;
pub const MAX_SESSION_FUND: u64 = 1_000_000_000; // 1 SOL
pub const MAX_GEAR: usize = 32;
/// How many ORE rounds after a motherlode round its unclaimed jackpot stays
/// reserved. ORE closes a round account about a day (~1,440 rounds) after it ends,
/// so nobody can still claim this long after; `release_jackpot` then hands the
/// unpaid remainder back to the pool, and claims for that round are refused.
pub const RELEASE_AFTER_ROUNDS: u64 = 10_000;
/// The most `set_token_prices` may move either rate in one call: 50%, up or down.
pub const MAX_PRICE_MOVE_BPS: u64 = 5_000;

fn check_config(cfg: &Config) -> Result<()> {
    require!(cfg.gear_prices_usd.len() <= MAX_GEAR, GaliError::BadConfig);
    require!(cfg.motherlode_pool_bps as u64 <= BPS, GaliError::BadConfig);
    require!(cfg.ore_motherlode_bps as u64 <= BPS, GaliError::BadConfig);
    require!(
        cfg.boost_tier2 == 0 || cfg.boost_tier2 >= cfg.boost_tier1,
        GaliError::BadConfig
    );
    require!(
        cfg.ore_boost_tier2 == 0 || cfg.ore_boost_tier2 >= cfg.ore_boost_tier1,
        GaliError::BadConfig
    );
    // A rate that never goes stale lets a forgotten price sell gear for pennies.
    require!(cfg.price_max_age_secs > 0, GaliError::BadConfig);
    Ok(())
}

/// `amount * num / den` in u128, floored. `den` must be non-zero and `num <= den`
/// for the result to fit, which every caller guarantees.
fn mul_div(amount: u64, num: u64, den: u64) -> u64 {
    if den == 0 {
        return 0;
    }
    let v = (amount as u128 * num as u128) / den as u128;
    u64::try_from(v).unwrap_or(u64::MAX)
}

/// Refuses a rate that moves more than `MAX_PRICE_MOVE_BPS` from the current one.
fn check_price_move(old: u64, new: u64) -> Result<()> {
    let (old, new) = (old as u128, new as u128);
    let bps = BPS as u128;
    let move_bps = MAX_PRICE_MOVE_BPS as u128;
    require!(
        new * bps <= old * (bps + move_bps) && new * bps >= old * (bps - move_bps),
        GaliError::PriceMoveTooLarge
    );
    Ok(())
}

/// Raw token units for a price in millionths of a dollar.
///
/// `rate_micro` is what one whole token costs, in the same millionths, so the
/// decimals cancel out into the token's own smallest unit. Neither SKR nor ORE has
/// a Pyth feed, so the rate is set by the admin and the app shows a live Jupiter
/// quote beside it for anyone who wants to check the two against each other.
fn token_units(usd_micro: u64, rate_micro: u64, decimals: u8) -> Result<u64> {
    require!(rate_micro > 0, GaliError::PriceUnset);
    let scale = 10u128
        .checked_pow(decimals as u32)
        .ok_or(GaliError::BadConfig)?;
    let units = (usd_micro as u128)
        .checked_mul(scale)
        .ok_or(GaliError::BadAmount)?
        / rate_micro as u128;
    u64::try_from(units).map_err(|_| GaliError::BadAmount.into())
}

/// Refuses a sale priced off a rate nobody has touched in too long.
fn fresh_prices(cfg: &Config) -> Result<()> {
    let age = Clock::get()?
        .unix_timestamp
        .saturating_sub(cfg.price_updated_at);
    require!(age <= cfg.price_max_age_secs as i64, GaliError::PriceStale);
    Ok(())
}

#[program]
pub mod gali {
    use super::*;

    pub fn init_config(ctx: Context<InitConfig>, args: ConfigArgs) -> Result<()> {
        require!(args.gear_prices_usd.len() <= MAX_GEAR, GaliError::BadConfig);
        require!(
            args.skr_price_micro > 0 && args.ore_price_micro > 0,
            GaliError::BadAmount
        );
        let c = &mut ctx.accounts.config;
        c.authority = ctx.accounts.authority.key();
        c.skr_mint = ctx.accounts.skr_mint.key();
        c.ore_mint = ctx.accounts.ore_mint.key();
        c.base_points = args.base_points;
        c.motherlode_points = args.motherlode_points;
        c.boost_tier1 = args.boost_tier1;
        c.boost_tier2 = args.boost_tier2;
        c.ore_boost_tier1 = args.ore_boost_tier1;
        c.ore_boost_tier2 = args.ore_boost_tier2;
        c.gear_prices_usd = args.gear_prices_usd;
        c.skr_price_micro = args.skr_price_micro;
        c.ore_price_micro = args.ore_price_micro;
        c.price_updated_at = Clock::get()?.unix_timestamp;
        c.price_max_age_secs = args.price_max_age_secs;
        c.motherlode_pool_bps = args.motherlode_pool_bps;
        c.ore_motherlode_bps = args.ore_motherlode_bps;
        c.paused = false;
        c.pending_authority = Pubkey::default();
        c.skr_reserved = 0;
        c.ore_reserved = 0;
        c.bump = ctx.bumps.config;
        check_config(c)
    }

    /// Set what one whole SKR and one whole ORE cost, in millionths of a dollar.
    ///
    /// Gear is priced in dollars, so this is the only thing that decides how many
    /// tokens an item costs. It is admin-only and stamped with the time, and
    /// `price_max_age_secs` is what stops a forgotten rate from selling a $270 item
    /// for pennies after the token moves.
    ///
    /// Each rate may move at most 50% up or down per call, so a fat-fingered or
    /// compromised update cannot reprice the shop by orders of magnitude in one
    /// transaction. Buyers are protected separately by `max_price` on each buy.
    pub fn set_token_prices(
        ctx: Context<AdminConfig>,
        skr_price_micro: u64,
        ore_price_micro: u64,
    ) -> Result<()> {
        require!(
            skr_price_micro > 0 && ore_price_micro > 0,
            GaliError::BadAmount
        );
        let c = &mut ctx.accounts.config;
        check_price_move(c.skr_price_micro, skr_price_micro)?;
        check_price_move(c.ore_price_micro, ore_price_micro)?;
        c.skr_price_micro = skr_price_micro;
        c.ore_price_micro = ore_price_micro;
        c.price_updated_at = Clock::get()?.unix_timestamp;
        emit!(TokenPricesSet {
            skr_price_micro,
            ore_price_micro,
            at: c.price_updated_at,
        });
        Ok(())
    }

    /* ---------------- admin ---------------- */

    /// Change game settings. Only fields that are `Some` change. The SKR and ORE mints are fixed.
    pub fn update_config(ctx: Context<AdminConfig>, u: ConfigUpdate) -> Result<()> {
        let c = &mut ctx.accounts.config;
        let new = u.clone();
        // The previous value of every field this call changes, so an indexer can tell what moved.
        let mut old = ConfigUpdate::default();
        if let Some(v) = u.base_points {
            old.base_points = Some(c.base_points);
            c.base_points = v;
        }
        if let Some(v) = u.motherlode_points {
            old.motherlode_points = Some(c.motherlode_points);
            c.motherlode_points = v;
        }
        if let Some(v) = u.boost_tier1 {
            old.boost_tier1 = Some(c.boost_tier1);
            c.boost_tier1 = v;
        }
        if let Some(v) = u.boost_tier2 {
            old.boost_tier2 = Some(c.boost_tier2);
            c.boost_tier2 = v;
        }
        if let Some(v) = u.ore_boost_tier1 {
            old.ore_boost_tier1 = Some(c.ore_boost_tier1);
            c.ore_boost_tier1 = v;
        }
        if let Some(v) = u.ore_boost_tier2 {
            old.ore_boost_tier2 = Some(c.ore_boost_tier2);
            c.ore_boost_tier2 = v;
        }
        if let Some(v) = u.gear_prices_usd {
            require!(v.len() <= MAX_GEAR, GaliError::BadConfig);
            old.gear_prices_usd = Some(std::mem::replace(&mut c.gear_prices_usd, v));
        }
        if let Some(v) = u.price_max_age_secs {
            old.price_max_age_secs = Some(c.price_max_age_secs);
            c.price_max_age_secs = v;
        }
        if let Some(v) = u.motherlode_pool_bps {
            old.motherlode_pool_bps = Some(c.motherlode_pool_bps);
            c.motherlode_pool_bps = v;
        }
        if let Some(v) = u.ore_motherlode_bps {
            old.ore_motherlode_bps = Some(c.ore_motherlode_bps);
            c.ore_motherlode_bps = v;
        }
        check_config(c)?;
        emit!(ConfigUpdated {
            authority: c.authority,
            old,
            new,
        });
        Ok(())
    }

    /// Stop (or restart) gear sales, round recording and jackpot claims. Staking and unstaking always work.
    pub fn set_paused(ctx: Context<AdminConfig>, paused: bool) -> Result<()> {
        ctx.accounts.config.paused = paused;
        emit!(PausedSet { paused });
        Ok(())
    }

    /// Name the key allowed to send jackpot claims (Gali's server). Replacing it takes effect at once.
    pub fn set_attester(ctx: Context<SetAttester>, attester: Pubkey) -> Result<()> {
        let a = &mut ctx.accounts.attester;
        a.key = attester;
        a.bump = ctx.bumps.attester;
        Ok(())
    }

    /// Top up the $ORE pool. Anyone may: the team, ORE themselves, a sponsor, a player.
    /// The pool has no withdraw path, so what goes in can only leave as a payout.
    pub fn fund_ore(ctx: Context<FundOre>, amount: u64) -> Result<()> {
        require!(amount > 0, GaliError::BadAmount);
        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.funder_ata.to_account_info(),
                    mint: ctx.accounts.ore_mint.to_account_info(),
                    to: ctx.accounts.ore_motherlode.to_account_info(),
                    authority: ctx.accounts.funder.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.ore_mint.decimals,
        )?;
        emit!(OreFunded {
            funder: ctx.accounts.funder.key(),
            amount,
            to_motherlode: true,
        });
        Ok(())
    }

    /// The authority's share of ORE gear sales. The pools have no withdraw path, same as SKR.
    pub fn withdraw_treasury_ore(ctx: Context<WithdrawTreasuryOre>, amount: u64) -> Result<()> {
        require!(
            amount > 0 && amount <= ctx.accounts.ore_treasury.amount,
            GaliError::BadAmount
        );
        let bump = ctx.accounts.config.bump;
        let signer: &[&[&[u8]]] = &[&[b"config", &[bump]]];
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.ore_treasury.to_account_info(),
                    mint: ctx.accounts.ore_mint.to_account_info(),
                    to: ctx.accounts.destination.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                signer,
            ),
            amount,
            ctx.accounts.ore_mint.decimals,
        )?;
        emit!(TreasuryWithdrawn {
            to: ctx.accounts.destination.key(),
            amount
        });
        Ok(())
    }

    /// Move SKR from the treasury (the protocol's cut of gear sales) to any SKR account.
    pub fn withdraw_treasury(ctx: Context<WithdrawTreasury>, amount: u64) -> Result<()> {
        require!(
            amount > 0 && amount <= ctx.accounts.treasury.amount,
            GaliError::BadAmount
        );
        let bump = ctx.accounts.config.bump;
        let signer: &[&[&[u8]]] = &[&[b"config", &[bump]]];
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.treasury.to_account_info(),
                    mint: ctx.accounts.skr_mint.to_account_info(),
                    to: ctx.accounts.destination.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                signer,
            ),
            amount,
            ctx.accounts.skr_mint.decimals,
        )?;
        emit!(TreasuryWithdrawn {
            to: ctx.accounts.destination.key(),
            amount
        });
        Ok(())
    }

    /// Step 1 of handing over admin (and the SOL fee stream): name the new authority.
    /// Pass the default (all-zero) key to cancel.
    pub fn propose_authority(ctx: Context<AdminConfig>, new_authority: Pubkey) -> Result<()> {
        ctx.accounts.config.pending_authority = new_authority;
        emit!(AuthorityProposed {
            current: ctx.accounts.config.authority,
            proposed: new_authority
        });
        Ok(())
    }

    /// Step 2: the proposed authority signs to take over.
    pub fn accept_authority(ctx: Context<AcceptAuthority>) -> Result<()> {
        let c = &mut ctx.accounts.config;
        let new = ctx.accounts.new_authority.key();
        require!(
            c.pending_authority != Pubkey::default() && c.pending_authority == new,
            GaliError::NotAuthorised
        );
        let old = c.authority;
        c.authority = new;
        c.pending_authority = Pubkey::default();
        emit!(AuthorityChanged { old, new });
        Ok(())
    }

    pub fn init_player(ctx: Context<InitPlayer>) -> Result<()> {
        let p = &mut ctx.accounts.player;
        p.owner = ctx.accounts.owner.key();
        p.gear_mask = 1; // starter pickaxe
        p.bump = ctx.bumps.player;
        Ok(())
    }

    /// Authorise a device-held session key to deploy SOL (and pay rent) for this player,
    /// so the phone doesn't ask the wallet to sign every round. Optionally funds it with SOL to deploy.
    pub fn set_session(
        ctx: Context<SetSession>,
        session: Pubkey,
        expires_at: i64,
        fund_lamports: u64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(expires_at > now, GaliError::BadSession);
        require!(expires_at <= now + MAX_SESSION_SECS, GaliError::BadSession);
        let p = &mut ctx.accounts.player;
        p.session = session;
        p.session_expires = expires_at;
        if fund_lamports > 0 {
            require!(fund_lamports <= MAX_SESSION_FUND, GaliError::BadAmount);
            require_keys_eq!(ctx.accounts.session.key(), session, GaliError::BadSession);
            anchor_lang::system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    anchor_lang::system_program::Transfer {
                        from: ctx.accounts.owner.to_account_info(),
                        to: ctx.accounts.session.to_account_info(),
                    },
                ),
                fund_lamports,
            )?;
        }
        emit!(SessionSet {
            owner: p.owner,
            session,
            expires_at
        });
        Ok(())
    }

    /// Credit a player for a round they played on ORE's board.
    ///
    /// Gali does not run the round any more, so this is how the game layer learns
    /// what happened: it reads ORE's own Round and Miner accounts and awards points,
    /// wins, streaks and XP from them. Nothing here can be asserted by the caller.
    /// Every number comes out of accounts owned by ORE's program.
    ///
    /// Permissionless on purpose. Anyone may crank it for anyone, the same way ORE
    /// lets anyone checkpoint a miner, so a player who closes the app still gets
    /// their points. It pays no crank fee, because it moves no value: the SKR
    /// motherlode bonus is claimed separately by the player who earned it.
    ///
    /// Call it after ORE has checkpointed the miner and before they deploy again,
    /// which is the window in which ORE's miner account still holds that round.
    /// Rounds are recorded in order: once round N is in, any round before N is
    /// refused with `OreRoundAlreadyRecorded`, so a round missed before the next
    /// deploy is forfeit. That is the price of one `last_ore_round` per player
    /// instead of a receipt account per round.
    pub fn record_ore_round(ctx: Context<RecordOreRound>, round_id: u64) -> Result<()> {
        let cfg = &ctx.accounts.config;
        require!(!cfg.paused, GaliError::Paused);

        // Refuse the live round: its result is not fixed until ORE moves on.
        let current = ore::board_round_id(&ctx.accounts.ore_board)?;
        require!(round_id < current, GaliError::OreRoundStillLive);

        let player_key = ctx.accounts.player.owner;
        let round = ore::OreRound::load(&ctx.accounts.ore_round, round_id)?;
        let miner = ore::OreMiner::load(&ctx.accounts.ore_miner, &player_key, round_id)?;

        let p = &mut ctx.accounts.player;
        require!(round_id > p.last_ore_round, GaliError::OreRoundAlreadyRecorded);

        let covered = miner.deployed.iter().filter(|v| **v > 0).count() as u64;
        require!(covered > 0, GaliError::NothingToClaim);
        // A refunded round (ORE's all-0xFF entropy) has no winning square: it is
        // recorded as played, and wins nothing.
        let won = match round.winning_square {
            Some(sq) => miner.deployed[sq] > 0,
            None => false,
        };

        // A boost has to predate the round it boosts. Without this, the same tokens
        // could be staked after a round finished, used to inflate its points, then
        // unstaked and handed to the next wallet to do it again.
        let boost = if p.stake_slot < round.end_slot() {
            boost_bps(cfg, p.staked_skr, p.staked_ore)
        } else {
            BPS as u16
        };
        let points = if won {
            let mut base = cfg.base_points.saturating_mul(BLOCKS as u64) / covered.max(1);
            if round.motherlode > 0 {
                base = base.saturating_add(cfg.motherlode_points);
            }
            base.saturating_mul(boost as u64) / BPS
        } else {
            0
        };

        // Day streak, on the chain's clock rather than the device's.
        let day = (Clock::get()?.unix_timestamp / 86_400) as u32;
        if day != p.day {
            p.streak = if day == p.day.saturating_add(1) {
                p.streak.saturating_add(1)
            } else {
                1
            };
            p.day = day;
        }

        p.last_ore_round = round_id;
        p.rounds = p.rounds.saturating_add(1);
        p.sol_deployed = p.sol_deployed.saturating_add(miner.total_deployed());
        if won {
            p.points = p.points.saturating_add(points);
            p.wins = p.wins.saturating_add(1);
            p.xp = p.xp.saturating_add(50);
        }

        emit!(OreRoundRecorded {
            owner: player_key,
            round_id,
            // u8::MAX when ORE refunded the round and no square won.
            winning_square: round.winning_square.map(|sq| sq as u8).unwrap_or(u8::MAX),
            won,
            split: round.split,
            motherlode: round.motherlode > 0,
            covered: covered as u8,
            points,
        });
        Ok(())
    }

    /// Pay one Gali player their share of round `round_id`'s jackpot.
    ///
    /// Only Gali's attester (its server key, set with `set_attester`) may send it. It does so only
    /// for wallets whose deploy in that round went through Gali (paid Gali's fee in the same
    /// transaction, or ran on an automation set up in Gali), with `stake` = the lamports that
    /// wallet had on the winning square and `gali_total` = all such Gali stakes on that square.
    /// The jackpot is split among Gali players only: each gets `stake / gali_total` of it.
    ///
    /// Checked here against ORE's own round: it must be over, have paid ORE's motherlode, and
    /// `stake <= gali_total <= SOL on the winning square`. `gali_total` is fixed by the round's
    /// first claim, every later one must match, and each wallet can be paid once per round.
    pub fn claim_jackpot(ctx: Context<ClaimJackpot>, round_id: u64, stake: u64, gali_total: u64) -> Result<()> {
        require!(!ctx.accounts.config.paused, GaliError::Paused);

        let current = ore::board_round_id(&ctx.accounts.ore_board)?;
        require!(round_id < current, GaliError::OreRoundStillLive);
        // Once the release delay has passed the remainder may be (or have been)
        // handed back to the pool, so the claim window is closed for good.
        require!(
            current < round_id.saturating_add(RELEASE_AFTER_ROUNDS),
            GaliError::ClaimWindowClosed
        );

        let owner = ctx.accounts.owner.key();
        require!(stake > 0 && stake <= gali_total, GaliError::BadStake);
        // ORE's round is checked by the round's first claim, which fixes the total. ORE closes
        // its round account about a day later, so later claims rely on what that one checked.
        if !ctx.accounts.jackpot.snapshotted {
            let round = ore::OreRound::load(&ctx.accounts.ore_round, round_id)?;
            // Only rounds where ORE's own motherlode paid out carry a Gali jackpot.
            require!(round.motherlode > 0, GaliError::NothingToClaim);
            let square = round.winning_square.ok_or(GaliError::NothingToClaim)?;
            require!(gali_total <= round.deployed[square], GaliError::BadStake);
        }

        {
            let r = &mut ctx.accounts.receipt;
            r.round_id = round_id;
            r.owner = owner;
            r.stake = stake;
            r.bump = ctx.bumps.receipt;
        }

        let skr_pool = ctx.accounts.motherlode.amount;
        let ore_pool = ctx.accounts.ore_motherlode.amount;
        let cfg = &mut ctx.accounts.config;
        let jackpot = &mut ctx.accounts.jackpot;
        if !jackpot.snapshotted {
            // Snapshot only what no earlier jackpot has already promised, and promise
            // it to this one. Two hits close together then split the pool between
            // them instead of both being paid out of the same tokens.
            jackpot.snapshotted = true;
            jackpot.bump = ctx.bumps.jackpot;
            jackpot.round_id = round_id;
            jackpot.skr_snapshot = skr_pool.saturating_sub(cfg.skr_reserved);
            jackpot.ore_snapshot = ore_pool.saturating_sub(cfg.ore_reserved);
            cfg.skr_reserved = cfg.skr_reserved.saturating_add(jackpot.skr_snapshot);
            cfg.ore_reserved = cfg.ore_reserved.saturating_add(jackpot.ore_snapshot);
            jackpot.gali_total = gali_total;
        }
        require!(jackpot.round_id == round_id, GaliError::WrongRound);
        // every claim of a round splits the same whole, or the shares could add up past it
        require!(jackpot.gali_total == gali_total, GaliError::BadStake);
        // and the stakes paid can never add up past that whole
        let claimed = jackpot.stake_claimed.saturating_add(stake);
        require!(claimed <= gali_total, GaliError::BadStake);
        jackpot.stake_claimed = claimed;
        require!(!jackpot.released, GaliError::ClaimWindowClosed);

        // The exact fraction stake / square_total of each snapshot, floored. Floors
        // across every miner on the square sum to at most the snapshot; the clamps
        // to what is left of it, to the reservation and to the pool make that hold
        // even against a malformed account, so reserved can never underflow and no
        // payout can exceed the pool.
        let share = |snapshot: u64, paid: u64, reserved: u64, pool: u64| -> u64 {
            mul_div(snapshot, stake, gali_total)
                .min(snapshot.saturating_sub(paid))
                .min(reserved)
                .min(pool)
        };
        let skr = share(jackpot.skr_snapshot, jackpot.skr_paid, cfg.skr_reserved, skr_pool);
        let ore_amount = share(jackpot.ore_snapshot, jackpot.ore_paid, cfg.ore_reserved, ore_pool);
        require!(skr > 0 || ore_amount > 0, GaliError::NothingToClaim);
        jackpot.skr_paid += skr;
        jackpot.ore_paid += ore_amount;
        cfg.skr_reserved -= skr;
        cfg.ore_reserved -= ore_amount;

        let bump = ctx.accounts.config.bump;
        let cfg_signer: &[&[&[u8]]] = &[&[b"config", &[bump]]];
        for (amount, from, mint, to, decimals) in [
            (
                skr,
                ctx.accounts.motherlode.to_account_info(),
                ctx.accounts.skr_mint.to_account_info(),
                ctx.accounts.owner_skr.to_account_info(),
                ctx.accounts.skr_mint.decimals,
            ),
            (
                ore_amount,
                ctx.accounts.ore_motherlode.to_account_info(),
                ctx.accounts.ore_mint.to_account_info(),
                ctx.accounts.owner_ore.to_account_info(),
                ctx.accounts.ore_mint.decimals,
            ),
        ] {
            if amount == 0 {
                continue;
            }
            token_interface::transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    TransferChecked {
                        from,
                        mint,
                        to,
                        authority: ctx.accounts.config.to_account_info(),
                    },
                    cfg_signer,
                ),
                amount,
                decimals,
            )?;
        }

        emit!(JackpotClaimed {
            owner,
            round_id,
            stake,
            square_total: gali_total,
            skr,
            ore: ore_amount,
        });
        Ok(())
    }

    /// Hand a jackpot's unclaimed remainder back to the pools.
    ///
    /// Permissionless: once ORE's board is `RELEASE_AFTER_ROUNDS` past `round_id`,
    /// nobody can claim that round any more, so what its winners left unclaimed
    /// (including rounding dust) stops being reserved and is available to the next
    /// hit. Moves no tokens, since the reservation is only bookkeeping on top of
    /// the pool balance. Runs once per jackpot.
    pub fn release_jackpot(ctx: Context<ReleaseJackpot>, round_id: u64) -> Result<()> {
        let current = ore::board_round_id(&ctx.accounts.ore_board)?;
        require!(
            current >= round_id.saturating_add(RELEASE_AFTER_ROUNDS),
            GaliError::ReleaseTooEarly
        );
        let cfg = &mut ctx.accounts.config;
        let jackpot = &mut ctx.accounts.jackpot;
        require!(jackpot.round_id == round_id, GaliError::WrongRound);
        require!(!jackpot.released, GaliError::AlreadyReleased);
        jackpot.released = true;

        let skr = jackpot
            .skr_snapshot
            .saturating_sub(jackpot.skr_paid)
            .min(cfg.skr_reserved);
        let ore_amount = jackpot
            .ore_snapshot
            .saturating_sub(jackpot.ore_paid)
            .min(cfg.ore_reserved);
        cfg.skr_reserved -= skr;
        cfg.ore_reserved -= ore_amount;

        emit!(JackpotReleased {
            round_id,
            skr,
            ore: ore_amount,
        });
        Ok(())
    }

    /// Anyone (team, sponsors, partners) can add SKR to the Motherlode Pool.
    pub fn fund_motherlode(ctx: Context<FundMotherlode>, amount: u64) -> Result<()> {
        require!(amount > 0, GaliError::BadAmount);
        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.funder_ata.to_account_info(),
                    mint: ctx.accounts.skr_mint.to_account_info(),
                    to: ctx.accounts.motherlode.to_account_info(),
                    authority: ctx.accounts.funder.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.skr_mint.decimals,
        )?;
        emit!(MotherlodeFunded {
            funder: ctx.accounts.funder.key(),
            amount
        });
        Ok(())
    }

    /// Buy a gear item with $ORE instead of SKR. Same items, same USD prices, same
    /// one-per-player rule. `ore_motherlode_bps` of the ORE goes to Gali's ORE jackpot
    /// pool and the rest to the treasury, so ORE spent on cosmetics comes back to winners.
    ///
    /// `max_price` is the most raw ORE the buyer accepts. A rate change landing
    /// between the buyer seeing a price and their transaction executing makes the
    /// sale fail with `PriceAboveMax` instead of charging more.
    pub fn buy_gear_ore(ctx: Context<BuyGearOre>, item: u8, max_price: u64) -> Result<()> {
        let cfg = &ctx.accounts.config;
        require!(!cfg.paused, GaliError::Paused);
        require!((item as usize) < MAX_GEAR, GaliError::UnknownItem);
        fresh_prices(cfg)?;
        let usd = *cfg
            .gear_prices_usd
            .get(item as usize)
            .ok_or(GaliError::UnknownItem)?;
        require!(usd > 0, GaliError::UnknownItem);
        let decimals = ctx.accounts.ore_mint.decimals;
        let price = token_units(usd, cfg.ore_price_micro, decimals)?;
        require!(price > 0, GaliError::BadAmount);
        require!(price <= max_price, GaliError::PriceAboveMax);

        let p = &mut ctx.accounts.player;
        require!(p.gear_mask & (1u32 << item) == 0, GaliError::AlreadyOwned);

        let to_motherlode = mul_div(price, cfg.ore_motherlode_bps as u64, BPS);
        let to_treasury = price - to_motherlode;
        for (amount, dest) in [
            (to_motherlode, ctx.accounts.ore_motherlode.to_account_info()),
            (to_treasury, ctx.accounts.ore_treasury.to_account_info()),
        ] {
            if amount == 0 {
                continue;
            }
            token_interface::transfer_checked(
                CpiContext::new(
                    ctx.accounts.token_program.to_account_info(),
                    TransferChecked {
                        from: ctx.accounts.user_ata.to_account_info(),
                        mint: ctx.accounts.ore_mint.to_account_info(),
                        to: dest,
                        authority: ctx.accounts.owner.to_account_info(),
                    },
                ),
                amount,
                decimals,
            )?;
        }
        p.gear_mask |= 1u32 << item;
        emit!(GearBoughtOre {
            owner: p.owner,
            item,
            price
        });
        Ok(())
    }

    /// Stake $ORE in the Gali vault for a points boost. The better of the SKR and ORE
    /// boosts applies, so staking both does not stack.
    pub fn stake_ore(ctx: Context<StakeOre>, amount: u64) -> Result<()> {
        require!(amount > 0, GaliError::BadAmount);
        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.user_ata.to_account_info(),
                    mint: ctx.accounts.ore_mint.to_account_info(),
                    to: ctx.accounts.ore_vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.ore_mint.decimals,
        )?;
        let p = &mut ctx.accounts.player;
        p.staked_ore = p
            .staked_ore
            .checked_add(amount)
            .ok_or(GaliError::BadAmount)?;
        p.stake_slot = Clock::get()?.slot;
        emit!(StakedOre {
            owner: p.owner,
            amount,
            total: p.staked_ore
        });
        Ok(())
    }

    /// Take staked $ORE back, at any time; there is no lock. The same ORE still
    /// cannot boost two wallets for one round: `record_ore_round` reads the stake
    /// at record time and only honours it if `stake_slot` predates the round's end,
    /// so tokens moved to another wallet after a round cannot boost that round
    /// there, and the wallet they left no longer holds them when it is recorded.
    pub fn unstake_ore(ctx: Context<UnstakeOre>, amount: u64) -> Result<()> {
        let p = &mut ctx.accounts.player;
        require!(amount > 0 && amount <= p.staked_ore, GaliError::BadAmount);
        p.staked_ore -= amount;
        let bump = ctx.accounts.config.bump;
        let signer: &[&[&[u8]]] = &[&[b"config", &[bump]]];
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.ore_vault.to_account_info(),
                    mint: ctx.accounts.ore_mint.to_account_info(),
                    to: ctx.accounts.user_ata.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                signer,
            ),
            amount,
            ctx.accounts.ore_mint.decimals,
        )?;
        emit!(UnstakedOre {
            owner: p.owner,
            amount,
            total: p.staked_ore
        });
        Ok(())
    }

    pub fn stake_skr(ctx: Context<StakeSkr>, amount: u64) -> Result<()> {
        require!(amount > 0, GaliError::BadAmount);
        token_interface::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.user_ata.to_account_info(),
                    mint: ctx.accounts.skr_mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.skr_mint.decimals,
        )?;
        let p = &mut ctx.accounts.player;
        p.staked_skr = p
            .staked_skr
            .checked_add(amount)
            .ok_or(GaliError::BadAmount)?;
        p.stake_slot = Clock::get()?.slot;
        emit!(Staked {
            owner: p.owner,
            amount,
            total: p.staked_skr
        });
        Ok(())
    }

    pub fn unstake_skr(ctx: Context<UnstakeSkr>, amount: u64) -> Result<()> {
        let p = &mut ctx.accounts.player;
        require!(amount > 0 && amount <= p.staked_skr, GaliError::BadAmount);
        p.staked_skr -= amount;
        let bump = ctx.accounts.config.bump;
        let signer: &[&[&[u8]]] = &[&[b"config", &[bump]]];
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.vault.to_account_info(),
                    mint: ctx.accounts.skr_mint.to_account_info(),
                    to: ctx.accounts.user_ata.to_account_info(),
                    authority: ctx.accounts.config.to_account_info(),
                },
                signer,
            ),
            amount,
            ctx.accounts.skr_mint.decimals,
        )?;
        emit!(Unstaked {
            owner: p.owner,
            amount,
            total: p.staked_skr
        });
        Ok(())
    }

    /// Buy a gear item with SKR. `max_price` is the most raw SKR the buyer accepts;
    /// see `buy_gear_ore`.
    pub fn buy_gear(ctx: Context<BuyGear>, item: u8, max_price: u64) -> Result<()> {
        let cfg = &ctx.accounts.config;
        require!(!cfg.paused, GaliError::Paused);
        require!((item as usize) < MAX_GEAR, GaliError::UnknownItem);
        fresh_prices(cfg)?;
        let usd = *cfg
            .gear_prices_usd
            .get(item as usize)
            .ok_or(GaliError::UnknownItem)?;
        require!(usd > 0, GaliError::UnknownItem);
        let decimals = ctx.accounts.skr_mint.decimals;
        let price = token_units(usd, cfg.skr_price_micro, decimals)?;
        require!(price > 0, GaliError::BadAmount);
        require!(price <= max_price, GaliError::PriceAboveMax);

        let p = &mut ctx.accounts.player;
        require!(p.gear_mask & (1u32 << item) == 0, GaliError::AlreadyOwned);

        // Most of a sale goes back into the jackpot players are chasing.
        let to_motherlode = mul_div(price, cfg.motherlode_pool_bps as u64, BPS);
        let to_treasury = price - to_motherlode;
        for (amount, dest) in [
            (to_motherlode, ctx.accounts.motherlode.to_account_info()),
            (to_treasury, ctx.accounts.treasury.to_account_info()),
        ] {
            if amount == 0 {
                continue;
            }
            token_interface::transfer_checked(
                CpiContext::new(
                    ctx.accounts.token_program.to_account_info(),
                    TransferChecked {
                        from: ctx.accounts.user_ata.to_account_info(),
                        mint: ctx.accounts.skr_mint.to_account_info(),
                        to: dest,
                        authority: ctx.accounts.owner.to_account_info(),
                    },
                ),
                amount,
                decimals,
            )?;
        }
        p.gear_mask |= 1u32 << item;
        emit!(GearBought {
            owner: p.owner,
            item,
            price
        });
        Ok(())
    }
}

/// The better of the two staking boosts applies; they do not stack, so a player
/// can't multiply a round by staking both assets.
fn boost_bps(cfg: &Config, staked_skr: u64, staked_ore: u64) -> u16 {
    let tier = |t2: u64, t1: u64, staked: u64| -> u16 {
        if t2 > 0 && staked >= t2 {
            15_000
        } else if t1 > 0 && staked >= t1 {
            12_500
        } else {
            10_000
        }
    };
    tier(cfg.boost_tier2, cfg.boost_tier1, staked_skr).max(tier(
        cfg.ore_boost_tier2,
        cfg.ore_boost_tier1,
        staked_ore,
    ))
}

/* ---------------- accounts ---------------- */

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub authority: Pubkey,
    pub skr_mint: Pubkey,
    pub ore_mint: Pubkey,
    /// set by `propose_authority`, cleared by `accept_authority`
    pub pending_authority: Pubkey,
    pub bump: u8,
    /// when true, gear sales, round recording and jackpot claims are refused
    pub paused: bool,

    /// points a recorded win is worth before the per-square and boost scaling
    pub base_points: u64,
    /// extra points when the round hit ORE's motherlode
    pub motherlode_points: u64,

    /// raw SKR staked for the 1.25x and 1.5x point boosts
    pub boost_tier1: u64,
    pub boost_tier2: u64,
    /// raw ORE staked for the same tiers; the better of the two applies, they do not stack
    pub ore_boost_tier1: u64,
    pub ore_boost_tier2: u64,

    /// Gear is priced in millionths of a dollar, one entry per item id, so a move in
    /// either token does not silently reprice the shop.
    #[max_len(32)]
    pub gear_prices_usd: Vec<u64>,
    /// millionths of a dollar for one whole SKR, and for one whole ORE
    pub skr_price_micro: u64,
    pub ore_price_micro: u64,
    /// when the rates above were last set
    pub price_updated_at: i64,
    /// how stale a rate may be before gear sales are refused. Must be non-zero.
    pub price_max_age_secs: u32,

    /// share of every SKR gear sale routed to the SKR jackpot, in bps; the rest is treasury
    pub motherlode_pool_bps: u16,
    /// the same for ORE gear sales. Kept separate because the two assets are not
    /// interchangeable to us: one is the jackpot players chase, the other is what
    /// the platform can actually spend.
    pub ore_motherlode_bps: u16,

    /// Raw SKR and ORE in the pools already promised to snapshotted jackpots and
    /// not yet paid or released. A new jackpot snapshots only `pool - reserved`.
    /// Never exceeds the pool balance: it grows by at most the unreserved balance
    /// and shrinks by every payout (which also leaves the pool) and every release.
    pub skr_reserved: u64,
    pub ore_reserved: u64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Default)]
pub struct ConfigUpdate {
    pub base_points: Option<u64>,
    pub motherlode_points: Option<u64>,
    pub boost_tier1: Option<u64>,
    pub boost_tier2: Option<u64>,
    pub ore_boost_tier1: Option<u64>,
    pub ore_boost_tier2: Option<u64>,
    pub gear_prices_usd: Option<Vec<u64>>,
    pub price_max_age_secs: Option<u32>,
    pub motherlode_pool_bps: Option<u16>,
    pub ore_motherlode_bps: Option<u16>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct ConfigArgs {
    pub base_points: u64,
    pub motherlode_points: u64,
    pub boost_tier1: u64,
    pub boost_tier2: u64,
    pub ore_boost_tier1: u64,
    pub ore_boost_tier2: u64,
    pub gear_prices_usd: Vec<u64>,
    pub skr_price_micro: u64,
    pub ore_price_micro: u64,
    pub price_max_age_secs: u32,
    pub motherlode_pool_bps: u16,
    pub ore_motherlode_bps: u16,
}

#[account]
#[derive(InitSpace)]
pub struct Player {
    pub owner: Pubkey,
    pub points: u64,
    pub xp: u64,
    pub wins: u32,
    /// rounds played (first deploy in a round)
    pub rounds: u32,
    /// UTC day of the last round played, and the consecutive-day streak
    pub day: u32,
    pub streak: u16,
    pub staked_skr: u64,
    pub gear_mask: u32,
    pub session: Pubkey,
    pub session_expires: i64,
    /// lifetime raw SKR won from the Motherlode Pool
    pub skr_won: u64,
    /// lifetime lamports deployed / won, and raw SKR mined from rounds
    pub sol_deployed: u64,
    pub sol_won: u64,
    pub skr_mined: u64,
    pub bump: u8,
    /// raw ORE staked in the Gali vault; boosts points like staked SKR
    pub staked_ore: u64,
    /// lifetime raw ORE mined from rounds
    pub ore_mined: u64,
    /// highest ORE round already recorded by `record_ore_round`, so a round pays points once.
    /// Reads as 0 on accounts created before the ORE board move, which is the correct start.
    pub last_ore_round: u64,
    /// highest ORE round whose SKR jackpot this player has taken, so it pays once
    pub jackpot_round: u64,
    /// slot at which staked SKR or ORE last went up. A round only pays the boost if
    /// the stake predates that round, so the same tokens cannot be staked, used to
    /// boost a finished round, unstaked and passed straight to the next wallet.
    pub stake_slot: u64,
    pub reserved: [u8; 24],
}

/// One per ORE round in which ORE's motherlode hit: Gali's jackpot for that round.
///
/// The snapshots are the point. Winners claim over minutes, and both pools keep
/// growing from gear sales the whole time. Paying a share of the live balance would
/// hand the first claimer more than the last for the same slice of the square. The
/// first claim freezes the numbers everyone is then paid out of, and reserves them
/// in `Config` so a later hit cannot snapshot the same tokens.
#[account]
#[derive(InitSpace)]
pub struct Jackpot {
    pub round_id: u64,
    /// raw SKR and raw ORE promised to this round's winners: the unreserved part of
    /// each pool when the first winner claimed
    pub skr_snapshot: u64,
    pub ore_snapshot: u64,
    /// raw SKR and raw ORE already paid out of the snapshots; never exceed them
    pub skr_paid: u64,
    pub ore_paid: u64,
    /// set on the first claim, when the snapshots are taken
    pub snapshotted: bool,
    /// set by `release_jackpot`; the unpaid remainder is no longer reserved
    pub released: bool,
    pub bump: u8,
    /// All Gali players' SOL on the winning square, fixed by the first claim: each claim is paid
    /// `stake / gali_total` of the snapshots.
    pub gali_total: u64,
    /// Sum of the stakes paid so far; never above `gali_total`.
    pub stake_claimed: u64,
    pub reserved: [u8; 16],
}

/// The key allowed to send jackpot claims.
#[account]
#[derive(InitSpace)]
pub struct Attester {
    pub key: Pubkey,
    pub bump: u8,
}

/// A paid jackpot claim, one per wallet per round.
#[account]
#[derive(InitSpace)]
pub struct JackpotClaim {
    pub round_id: u64,
    pub owner: Pubkey,
    pub stake: u64,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    /// Only the program's upgrade authority can create the config (no front-running after deploy).
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ GaliError::NotUpgradeAuthority)]
    pub program: Program<'info, crate::program::Gali>,
    #[account(constraint = program_data.upgrade_authority_address == Some(authority.key()) @ GaliError::NotUpgradeAuthority)]
    pub program_data: Account<'info, ProgramData>,
    #[account(init, payer = authority, space = 8 + Config::INIT_SPACE, seeds = [b"config"], bump)]
    pub config: Box<Account<'info, Config>>,
    /// Only a plain SPL mint: Token-2022 extensions (transfer fees, hooks, permanent delegate)
    /// would break the escrow's accounting.
    #[account(constraint = *skr_mint.to_account_info().owner == anchor_spl::token::ID @ GaliError::BadConfig)]
    pub skr_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init, payer = authority, seeds = [b"vault"], bump,
        token::mint = skr_mint, token::authority = config, token::token_program = token_program
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = authority, seeds = [b"treasury"], bump,
        token::mint = skr_mint, token::authority = config, token::token_program = token_program
    )]
    pub treasury: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = authority, seeds = [b"motherlode"], bump,
        token::mint = skr_mint, token::authority = config, token::token_program = token_program
    )]
    pub motherlode: Box<InterfaceAccount<'info, TokenAccount>>,
    /// $ORE, the second asset. Same rule as SKR: a plain SPL mint only.
    #[account(constraint = *ore_mint.to_account_info().owner == anchor_spl::token::ID @ GaliError::BadConfig)]
    pub ore_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init, payer = authority, seeds = [b"ore_vault"], bump,
        token::mint = ore_mint, token::authority = config, token::token_program = token_program
    )]
    pub ore_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = authority, seeds = [b"ore_treasury"], bump,
        token::mint = ore_mint, token::authority = config, token::token_program = token_program
    )]
    pub ore_treasury: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = authority, seeds = [b"ore_motherlode"], bump,
        token::mint = ore_mint, token::authority = config, token::token_program = token_program
    )]
    pub ore_motherlode: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminConfig<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = authority)]
    pub config: Box<Account<'info, Config>>,
}

#[derive(Accounts)]
pub struct AcceptAuthority<'info> {
    pub new_authority: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
}

#[derive(Accounts)]
pub struct FundOre<'info> {
    pub funder: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = ore_mint)]
    pub config: Box<Account<'info, Config>>,
    pub ore_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, token::mint = ore_mint, token::authority = funder, token::token_program = token_program)]
    pub funder_ata: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, seeds = [b"ore_motherlode"], bump)]
    pub ore_motherlode: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct WithdrawTreasuryOre<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = authority, has_one = ore_mint)]
    pub config: Box<Account<'info, Config>>,
    pub ore_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, seeds = [b"ore_treasury"], bump)]
    pub ore_treasury: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = ore_mint, token::token_program = token_program)]
    pub destination: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct WithdrawTreasury<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = authority, has_one = skr_mint)]
    pub config: Box<Account<'info, Config>>,
    pub skr_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, seeds = [b"treasury"], bump)]
    pub treasury: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = skr_mint, token::token_program = token_program)]
    pub destination: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct InitPlayer<'info> {
    /// Pays the rent. The player themselves, or Gali's server setting up an autopilot player.
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: only used as the key the player account is made for. Making a player account for
    /// someone else gives the payer no power over it: every instruction that moves the owner's
    /// tokens or settings still needs the owner's own signature.
    pub owner: UncheckedAccount<'info>,
    #[account(init, payer = payer, space = 8 + Player::INIT_SPACE, seeds = [b"player", owner.key().as_ref()], bump)]
    pub player: Account<'info, Player>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetSession<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, seeds = [b"player", owner.key().as_ref()], bump = player.bump, has_one = owner)]
    pub player: Account<'info, Player>,
    /// CHECK: only receives lamports; must equal the `session` argument when funding.
    #[account(mut)]
    pub session: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct FundMotherlode<'info> {
    pub funder: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = skr_mint)]
    pub config: Box<Account<'info, Config>>,
    pub skr_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, token::mint = skr_mint, token::authority = funder, token::token_program = token_program)]
    pub funder_ata: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, seeds = [b"motherlode"], bump)]
    pub motherlode: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct BuyGearOre<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = ore_mint)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"player", owner.key().as_ref()], bump = player.bump, has_one = owner)]
    pub player: Account<'info, Player>,
    pub ore_mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = ore_mint, token::authority = owner, token::token_program = token_program)]
    pub user_ata: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [b"ore_treasury"], bump)]
    pub ore_treasury: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [b"ore_motherlode"], bump)]
    pub ore_motherlode: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
#[instruction(round_id: u64)]
pub struct ClaimJackpot<'info> {
    /// Gali's server key, the only one allowed to claim (see `claim_jackpot`). Pays the rent for
    /// the records and any missing token account. The tokens can only go to `owner`'s own SKR
    /// and ORE accounts.
    #[account(mut, address = attester.key @ GaliError::NotAttester)]
    pub cranker: Signer<'info>,
    #[account(seeds = [b"attester"], bump = attester.bump)]
    pub attester: Box<Account<'info, Attester>>,
    /// CHECK: the winner; only used as the authority the payout token accounts are derived for.
    pub owner: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    /// One per wallet per round: a second claim for the same pair fails here.
    #[account(
        init, payer = cranker,
        seeds = [b"claim", round_id.to_le_bytes().as_ref(), owner.key().as_ref()], bump,
        space = 8 + JackpotClaim::INIT_SPACE
    )]
    pub receipt: Box<Account<'info, JackpotClaim>>,
    #[account(
        init_if_needed, payer = cranker,
        seeds = [b"jackpot", round_id.to_le_bytes().as_ref()], bump,
        space = 8 + Jackpot::INIT_SPACE
    )]
    pub jackpot: Box<Account<'info, Jackpot>>,
    #[account(address = config.skr_mint @ GaliError::BadConfig)]
    pub skr_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(address = config.ore_mint @ GaliError::BadConfig)]
    pub ore_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, seeds = [b"motherlode"], bump)]
    pub motherlode: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, seeds = [b"ore_motherlode"], bump)]
    pub ore_motherlode: Box<InterfaceAccount<'info, TokenAccount>>,
    /// Created on the spot if the winner has never held SKR, so a hit is never lost to a missing account.
    #[account(
        init_if_needed, payer = cranker,
        associated_token::mint = skr_mint, associated_token::authority = owner,
        associated_token::token_program = token_program
    )]
    pub owner_skr: Box<InterfaceAccount<'info, TokenAccount>>,
    /// The same for ORE.
    #[account(
        init_if_needed, payer = cranker,
        associated_token::mint = ore_mint, associated_token::authority = owner,
        associated_token::token_program = token_program
    )]
    pub owner_ore: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: validated as an ORE-owned account of the right size and address.
    pub ore_board: UncheckedAccount<'info>,
    /// CHECK: ORE's round, validated (owner, size, derivation) by the round's first claim only;
    /// later claims do not read it, since ORE closes it about a day after the round.
    pub ore_round: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetAttester<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = authority)]
    pub config: Box<Account<'info, Config>>,
    #[account(init_if_needed, payer = authority, seeds = [b"attester"], bump, space = 8 + Attester::INIT_SPACE)]
    pub attester: Box<Account<'info, Attester>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(round_id: u64)]
pub struct ReleaseJackpot<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [b"jackpot", round_id.to_le_bytes().as_ref()], bump = jackpot.bump)]
    pub jackpot: Box<Account<'info, Jackpot>>,
    /// ORE's board, checked by address and owner inside `ore::board_round_id`.
    /// CHECK: validated as an ORE-owned account of the right size and address.
    pub ore_board: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(round_id: u64)]
pub struct RecordOreRound<'info> {
    /// Anyone. Cranking for another player is allowed and moves no value.
    #[account(mut)]
    pub cranker: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"player", player.owner.as_ref()], bump = player.bump)]
    pub player: Account<'info, Player>,
    /// ORE's board, checked by address and owner inside `ore::board_round_id`.
    /// CHECK: validated as an ORE-owned account of the right size and address.
    pub ore_board: UncheckedAccount<'info>,
    /// ORE's round account for `round_id`, checked by PDA and owner inside `OreRound::load`.
    /// CHECK: validated as an ORE-owned account of the right size and derivation.
    pub ore_round: UncheckedAccount<'info>,
    /// The player's ORE miner account, checked by PDA and owner inside `OreMiner::load`.
    /// CHECK: validated as an ORE-owned account of the right size and derivation.
    pub ore_miner: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct StakeOre<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = ore_mint)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"player", owner.key().as_ref()], bump = player.bump, has_one = owner)]
    pub player: Account<'info, Player>,
    pub ore_mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = ore_mint, token::authority = owner, token::token_program = token_program)]
    pub user_ata: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [b"ore_vault"], bump)]
    pub ore_vault: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
#[instruction(amount: u64)]
pub struct UnstakeOre<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = ore_mint)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"player", owner.key().as_ref()], bump = player.bump, has_one = owner)]
    pub player: Account<'info, Player>,
    pub ore_mint: InterfaceAccount<'info, Mint>,
    #[account(
        init_if_needed, payer = owner,
        associated_token::mint = ore_mint, associated_token::authority = owner,
        associated_token::token_program = token_program
    )]
    pub user_ata: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [b"ore_vault"], bump)]
    pub ore_vault: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct StakeSkr<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = skr_mint)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"player", owner.key().as_ref()], bump = player.bump, has_one = owner)]
    pub player: Account<'info, Player>,
    pub skr_mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = skr_mint, token::authority = owner, token::token_program = token_program)]
    pub user_ata: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [b"vault"], bump)]
    pub vault: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
#[instruction(amount: u64)]
pub struct UnstakeSkr<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = skr_mint)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"player", owner.key().as_ref()], bump = player.bump, has_one = owner)]
    pub player: Account<'info, Player>,
    pub skr_mint: InterfaceAccount<'info, Mint>,
    #[account(
        init_if_needed, payer = owner,
        associated_token::mint = skr_mint, associated_token::authority = owner,
        associated_token::token_program = token_program
    )]
    pub user_ata: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [b"vault"], bump)]
    pub vault: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct BuyGear<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump, has_one = skr_mint)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"player", owner.key().as_ref()], bump = player.bump, has_one = owner)]
    pub player: Account<'info, Player>,
    pub skr_mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = skr_mint, token::authority = owner, token::token_program = token_program)]
    pub user_ata: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [b"treasury"], bump)]
    pub treasury: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, seeds = [b"motherlode"], bump)]
    pub motherlode: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

/* ---------------- events + errors ---------------- */

#[event]
pub struct SessionSet {
    pub owner: Pubkey,
    pub session: Pubkey,
    pub expires_at: i64,
}

#[event]
pub struct TokenPricesSet {
    pub skr_price_micro: u64,
    pub ore_price_micro: u64,
    pub at: i64,
}

/// `new` is the update as sent (only changed fields are `Some`); `old` holds the
/// value each of those fields had before, and `None` everywhere else.
#[event]
pub struct ConfigUpdated {
    pub authority: Pubkey,
    pub old: ConfigUpdate,
    pub new: ConfigUpdate,
}

#[event]
pub struct PausedSet {
    pub paused: bool,
}

#[event]
pub struct TreasuryWithdrawn {
    pub to: Pubkey,
    pub amount: u64,
}

#[event]
pub struct AuthorityProposed {
    pub current: Pubkey,
    pub proposed: Pubkey,
}

#[event]
pub struct AuthorityChanged {
    pub old: Pubkey,
    pub new: Pubkey,
}

#[event]
pub struct MotherlodeFunded {
    pub funder: Pubkey,
    pub amount: u64,
}

#[event]
pub struct Staked {
    pub owner: Pubkey,
    pub amount: u64,
    pub total: u64,
}

/// SKR taken back out of staking. `total` is what stays staked.
#[event]
pub struct Unstaked {
    pub owner: Pubkey,
    pub amount: u64,
    pub total: u64,
}

#[event]
pub struct GearBought {
    pub owner: Pubkey,
    pub item: u8,
    pub price: u64,
}

#[event]
pub struct OreFunded {
    pub funder: Pubkey,
    pub amount: u64,
    pub to_motherlode: bool,
}

#[event]
pub struct GearBoughtOre {
    pub owner: Pubkey,
    pub item: u8,
    pub price: u64,
}

/// `stake / square_total` is the exact share of the snapshots this claim was paid.
#[event]
pub struct JackpotClaimed {
    pub owner: Pubkey,
    pub round_id: u64,
    pub stake: u64,
    pub square_total: u64,
    pub skr: u64,
    pub ore: u64,
}

/// The unclaimed remainder of a jackpot, no longer reserved and back in play.
#[event]
pub struct JackpotReleased {
    pub round_id: u64,
    pub skr: u64,
    pub ore: u64,
}

#[event]
pub struct OreRoundRecorded {
    pub owner: Pubkey,
    pub round_id: u64,
    pub winning_square: u8,
    pub won: bool,
    pub split: bool,
    pub motherlode: bool,
    pub covered: u8,
    pub points: u64,
}

#[event]
pub struct StakedOre {
    pub owner: Pubkey,
    pub amount: u64,
    pub total: u64,
}

/// ORE taken back out of staking. `total` is what stays staked.
#[event]
pub struct UnstakedOre {
    pub owner: Pubkey,
    pub amount: u64,
    pub total: u64,
}

#[error_code]
pub enum GaliError {
    #[msg("Invalid config")]
    BadConfig,
    #[msg("That round isn't open")]
    WrongRound,
    #[msg("Invalid amount")]
    BadAmount,
    #[msg("Unknown gear item")]
    UnknownItem,
    #[msg("You already own this item")]
    AlreadyOwned,
    #[msg("Signer is not the player or an active session")]
    NotAuthorised,
    #[msg("Invalid session")]
    BadSession,
    #[msg("Gali is paused for maintenance")]
    Paused,
    #[msg("Only the program's upgrade authority can do this")]
    NotUpgradeAuthority,
    #[msg("Nothing to claim yet")]
    NothingToClaim,
    #[msg("That is not the ORE account it claims to be")]
    BadOreAccount,
    #[msg("ORE's account layout has changed; Gali needs updating before it can read it")]
    BadOreLayout,
    #[msg("That ORE round has not been drawn yet")]
    OreRoundUnsettled,
    #[msg("Your ORE miner account is on a different round")]
    OreRoundMismatch,
    #[msg("Checkpoint your ORE miner for this round first")]
    OreNotCheckpointed,
    #[msg("This ORE round is already recorded")]
    OreRoundAlreadyRecorded,
    #[msg("That ORE round is still live")]
    OreRoundStillLive,
    #[msg("You were not on the winning square")]
    NotOnWinningSquare,
    #[msg("No exchange rate is set for that token")]
    PriceUnset,
    #[msg("The exchange rate is stale; gear sales are paused until it is refreshed")]
    PriceStale,
    #[msg("The price is above the most you said you would pay")]
    PriceAboveMax,
    #[msg("A rate may move at most 50% up or down in one update")]
    PriceMoveTooLarge,
    #[msg("The claim window for that jackpot has closed")]
    ClaimWindowClosed,
    #[msg("That jackpot cannot be released yet")]
    ReleaseTooEarly,
    #[msg("That jackpot has already been released")]
    AlreadyReleased,
    #[msg("Only Gali's server may send jackpot claims")]
    NotAttester,
    #[msg("Those stake numbers do not fit this round")]
    BadStake,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mul_div_is_exact_and_floors() {
        assert_eq!(mul_div(2_000_000_000, 7_000, BPS), 1_400_000_000);
        assert_eq!(mul_div(u64::MAX, 10_000, BPS), u64::MAX);
        assert_eq!(mul_div(u64::MAX, 5_000, BPS), u64::MAX / 2);
        assert_eq!(mul_div(10, 1, 3), 3);
        assert_eq!(mul_div(10, 1, 0), 0);
    }

    #[test]
    fn dust_stake_gets_its_share() {
        // 1 lamport on a 7 SOL square, from a large snapshot: bps would round to 0.
        let snap = 1_000_000_000_000u64;
        assert!(mul_div(snap, 1, 7_000_000_000) > 0);
    }

    #[test]
    fn floored_shares_never_exceed_snapshot() {
        let snap = 10_007_000_000u64;
        let stakes = [1u64, 2, 4, 3, 999_999_937];
        let total: u64 = stakes.iter().sum();
        let paid: u64 = stakes.iter().map(|s| mul_div(snap, *s, total)).sum();
        assert!(paid <= snap);
    }

    #[test]
    fn price_move_cap() {
        assert!(check_price_move(18_000, 27_000).is_ok()); // +50%
        assert!(check_price_move(18_000, 9_000).is_ok()); // -50%
        assert!(check_price_move(18_000, 27_001).is_err());
        assert!(check_price_move(18_000, 8_999).is_err());
        assert!(check_price_move(u64::MAX, u64::MAX).is_ok());
    }
}
