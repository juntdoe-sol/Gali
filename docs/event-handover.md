# gali.lol/event: handover

The Gali Tester Cup is a 16-player Fight Club knockout for testers. Testers sign up in the game, results are recorded automatically, and the event is streamed live.

## Status, 23 Nov

| Part | State |
|---|---|
| Database: cup, bracket, auto results, stream tables | **Live** |
| gali.lol/event page | **Live** |
| Game: Tester Cup card in Fight Club | **Live** (web); next APK for Android |
| Gali Ops: Tester Cup tab (host controls) | **Live** |
| Stream function (`stage`) | **Live** |
| Gali Ops Studio (SMS's streaming desk) | **Live** |
| Belt NFT | Art done (`event/img/belt.png`); minting not built |
| Date | Not set |

## Prizes (on the Cup tab)

| Place | Prizes |
|---|---|
| 1st | ORE, SKR, NUGS, Belt NFT, 10 free mints |
| 2nd | ORE, SKR, NUGS, 5 free mints |
| 3rd | ORE, SKR, NUGS, 2 free mints |
| Every fighter | NUGS, 1 free mint |

Amounts aren't set yet; the page says more prizes are coming.

## How it works

1. **Sign up:** a tester opens Gali, goes to Fight Club, and on the **Tester Cup** card types their X handle and presses **Join**. The first 16 play; anyone after that is an alternate.
2. **Draw:** a host opens Gali Ops → Testers → **Tester Cup** and presses **Close sign-ups and draw the bracket**. Seeds go by Fight Club rating; empty spots become byes.
3. **Play:** each match has its own private room code. Both players press **PLAY CUP MATCH** on the card. A finished fight between those two counts by itself. The round of 16 and quarterfinals are one fight; the semifinals and final are best of 3.
4. **Fix:** for a no-show or disconnect, a host sets the winner by hand in the Tester Cup tab.
5. **Watch:** gali.lol/event shows the roster, the bracket and the stream, and updates on its own.

## Host checklist

- Set the date and time, in UTC, in the Tester Cup tab, then Save.
- Close sign-ups when ready. Reopening clears the whole bracket.
- Streaming: SMS goes live from Gali Ops → Testers → **Studio**. Viewers watch on gali.lol/event with no install, up to 20 at once.
  - Open the game in its own browser window, then press **Share game screen** and pick that window, with "share audio" ticked.
  - **Mic** and **Camera** buttons: the camera shows as a round face bubble, bottom right.
  - **On stage**: pick the match, and the overlay shows both X handles, the round and the live score.
  - **Scenes**: Game, Starting soon (with the belt), Be right back.
  - Press **Go live**; the chat and viewer count sit beside the preview. Keep the Studio tab open while live.

## Where things are

| What | Where |
|---|---|
| Page | `deploy/gali-lol/site/event/` (deploy: `npx wrangler deploy` in `deploy/gali-lol`) |
| Page art | `event/img/`: cage, rooftop, chopshop (rendered from the game's stage code), belt |
| Bracket SQL | `supabase/sql/tester-cup.sql` (`cup_*` tables and functions; results through a trigger on `fc_results`) |
| Stream SQL | `supabase/sql/stage-stream.sql` |
| Stream server | `supabase/functions/stage` (deploy with `--no-verify-jwt`) |
| Game sign-up | `app/src/game/cup.ts`, `app/src/ui/CupCard.tsx`; `play` function actions `cup`, `cupjoin`, `cupleave` |
| Host actions | `team` function: `cup-get`, `cup-save`, `cup-seed`, `cup-reopen`, `cup-winner` |
| Admin UI | `admin-live/index.html`: Tester Cup and Studio tabs; Studio art and fonts in `admin-live/dist/studio/` |

## Open items

- Run a live test stream with SMS before fight night.
- Pick the date.
- Mint the belt NFT for the champion.
- Test a real cup match end to end with two players.
- OBS streaming: waiting on SMS (options: Realtime WHIP, Cloudflare Stream, or OBS Virtual Camera into Studio).
