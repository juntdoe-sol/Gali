// Slide 9: one "miner personality" line, written by Claude from the cached stats. One call per wallet, cached with
// the stats, so a video never costs more than this line. Needs the Supabase secret ANTHROPIC_API_KEY.
import Anthropic from 'npm:@anthropic-ai/sdk';

const SYSTEM = `You write one line for a player's "ORE Wrapped 2026" video. ORE is a Solana mining game played on a 5x5 board of squares; each round (about a minute) miners deploy SOL on squares and one square wins. Gali is a pixel game that mines ORE.
Write ONE playful miner-personality line in English, 6 to 14 words, like a title the player would be proud to share ("The Night-Shift Grinder: never met a square you didn't like.").
Rules: use only the facts given; never invent or change a number, and use at most one number; no emoji, no hashtags, no quotes around the line; no financial advice, no talk of profit or losses; nothing negative about the player. Reply with the line only.`;

export type PersonalityFacts = {
  rounds: number; solDeployed: number; favSquare: number | null; allSquares: boolean; fullBoardShare: number;
  busiestMonth: string | null; busiestHourUtc: number | null; longestStreakDays: number; activeDays: number;
  autopilotShare: number; ore: number; biggestRoundOre: number | null; galiRounds: number; foundingMiner: boolean;
};

export async function personalityLine(facts: PersonalityFacts): Promise<string> {
  const client = new Anthropic(); // ANTHROPIC_API_KEY from the function's secrets
  const res = await client.beta.messages.create({
    model: 'claude-opus-5-5',
    max_tokens: 2000,
    output_config: { effort: 'low' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM,
    messages: [{ role: 'user', content: `Facts (2026, times in UTC):\n${JSON.stringify(facts, null, 1)}` }],
  } as never) as unknown as { stop_reason: string; content: { type: string; text?: string }[] };
  if (res.stop_reason === 'refusal') throw new Error('refused');
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').replace(/\s+/g, ' ').trim().replace(/^["“]|["”]$/g, '');
  // the line is drawn at a fixed size: refuse anything that would not fit rather than shrink it
  if (!text || text.split(' ').length > 16 || text.length > 110) throw new Error('line too long');
  return text;
}
