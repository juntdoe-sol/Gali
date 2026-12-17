// One wallet's facts -> the video's variables (same rules as gali-wrapped/vars.mjs). Every number comes from the scan or the database.
import type { YearStats } from './scan.ts';

export type GaliFacts = { joined: string; gali_ore: number; gali_sol: number; founder_no: string | null; xp_rank: number; players: number };
export type Rank = { rank: number; of: number } | null;

const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const day = (iso: string) => { const d = new Date(iso); return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const int = (n: number) => Math.round(n).toLocaleString('en-US');
const fix = (n: number, k: number) => Number(n).toLocaleString('en-US', { minimumFractionDigits: k, maximumFractionDigits: k });
const norm = (a: number[]) => { const m = Math.max(...a, 0); return a.map((x) => (m ? Math.round((x / m) * 1000) / 1000 : 0)); };

export function videoVars(s: YearStats, g: GaliFacts, rank: Rank, personality: string): Record<string, string> {
  const pct = rank ? Math.max(1, Math.ceil((rank.rank / rank.of) * 100)) : 0;
  return {
    wallet_short: `${s.wallet.slice(0, 4)}…${s.wallet.slice(-4)}`,
    first_date: s.firstDeploy ? day(s.firstDeploy) : '',
    rounds: int(s.rounds),
    sol: fix(s.solDeployed, 2),
    fav_square: s.favSquare ? String(s.favSquare.square) : '',
    fav_rounds: s.favSquare ? int(s.favSquare.rounds) : '',
    heat: JSON.stringify(norm(s.squareHeat)),
    ore: fix(s.ore, 3),
    big_ore: s.biggestRound ? fix(s.biggestRound.ore, 3) : '',
    big_round: s.biggestRound ? `#${int(s.biggestRound.round)}` : '',
    month: s.busiestMonth ? MONTH[s.busiestMonth.month] : '',
    months: JSON.stringify(norm(s.months)),
    hour: s.busiestHourUtc ? `${String(s.busiestHourUtc.hour).padStart(2, '0')}:00 UTC` : '',
    streak: `${s.longestStreakDays} ${s.longestStreakDays === 1 ? 'DAY' : 'DAYS'}`,
    gali_joined: day(g.joined),
    gali_ore: Number(g.gali_ore) > 0 ? fix(g.gali_ore, 3) : '',
    gali_sol: fix(g.gali_sol, 2),
    founder_no: g.founder_no ?? '',
    xp_rank: `#${int(g.xp_rank)}`,
    players: int(g.players),
    personality,
    rank: rank ? int(rank.rank) : '',
    rank_of: rank ? int(rank.of) : '',
    top_pct: rank ? `TOP ${pct}%` : '',
  };
}
