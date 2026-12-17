import { IS_HOLLOW } from './season';
// Mirrors the on-chain config set by scripts/setup-devnet.ts.
export const GRID = 5;
export const BLOCKS = GRID * GRID;
export const ROUND_SECS = 60;
export const LOCK_MS = 3_000;
export const REVEAL_MIN_MS = 4_500; // animation length once the winner is known
export const BASE_POINTS = 40; // points for covering every block; × 25/blocks otherwise
export const MOTHERLODE_POINTS = 10_000;
export const MOTHERLODE_ODDS = 500; // ORE's own motherlode odds (round.rs); a hit pays Gali's SKR pool on top to the same winners
export const CAVE_IN_EVERY = 10;

export const pointsFor = (covered: number, motherlode: boolean, boostBps: number) =>
  Math.floor(((Math.floor((BASE_POINTS * BLOCKS) / Math.max(1, covered)) + (motherlode ? MOTHERLODE_POINTS : 0)) * boostBps) / 10_000);

/** SKR boost tiers (whole SKR). Match boost_tier1/2 in the program config. */
export const BOOST_TIERS = [
  { min: 0, bps: 10_000, label: 'No boost' },
  { min: 5_000, bps: 12_500, label: '1.25x points' },
  { min: 50_000, bps: 15_000, label: '1.5x points' },
];
export const boostFor = (stakedSkr: number) => [...BOOST_TIERS].reverse().find((t) => stakedSkr >= t.min)!.bps;

export const SEASON = { name: 'Season 1: Batu Awal', endsAt: new Date('2026-10-31T23:59:59+08:00').getTime() };

export type Rarity = 'common' | 'rare' | 'epic' | 'legendary';
export type GearKind = 'pickaxe' | 'helmet' | 'outfit' | 'pet';
export interface Gear {
  id: number; // on-chain item id (bit index in gear_mask)
  key: string;
  kind: GearKind;
  name: string;
  priceSkr: number;
  color: string; // main colour (handle / shell / overalls / body)
  accent: string; // secondary colour (head / lamp / shirt / glow)
  rarity: Rarity;
  perk: string;
}

