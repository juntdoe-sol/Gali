// Local testing only (never deployed, see .assetsignore). The sample wallet's real numbers; any other wallet is not a player.
const VARS = {
  "wallet_short": "PNX9…oKYa",
  "first_date": "1 OCT 2026",
  "rounds": "1,203",
  "sol": "11.73",
  "fav_square": "18",
  "fav_rounds": "1,015",
  "heat": "[0.796,0.851,0.93,0.85,0.844,0.999,0.863,0.844,0.946,0.973,0.903,0.851,0.815,0.863,0.856,0.86,0.965,1,0.964,0.849,0.829,0.882,0.902,0.816,0.893]",
  "ore": "1.244",
  "big_ore": "1.000",
  "big_round": "#457,258",
  "month": "NOVEMBER",
  "months": "[0,0,0,0,0,0,0,0,0,0.166,1,0]",
  "hour": "12:00 UTC",
  "streak": "9 DAYS",
  "gali_joined": "15 OCT 2026",
  "gali_ore": "1.339",
  "gali_sol": "10.77",
  "founder_no": "#0001",
  "xp_rank": "#3",
  "players": "125",
  "personality": "Autopilot all the way, until one round paid out a full ORE.",
  "rank": "9,285",
  "rank_of": "35,960",
  "top_pct": "TOP 26%"
};
const SAMPLE = 'PNX9utQBdEs4W7vMNop4wkuzPEsd84dGbMgFeVcoKYa';
let t0 = 0;
window.__mockApi = async (action, wallet) => {
  await new Promise((r) => setTimeout(r, 500));
  if (wallet !== SAMPLE) return { join: true };
  if (action === 'start' || !t0) t0 = Date.now();
  const read = Math.min(2278, Math.floor((Date.now() - t0) / 15000 * 2278));
  if (new URL(location.href).searchParams.has('slow') && read < 2278) return { status: 'scanning', read, of: 2278 };
  const v = new URL(location.href).searchParams.has('video') ? { landscape: 'https://rckvfpwtdyvvvjqqlffn.supabase.co/storage/v1/object/public/gali-wrapped/PNX9utQBdEs4W7vMNop4wkuzPEsd84dGbMgFeVcoKYa/landscape.mp4', portrait: 'https://rckvfpwtdyvvvjqqlffn.supabase.co/storage/v1/object/public/gali-wrapped/PNX9utQBdEs4W7vMNop4wkuzPEsd84dGbMgFeVcoKYa/portrait.mp4' } : null;
  return { status: 'ready', vars: VARS, video: v };
};
