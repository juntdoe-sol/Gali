# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Crypto gamers on Solana: people who like web3 games, may not mine yet, and land on gali.lol from X, TikTok or a friend's miner card. They decide in seconds whether Gali is a real game worth joining.

## Product Purpose
gali.lol is the public site for Gali, a pixel-art mining game on Solana (ORE). The game is in closed beta; the site's job is to make visitors join the waitlist and share their miner card. Success is waitlist signups and shared cards.

## Positioning
Gali is a living multiplayer pixel world built on ORE mining: a lobby where miners chat, dance, ride carts and fight, Ore Island where each round one spot hits, Fight Club, Cave Run and arcade games. Not a mining dashboard: a game.

## Operating Context
Visitors arrive mostly on phones from X and TikTok links. The beta is closed: the public site must never offer a way to play the beta. Site is static HTML on a Cloudflare Worker (deploy/gali-lol, `npx wrangler deploy`), never on Bounded.

## Capabilities and Constraints
- Redesign scope is visual and UX only. Every piece of text and information on the current gali.lol stays exactly as it is (user, 2026-11-23).
- Must keep: the waitlist form and the shareable miner card (GIF/PNG, post on X), the game clips (Fight Club, ORE Island, The lobby, Cave Run), the crew section with dig-up portraits, live tester reviews, music, Gali TV link, Gali Mines (Roblox) side game.
- The background may run the real game engines (lobby engine bundle, Ore Island scene).
- English only. Times in UTC.

## Brand Commitments
- Official logo (since 2026-11-20): the pixel gold GALI with the white-ring A-mark. The flat ring wordmark and the 3D gold logo are retired everywhere.
- Colours: gold #ffcf4a, Solana green #14f195, teal #3ee6ff, deep navy #070d20. Fonts: Jersey 15 (display), Pixelify Sans (body), Silkscreen (tiny tags).

## Evidence on Hand
- Hackathon: Winner, Solana Mobile Clock In hackathon, and ORE Track; Colosseum Crypto World's Fair submission.
- Live waitlist count and beta tester reviews (Supabase). Beta tester count RPC does not exist yet.
- Real game clips in site/game/, team portraits in site/team/, game atlas and engines in app/src.

## Product Principles
- Show the game, not claims about it.
- One clear action: join the waitlist, then share the card.
- Every visual comes from the game's own world.