/** Whole-SKR prices. scripts/setup-devnet.ts reads this list, turned into USD at SKR_USD, for the on-chain price table. */
export const GEAR: Gear[] = [
  // pickaxes 0-5
  { id: 0, key: 'pick-wood', kind: 'pickaxe', name: 'Kayu Pick', priceSkr: 0, color: '#9b6b43', accent: '#c9c9c9', rarity: 'common', perk: 'Starter tool' },
  { id: 1, key: 'pick-iron', kind: 'pickaxe', name: 'Besi Pick', priceSkr: 250, color: '#6b4a32', accent: '#b8c4d6', rarity: 'common', perk: 'Steel shine' },
  { id: 2, key: 'pick-gold', kind: 'pickaxe', name: 'Emas Pick', priceSkr: 800, color: '#5a3a24', accent: '#ffc83d', rarity: 'rare', perk: 'Gold sparks' },
  { id: 3, key: 'pick-gem', kind: 'pickaxe', name: 'Permata Pick', priceSkr: 2000, color: '#2b2140', accent: '#3de0c8', rarity: 'epic', perk: 'Gem trail' },
  { id: 4, key: 'pick-neon', kind: 'pickaxe', name: 'Neon Drill', priceSkr: 5000, color: '#1a1a2e', accent: '#ff4fd8', rarity: 'legendary', perk: 'Neon glow + sparkles' },
  { id: 5, key: 'pick-seeker', kind: 'pickaxe', name: 'Seeker Splitter', priceSkr: 12000, color: '#10151f', accent: '#c7f284', rarity: 'legendary', perk: 'SKR-green blade, lime sparkles' },
  // helmets 6-11
  { id: 6, key: 'hat-yellow', kind: 'helmet', name: 'Classic Hardhat', priceSkr: 0, color: '#ffc83d', accent: '#fff6c9', rarity: 'common', perk: 'Starter helmet' },
  { id: 7, key: 'hat-red', kind: 'helmet', name: 'Merah Helmet', priceSkr: 300, color: '#ff5a4f', accent: '#fff0c0', rarity: 'common', perk: 'Cosmetic' },
  { id: 8, key: 'hat-teal', kind: 'helmet', name: 'Lagun Helmet', priceSkr: 1000, color: '#3de0c8', accent: '#e8fffb', rarity: 'rare', perk: 'Cool lamp' },
  { id: 9, key: 'hat-songkok', kind: 'helmet', name: 'Songkok Lampu', priceSkr: 2500, color: '#1d1b2e', accent: '#ffd84d', rarity: 'epic', perk: 'Gold-trim songkok with a lamp' },
  { id: 10, key: 'hat-crown', kind: 'helmet', name: 'Raja Crown', priceSkr: 6000, color: '#ffd84d', accent: '#ff4fd8', rarity: 'legendary', perk: 'Crown lamp' },
  { id: 11, key: 'hat-astro', kind: 'helmet', name: 'Deep Core Dome', priceSkr: 15000, color: '#dfe7ff', accent: '#7ad7ff', rarity: 'legendary', perk: 'Glass dome for the deepest shafts' },
  // outfits 12-16
  { id: 12, key: 'fit-blue', kind: 'outfit', name: 'Blue Overalls', priceSkr: 0, color: '#2f5fd0', accent: '#ff8a3d', rarity: 'common', perk: 'Starter outfit' },
  { id: 13, key: 'fit-khaki', kind: 'outfit', name: 'Kampung Khaki', priceSkr: 200, color: '#8a7a4a', accent: '#f2efe4', rarity: 'common', perk: 'Field-ready' },
  { id: 14, key: 'fit-batik', kind: 'outfit', name: 'Batik Digger', priceSkr: 900, color: '#7a2f5c', accent: '#ffc83d', rarity: 'rare', perk: 'Batik-red overalls' },
  { id: 15, key: 'fit-hazard', kind: 'outfit', name: 'Hi-Vis Hazard', priceSkr: 2200, color: '#ff7a00', accent: '#e8ff4a', rarity: 'epic', perk: 'Glows in the dark' },
  { id: 16, key: 'fit-gold', kind: 'outfit', name: 'Golden Suit', priceSkr: 8000, color: '#e0a92a', accent: '#fff3c0', rarity: 'legendary', perk: 'Head-to-toe gold' },
  // pets 17-20
  { id: 17, key: 'pet-mole', kind: 'pet', name: 'Baby Mole', priceSkr: 500, color: '#8a5a3c', accent: '#ff7fa0', rarity: 'common', perk: 'Follows you and cheers on wins' },
  { id: 18, key: 'pet-bat', kind: 'pet', name: 'Cave Bat', priceSkr: 1500, color: '#4a3a66', accent: '#ffc83d', rarity: 'rare', perk: 'Flaps around your helmet' },
  { id: 19, key: 'pet-sprite', kind: 'pet', name: 'Gem Sprite', priceSkr: 4000, color: '#3de0c8', accent: '#b86bff', rarity: 'epic', perk: 'A floating crystal friend' },
  { id: 20, key: 'pet-firefly', kind: 'pet', name: 'Pelita Firefly', priceSkr: 10000, color: '#c7f284', accent: '#fff6c9', rarity: 'legendary', perk: 'Lights up the whole mine' },
];
export const GEAR_KINDS: { kind: GearKind; label: string }[] = [
  { kind: 'pickaxe', label: 'Pickaxes' },
  { kind: 'helmet', label: 'Helmets' },
  { kind: 'outfit', label: 'Outfits' },
  { kind: 'pet', label: 'Pets' },
];
/**
 * Gear you wear because the wallet holds its Gali Gear NFT, not bought in the shop (see game/nftGear.ts).
 * Never in the on-chain gear mask or the SKR price table; the id is only a React key.
 * Christmas 2026: the Santa Hat (Gear 555 item G587).
 */
