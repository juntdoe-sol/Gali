// Registers the bot's slash commands in the Gali server.
// Usage: node register.mjs   (reads ~/.gali-discord/env: DISCORD_TOKEN=..., APP_ID=..., GUILD_ID=...)
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

const env = Object.fromEntries(readFileSync(`${homedir()}/.gali-discord/env`, 'utf8').split('\n')
  .map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l.includes('='))
  .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));

const AREAS = ['Lobby', 'ORE Island', 'Autopilot', 'Claims', 'Brawl / Arena', 'Cave Run', 'Arcade', 'Rides', 'Chat / DMs', 'Wallet', 'Audio', 'Controls', 'Other'];
const ch = (pairs) => pairs.map(([value, name]) => ({ name, value }));

const commands = [
  { name: 'bug', description: 'Report a bug in Gali', contexts: [0], options: [
    { type: 3, name: 'severity', description: 'How bad is it?', required: true, choices: ch([['blocker', "Can't play (stuck or crashing)"], ['major', 'Big (something important is broken)'], ['minor', 'Small (annoying but playable)'], ['cosmetic', 'Looks wrong (text, art or layout)']]) },
    { type: 3, name: 'platform', description: 'Where do you play?', required: true, choices: ch([['android', 'Android'], ['desktop', 'Desktop / web'], ['both', 'Both']]) },
    { type: 3, name: 'area', description: 'Which part of the game?', required: false, choices: AREAS.map((a) => ({ name: a, value: a })) },
  ] },
  { name: 'mybugs', description: 'Your bug reports and their status', contexts: [0] },
  { name: 'top', description: 'Top Gali miners', contexts: [0], options: [
    { type: 3, name: 'period', description: 'Which time range', required: false, choices: ch([['day', 'Today'], ['week', 'This week'], ['month', 'This month'], ['all', 'All time']]) },
  ] },
  { name: 'stats', description: 'Gali in numbers', contexts: [0] },
  // Admins only ('0') until the game has the Connect Discord button. Then delete default_member_permissions and run this again.
  { name: 'link', description: 'Connect your Discord to Gali', contexts: [0], default_member_permissions: '0', options: [
    { type: 3, name: 'code', description: 'The code from Connect Discord in the game', required: true, min_length: 8, max_length: 12 },
  ] },
  { name: 'unlink', description: 'Disconnect your Discord from Gali', contexts: [0], default_member_permissions: '0' },
  { name: 'profile', description: 'Gali stats for you or another player', contexts: [0], default_member_permissions: '0', options: [
    { type: 6, name: 'player', description: 'Whose profile (empty = yours)', required: false },
  ] },
  { name: 'help', description: 'What the Gali bot can do', contexts: [0] },
];

const r = await fetch(`https://discord.com/api/v10/applications/${env.APP_ID}/guilds/${env.GUILD_ID}/commands`, {
  method: 'PUT',
  headers: { authorization: `Bot ${env.DISCORD_TOKEN}`, 'content-type': 'application/json' },
  body: JSON.stringify(commands),
});
const j = await r.json();
console.log(r.ok ? `Registered: ${j.map((c) => '/' + c.name).join(' ')}` : `Failed ${r.status}: ${j.message}`);
