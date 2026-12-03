-- gali.lol/beta: 1.9.0 (versionCode 24) goes live, 1.8.0 becomes old. Includes Gali Fightclub.
-- Replace BUILD_URL with the EAS build page (https://expo.dev/accounts/gali-app/projects/gali/builds/<id>) before running.
-- Use this instead of beta-1.9.0.sql (same row, with the Fightclub notes and test quests added).
begin;

update beta_builds set status = 'old' where version = '1.8.0';

insert into beta_builds (version, version_code, status, released_on, apk_url, headline, notes, focus)
values (
  '1.9.0',
  24,
  'live',
  '2026-11-01',
  'BUILD_URL',
  'Gali Fightclub, milestone certificates and a tidier landscape app',
  '[
    {"tag": "new", "text": "Gali Fightclub replaces the old arena: knock miners out of the ring, 3 lives each, 1v1 or free for all, online or against bots."},
    {"tag": "new", "text": "Three underground stages, picked at random: The Ore Pit, Crystal Grotto and The Refinery."},
    {"tag": "new", "text": "Special moves: fill your meter and press SP. Your weapon decides which one you get."},
    {"tag": "new", "text": "Fightclub rank from Copper to Diamond, moved by online matches. See the FIGHTCLUB board in Ranks."},
    {"tag": "new", "text": "Private rooms: make a 4-letter code and fight your friends."},
    {"tag": "new", "text": "Mine while you fight: the round chip and DEPLOY panel work inside the Fightclub."},
    {"tag": "new", "text": "Milestone certificates for Levels 3, 6, 10, 15, 20 and 30: soulbound NFTs you claim on the Quest tab."},
    {"tag": "new", "text": "25 claim-only gear items: Baby Steps Boots at Level 3, the Six Pack Tee at Level 6, a Rare pair of shoes at Level 15 and a Legendary outfit at Level 30."},
    {"tag": "new", "text": "Certificate Collection on the Quest tab: all 7 certificates in one place."},
    {"tag": "new", "text": "BAG has Certificates and Achievements tabs that show what you own and have unlocked."},
    {"tag": "change", "text": "Gear Market fills the screen in landscape: the item and its details side by side, with SHOWCASE and GRID in the header."},
    {"tag": "change", "text": "The ORE Island top bar keeps your level and SOL in view on narrow phones."},
    {"tag": "fix", "text": "The live round chip no longer covers the name, How to play and Travel windows."},
    {"tag": "fix", "text": "The PROFILE button at the bottom of the left rail is no longer cut off on short screens."},
    {"tag": "fix", "text": "The Real SOL notice fits on the screen without scrolling to its button."},
    {"tag": "fix", "text": "The island says Tap spots, not Click spots."}
  ]'::jsonb,
  '[
    "Walk into the Gali Fightclub mine door in the lobby and win a match against bots",
    "Fill your meter and land your special move",
    "Play an online 1v1 with another tester and check your rank on the results screen",
    "Make a private room, share the code and fight a friend",
    "Grab a ledge after you get knocked off, then climb back up",
    "Deploy a round from the mining chip during a fight",
    "Reach Level 3 and claim your first milestone certificate on the Quest tab",
    "Open BAG and switch between Certificates and Achievements"
  ]'::jsonb
);

commit;