export const NFT_GEAR: Gear[] = [
  { id: 100, key: 'hat-santa', kind: 'helmet', name: 'Santa Hat', priceSkr: 0, color: '#d8283a', accent: '#f6f2ea', rarity: 'rare', perk: 'Christmas 2026 Gali Gear NFT' },
];
export const FREE_GEAR_MASK = GEAR.filter((g) => g.priceSkr === 0).reduce((m, g) => m | (1 << g.id), 0);
export const gearByKey = (k: string | null | undefined) => GEAR.find((g) => g.key === k) ?? NFT_GEAR.find((g) => g.key === k);
// SKR economy, priced at roughly 1 SKR = $0.018 (55 SKR = $1). The on-chain rate is set with set_token_prices.
export const SKR_USD = 0.018;
/** Practice mode only: how fast the simulated SKR pool grows between hits. On chain it grows from gear sales. */
export const MOTHERLODE_ACCRUAL_SKR = 40;
/** ORE adds 0.2 ORE to its own motherlode every round (ORE's reset.rs), and a hit pays out the whole pool. */
export const ORE_MOTHERLODE_PER_ROUND = 0.2;
/**
 * Share of each gear sale that goes back into the SKR motherlode. Seven in ten,
 * per the deck: Gali never mints SKR, so the pool players chase is refilled by
 * the players themselves. The rest is the team's.
 */
export const MOTHERLODE_POOL_SHARE = 0.7;
/**
 * ORE mined per round, split pro rata across the gold claim, or taken whole by
 * one miner when a solo claim wins. ORE mints this; Gali does not. Per-round SKR
 * mining was dropped in the pivot: one asset is mined, one is the jackpot.
 */
export const ROUND_REWARD_ORE = 1;
export const usd = (skr: number) => `$${(skr * SKR_USD).toLocaleString(undefined, { maximumFractionDigits: skr * SKR_USD < 10 ? 2 : 0 })}`;

export const RARITY_COLOR: Record<Rarity, string> = {
  common: '#b8b0c8',
  rare: '#4fa8ff',
  epic: '#b86bff',
  legendary: '#ffb020',
};

export interface QuestDef {
  id: string;
  label: string;
  target: number;
  rewardXp: number;
  /** where it is played, for the little tag on the card */
  where: 'ISLAND' | 'LOBBY' | 'CAVE' | 'ARENA' | 'GAMES' | 'CHAT';
  /** the pixel icon on the card */
  icon: 'ore' | 'trophy' | 'pick' | 'fist' | 'cart' | 'chat' | 'gem' | 'star';
}
/**
 * Daily quests: one for each part of Gali, so a day's quests walk a miner through the whole game.
 * Progress keys are what store.track() counts (rounds and wins are counted by the round code itself).
 */
export const QUESTS: QuestDef[] = [
  { id: 'dig5', label: 'Mine 3 rounds on ORE Island', target: 3, rewardXp: 60, where: 'ISLAND', icon: 'ore' },
  { id: 'win1', label: 'Strike gold once', target: 1, rewardXp: 80, where: 'ISLAND', icon: 'trophy' },
  { id: 'mole3', label: 'Bonk 3 moles on the island', target: 3, rewardXp: 40, where: 'ISLAND', icon: 'star' },
  { id: 'cave1', label: 'Finish a Cave Run', target: 1, rewardXp: 60, where: 'CAVE', icon: 'pick' },
  { id: 'arena1', label: 'Fight a match in the Arena', target: 1, rewardXp: 70, where: 'ARENA', icon: 'fist' },
  { id: 'ko1', label: 'Knock out a miner in a Brawl', target: 1, rewardXp: 60, where: 'LOBBY', icon: 'fist' },
  { id: 'smash5', label: 'Smash 5 pots or crates in the lobby', target: 5, rewardXp: 40, where: 'LOBBY', icon: 'gem' },
  { id: 'arcade1', label: 'Play a round of a mini game', target: 1, rewardXp: 60, where: 'GAMES', icon: 'cart' },
  { id: 'chat1', label: 'Send a sticker in the chat', target: 1, rewardXp: 20, where: 'CHAT', icon: 'chat' },
];

