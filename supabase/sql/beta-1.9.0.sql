-- gali.lol/beta: 1.9.0 (versionCode 24) goes live, 1.8.0 becomes old.
-- Replace BUILD_URL with the EAS build page (https://expo.dev/accounts/gali-app/projects/gali/builds/<id>) before running.
begin;

update beta_builds set status = 'old' where version = '1.8.0';

insert into beta_builds (version, version_code, status, released_on, apk_url, headline, notes, focus)
values (
  '1.9.0',
  24,
  'live',
  '2026-10-31',
  'BUILD_URL',
  'Milestone certificates, 25 claim-only gear items and a tidier landscape app',
  '[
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
    "Reach Level 3 and claim your first milestone certificate on the Quest tab",
    "Open Quest and check all 7 slots in the Certificate Collection",
    "Open BAG and switch between Certificates and Achievements",
    "Open the Gear Market, swipe 5 items in SHOWCASE, then switch to GRID",
    "Open Travel and How to play in the lobby: nothing should cover their titles",
    "On ORE Island, check that your level and SOL show in the top bar",
    "Deploy a LITE round from the lobby with the mining chip"
  ]'::jsonb
);

commit;