export interface AchDef {
  id: string;
  label: string;
  desc: string;
}
export const ACHIEVEMENTS: AchDef[] = [
  { id: 'first-dig', label: 'First Swing', desc: 'Play your first round' },
  { id: 'first-win', label: 'Struck Gold', desc: 'Win your first round' },
  { id: 'wins-10', label: 'Seasoned Digger', desc: 'Win 10 rounds' },
  { id: 'sniper', label: 'Sniper', desc: 'Win with a single spot' },
  { id: 'motherlode', label: 'MOTHERLODE', desc: 'Hit the motherlode' },
  { id: 'lvl-5', label: 'Foreman', desc: 'Reach level 5' },
  { id: 'hot-3', label: 'On Fire', desc: 'Win 3 rounds in a row' },
  { id: 'moles-10', label: 'Mole Whacker', desc: 'Bonk 10 moles' },
  { id: 'staker', label: 'Seeker Backer', desc: 'Stake SKR for a boost' },
  { id: 'streak-3', label: 'Regular', desc: '3-day mining streak' },
  { id: 'brawler', label: 'Brawler', desc: 'Knock out your first miner' },
  { id: 'champion', label: 'Champion', desc: 'Win an Arena match' },
  { id: 'spelunker', label: 'Spelunker', desc: 'Finish 10 Cave Runs' },
  { id: 'high-roller', label: 'High Roller', desc: 'Play 10 mini game rounds' },
  { id: 'smasher', label: 'Smasher', desc: 'Smash 50 pots and crates' },
  { id: 'autopilot', label: 'Autopilot', desc: 'Start an autopilot run' },
  { id: 'generous', label: 'Generous', desc: 'Tip another miner' },
  { id: 'chatty', label: 'Sticker Pro', desc: 'Send 10 stickers' },
  { id: 'explorer', label: 'Explorer', desc: 'Visit the island, cave, arena and games' },
];

export const levelFromXp = (xp: number) => {
  let lvl = 1;
  while (xp >= (100 * lvl * (lvl + 1)) / 2) lvl++;
  return lvl;
};
export const xpForLevel = (lvl: number) => (100 * (lvl - 1) * lvl) / 2;

/** The Gali day as YYYY-MM-DD. Gali is UTC only: quests, Cave Runs and streaks roll over at 00:00 UTC, like the server. */
export const galiDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

export const COLORS = {
  // arena theme: deep navy panels, gold trim, cyan energy
  bg: '#070d20',
  // the three panel colours are see-through, so the lobby or island stays visible behind every card and sheet
  bg2: 'rgba(12,23,52,0.78)',
  card: 'rgba(15,28,63,0.66)',
  card2: 'rgba(23,43,88,0.7)',
  line: '#2a4480',
  trim: '#c9a24e',
  trimHi: '#ffe7a3',
  text: '#f2f5ff',
  muted: '#8ea2cc',
  gold: '#ffcf4a',
  gold2: '#e08a1e',
  teal: '#3ee6ff',
  pink: '#ff5fa2',
  red: '#ff4d5e',
  green: '#4be38a',
  sol: '#14f195',
  skr: '#c7f284',
};
// Hollow Night: the island's colours go purple, gold turns pumpkin, cyan turns ghost green (looks only)
if (IS_HOLLOW)
  Object.assign(COLORS, {
    bg: '#12091f',
    bg2: 'rgba(30,14,48,0.8)',
    card: 'rgba(38,18,62,0.7)',
    card2: 'rgba(58,28,92,0.72)',
    line: '#5a2f8a',
    trim: '#ff8a1e',
    trimHi: '#ffd08a',
    muted: '#ab9ccf',
    gold: '#ffa62b',
    gold2: '#e0561e',
    teal: '#8dff7a',
    pink: '#c77dff',
  });
