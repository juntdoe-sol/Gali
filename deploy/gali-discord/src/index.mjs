// Gali Discord bot: slash commands over HTTP (interactions endpoint) + a cron job every minute.
// /bug files into Supabase beta_bugs (source 'discord'), the same board the admin Bugs tab shows.
// Secrets (wrangler secret): DISCORD_TOKEN, BOT_DB_TOKEN, SUPABASE_KEY (anon), ANTHROPIC_API_KEY. Vars: see wrangler.jsonc.
import { aiChat } from './chat.mjs';

const API = 'https://discord.com/api/v10';
const NO_PINGS = { parse: [] };
const GOLD = 0xf2c14e, RED = 0xe5484d, GREEN = 0x46c97b;

const STATUS = { new: 'New', confirmed: 'Seen by the team', fixing: 'Being fixed', fixed: 'Fixed', wontfix: "Won't fix", duplicate: 'Duplicate', cantrepro: "Can't reproduce", notabug: 'Not a bug' };
const SEV = { blocker: "Can't play", major: 'Big', minor: 'Small', cosmetic: 'Looks wrong' };
const PLAT = { android: 'Android', desktop: 'Desktop / web', both: 'Both' };

// ---------- helpers ----------
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const say = (content, extra = {}) => json({ type: 4, data: { content, flags: 64, allowed_mentions: NO_PINGS, ...extra } });
const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const fmt = (n) => Number(n || 0).toLocaleString('en-US');

function hexToBytes(hex) { const a = new Uint8Array(hex.length / 2); for (let i = 0; i < a.length; i++) a[i] = parseInt(hex.substr(i * 2, 2), 16); return a; }

async function verify(req, env, body) {
  const sig = req.headers.get('x-signature-ed25519'), ts = req.headers.get('x-signature-timestamp');
  if (!sig || !ts) return false;
  try {
    const key = await crypto.subtle.importKey('raw', hexToBytes(env.DISCORD_PUBLIC_KEY), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify('Ed25519', key, hexToBytes(sig), new TextEncoder().encode(ts + body));
  } catch { return false; }
}

async function rpc(env, fn, args = {}) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: env.SUPABASE_KEY, authorization: `Bearer ${env.SUPABASE_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(j?.message || `Database error ${r.status}`);
  return j;
}
const botRpc = (env, fn, args = {}) => rpc(env, fn, { p_token: env.BOT_DB_TOKEN, ...args });

async function discord(env, method, path, body) {
  const r = await fetch(API + path, {
    method,
    headers: { authorization: `Bot ${env.DISCORD_TOKEN}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) throw new Error(`Discord ${r.status}: ${j?.message || ''}`);
  return j;
}
const post = (env, channel, msg) => discord(env, 'POST', `/channels/${channel}/messages`, { allowed_mentions: NO_PINGS, ...msg });

// ---------- slash commands ----------
async function onCommand(i, env, ctx) {
  const name = i.data.name, opt = Object.fromEntries((i.data.options || []).map((o) => [o.name, o.value]));
  const user = i.member?.user || i.user;

  if (name === 'bug') {
    if (env.TICKET_CHANNEL && i.channel_id !== env.TICKET_CHANNEL) return say(`Report bugs in <#${env.TICKET_CHANNEL}>. Every report is listed in <#${env.BUG_CHANNEL}>.`);
    const id = `bug:${opt.severity}:${opt.platform}:${opt.area || 'Other'}`;
    return json({ type: 9, data: {
      custom_id: id, title: 'Report a Gali bug',
      components: [
        { type: 1, components: [{ type: 4, custom_id: 'title', label: 'Short title', style: 1, min_length: 4, max_length: 90, placeholder: 'e.g. Claim button does nothing', required: true }] },
        { type: 1, components: [{ type: 4, custom_id: 'details', label: 'What happened? Steps to make it happen again', style: 2, min_length: 10, max_length: 2000, placeholder: '1. Open ORE Island  2. Tap Claim  3. Nothing happens', required: true }] },
      ],
    } });
  }

  if (name === 'mybugs') {
    const rows = await botRpc(env, 'discord_my_bugs', { p_user_id: user.id });
    if (!rows?.length) return say('You have not reported any bugs here yet. Use `/bug` to report one.');
    const lines = rows.map((b) => `**#${b.id}** ${clip(b.title, 60)} · ${STATUS[b.status] || b.status}${b.fixed_in ? ` in ${b.fixed_in}` : ''}`);
    return say('', { embeds: [{ title: 'Your bug reports', description: lines.join('\n'), color: GOLD }] });
  }

  if (name === 'top') {
    const period = ['day', 'week', 'month', 'all'].includes(opt.period) ? opt.period : 'week';
    const rows = await rpc(env, 'gali_miner_ranks', { p_period: period, p_limit: 10 });
    const label = { day: 'today', week: 'this week', month: 'this month', all: 'all time' }[period];
    const medal = ['🥇', '🥈', '🥉'];
    const lines = (rows || []).map((r, n) => `${medal[n] || `**${n + 1}.**`} ${clip(r.name || r.wallet.slice(0, 4) + '…' + r.wallet.slice(-4), 24)} · Lv ${r.level} · ${fmt(r.gain)} XP`);
    return json({ type: 4, data: { allowed_mentions: NO_PINGS, embeds: [{ title: `Top miners ${label}`, description: lines.join('\n') || 'Nobody yet. Go mine!', color: GOLD, footer: { text: 'gali.lol' } }] } });
  }

  if (name === 'stats') {
    const s = await rpc(env, 'discord_stats');
    const fields = [
      { name: 'Miners', value: fmt(s.miners), inline: true },
      { name: 'Active this week', value: fmt(s.active_week), inline: true },
      { name: 'ORE mined', value: fmt(s.ore), inline: true },
      { name: 'Bugs fixed', value: fmt(s.bugs_fixed), inline: true },
      { name: 'Bugs open', value: fmt(s.bugs_open), inline: true },
    ];
    if (s.build) fields.push({ name: 'Latest version', value: `${s.build.version}${s.build.headline ? ` · ${clip(s.build.headline, 80)}` : ''}`, inline: false });
    return json({ type: 4, data: { allowed_mentions: NO_PINGS, embeds: [{ title: 'Gali in numbers', fields, color: GOLD, footer: { text: 'gali.lol' } }] } });
  }

  // connect Discord to Gali (sql/discord-link.sql): the code comes from the game
  if (name === 'link') {
    const r = await botRpc(env, 'discord_link', { p_user_id: user.id, p_name: user.global_name || user.username, p_code: String(opt.code || '') });
    if (r?.error) return say(r.error);
    ctx.waitUntil(roleSync(env, user.id).catch((e) => console.log('role sync failed', e.message)));
    return say(`Connected to **${clip(r.name || 'your Gali miner', 24)}**. ⛏️ You get the **Miner** role${r.founding ? ' and the **Founding Miner** role' : ''} in a moment. See your stats with \`/profile\`.`);
  }

  if (name === 'unlink') {
    const ok = await botRpc(env, 'discord_unlink', { p_user_id: user.id });
    if (ok) ctx.waitUntil(roleSync(env, user.id).catch((e) => console.log('role sync failed', e.message)));
    return say(ok ? 'Disconnected from Gali. The roles this bot gave you will be removed.' : 'Your Discord is not connected to Gali.');
  }

  if (name === 'profile') {
    const who = opt.player || user.id;
    const p = await botRpc(env, 'discord_profile', { p_user_id: who });
    if (!p) return say(who === user.id ? 'Your Discord is not connected yet. In Gali, tap Connect Discord, then type `/link` with your code.' : 'That player has not connected Gali yet.');
    return json({ type: 4, data: { allowed_mentions: NO_PINGS, embeds: [{
      title: clip(p.name || 'Gali miner', 24), description: `<@${who}>${p.founding ? ' · Founding Miner' : ''}`, color: GOLD,
      fields: [
        { name: 'Level', value: fmt(p.level), inline: true }, { name: 'XP', value: fmt(p.xp), inline: true }, { name: 'Rank', value: `#${fmt(p.rank)}`, inline: true },
        { name: 'Mining since', value: `<t:${Math.floor(Date.parse(p.first_seen) / 1000)}:D>`, inline: true },
      ], footer: { text: 'gali.lol' },
    }] } });
  }

  if (name === 'help') {
    return say([
      '**Gali bot**',
      env.TICKET_CHANNEL ? `Report a bug in <#${env.TICKET_CHANNEL}>. The team sees it and you get a DM when it changes.` : '`/bug`  report a bug. The team sees it and you get a DM when it changes.',
      '`/mybugs`  your reports and their status',
      '`/top`  top miners (today, week, month, all time)',
      '`/stats`  Gali in numbers',
      'Play at https://gali.lol',
    ].join('\n'));
  }
  return say('Unknown command.');
}

// ---------- modal submit: /bug form ----------
// The panel's form: dropdowns (Label + string select) and text inputs in one modal.
const AREAS = ['Lobby', 'ORE Island', 'Autopilot', 'Claims', 'Brawl / Arena', 'Cave Run', 'Arcade', 'Rides', 'Chat / DMs', 'Wallet', 'Audio', 'Controls', 'Other'];
const pick = (id, label, options) => ({ type: 18, label, component: { type: 3, custom_id: id, required: true, options } });
const BUG_FORM = {
  custom_id: 'bugform', title: 'Report a Gali bug',
  components: [
    pick('severity', 'How bad is it?', Object.entries({ blocker: "Can't play (stuck or crashing)", major: 'Big (something important is broken)', minor: 'Small (annoying but playable)', cosmetic: 'Looks wrong (text, art or layout)' }).map(([value, label]) => ({ value, label }))),
    pick('platform', 'Where do you play?', Object.entries(PLAT).map(([value, label]) => ({ value, label }))),
    pick('area', 'Which part of the game?', AREAS.map((a) => ({ value: a, label: a }))),
    { type: 18, label: 'Short title', component: { type: 4, custom_id: 'title', style: 1, min_length: 4, max_length: 90, placeholder: 'e.g. Claim button does nothing', required: true } },
    { type: 18, label: 'What happened?', description: 'Steps to make it happen again', component: { type: 4, custom_id: 'details', style: 2, min_length: 10, max_length: 2000, placeholder: '1. Open ORE Island  2. Tap Claim  3. Nothing happens', required: true } },
  ],
};

async function onModal(i, env, ctx) {
  // every input, whichever way Discord nests it (action row or label)
  const inputs = {};
  const walk = (c) => { if (!c) return; if (c.custom_id) inputs[c.custom_id] = c.values ? c.values[0] : c.value; (c.components || []).forEach(walk); walk(c.component); };
  (i.data.components || []).forEach(walk);
  let severity, platform, area;
  if (i.data.custom_id === 'bugform') ({ severity, platform, area } = inputs);
  else {
    const [kind, sev, plat, ...areaParts] = i.data.custom_id.split(':');
    if (kind !== 'bug') return say('Unknown form.');
    severity = sev; platform = plat; area = areaParts.join(':');
  }
  const val = (id) => inputs[id] || '';
  const user = i.member?.user || i.user;
  const title = val('title'), details = val('details');
  let id;
  try {
    id = await botRpc(env, 'discord_report_bug', {
      p_user_id: user.id, p_name: user.global_name || user.username, p_platform: platform,
      p_area: area, p_severity: severity, p_title: title, p_details: details,
    });
  } catch (e) { return say(`Could not send: ${clip(e.message, 200)}`); }

  if (env.BUG_CHANNEL) ctx.waitUntil(post(env, env.BUG_CHANNEL, {
    embeds: [{
      title: clip(`#${id} ${title}`, 250), description: clip(details, 1500), color: severity === 'blocker' ? RED : GOLD,
      fields: [
        { name: 'How bad', value: SEV[severity] || severity, inline: true },
        { name: 'Where', value: clip(area, 60), inline: true },
        { name: 'Platform', value: PLAT[platform] || platform, inline: true },
      ],
      footer: { text: `Reported by ${clip(user.global_name || user.username, 40)} · Status: New` },
    }],
    components: [{ type: 1, components: [{ type: 2, style: 2, custom_id: `metoo:${id}`, label: 'Me too', emoji: { name: '🙋' } }] }],
  }).catch((e) => console.log('bug post failed', e.message)));

  return say(`Thanks! Bug **#${id}** is with the team. You'll get a DM when its status changes. See your reports with \`/mybugs\`.`);
}

// ---------- buttons ----------
async function onButton(i, env) {
  if (i.data.custom_id === 'bugpanel') return json({ type: 9, data: BUG_FORM });
  const [kind, raw] = i.data.custom_id.split(':');
  if (kind !== 'metoo') return json({ type: 6 });
  const user = i.member?.user || i.user;
  const n = await botRpc(env, 'discord_me_too', { p_bug: Number(raw), p_user_id: user.id });
  return json({ type: 7, data: { components: [{ type: 1, components: [{ type: 2, style: 2, custom_id: `metoo:${raw}`, label: `Me too · ${n}`, emoji: { name: '🙋' } }] }] } });
}

// ---------- cron: posts, bug status DMs, new releases ----------
// x.com / twitter.com status links show a full preview (text, image, video) through fixupx.com
const xPreview = (url) => url.replace(/^https:\/\/(www\.|mobile\.)?(x|twitter)\.com\//i, 'https://fixupx.com/');

async function duePosts(env) {
  const rows = await botRpc(env, 'discord_due_posts');
  for (const p of rows || []) {
    const ch = p.channel === 'x' ? (env.X_CHANNEL || env.ANNOUNCE_CHANNEL)
      : p.channel === 'events' ? (env.EVENTS_CHANNEL || env.ANNOUNCE_CHANNEL) : env.ANNOUNCE_CHANNEL;
    // text, then the link and a video link on their own lines (Discord previews them); an image goes in an embed
    const lines = [(p.ping ? '@everyone ' : '') + (p.text || ''), p.link ? xPreview(p.link) : '', p.media_type === 'video' ? p.media_url : ''].filter((x) => x.trim());
    try {
      await post(env, ch, {
        content: clip(lines.join('\n'), 2000),
        embeds: p.media_type === 'image' ? [{ image: { url: p.media_url }, color: GOLD }] : [],
        allowed_mentions: p.ping ? { parse: ['everyone'] } : NO_PINGS,
      });
    } catch (e) { await botRpc(env, 'discord_post_failed', { p_id: p.id, p_error: e.message }).catch(() => {}); }
  }
}

// #x-posts: new @Gali_Game posts, read from X's public embed feed every 5 minutes. X often refuses this feed;
// then it simply tries again later (admin can always post an X link by hand).
async function xFeed(env, state) {
  if (!env.X_CHANNEL || !env.X_HANDLE) return {};
  if (Date.now() - (state.x_checked || 0) < 5 * 60_000) return {};
  const patch = { x_checked: Date.now() };
  const r = await fetch(`https://syndication.twitter.com/srv/timeline-profile/screen-name/${env.X_HANDLE}`, {
    headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', accept: 'text/html' },
  }).catch(() => null);
  if (!r?.ok) return { ...patch, x_status: `feed ${r?.status ?? 'error'}` };
  const m = (await r.text()).match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  let tweets = [];
  try {
    tweets = (JSON.parse(m[1]).props.pageProps.timeline.entries || [])
      .map((e) => e?.content?.tweet).filter((t) => t?.id_str && t.user?.screen_name?.toLowerCase() === env.X_HANDLE.toLowerCase());
  } catch { return { ...patch, x_status: 'feed unreadable' }; }
  if (!tweets.length) return { ...patch, x_status: 'feed empty' };
  const ids = tweets.map((t) => BigInt(t.id_str)).sort((a, b) => (a < b ? -1 : 1));
  const newest = String(ids[ids.length - 1]);
  if (!state.x_last) return { ...patch, x_last: newest, x_status: 'ok, started' }; // first run: start from now
  const fresh = ids.filter((id) => id > BigInt(state.x_last)).slice(-5);
  for (const id of fresh) await post(env, env.X_CHANNEL, { content: `https://fixupx.com/${env.X_HANDLE}/status/${id}` });
  return { ...patch, x_last: newest, x_status: `ok, posted ${fresh.length}` };
}

async function bugChanges(env) {
  const rows = await botRpc(env, 'discord_bug_changes');
  for (const b of rows || []) {
    const fixed = b.status === 'fixed';
    const msg = {
      embeds: [{
        title: clip(`Bug #${b.id ?? b.bug_id}: ${b.title}`, 250),
        description: [`Status: **${STATUS[b.status] || b.status}**${b.fixed_in ? ` in version ${b.fixed_in}` : ''}`, b.team_note ? `Team note: ${clip(b.team_note, 600)}` : ''].filter(Boolean).join('\n'),
        color: fixed ? GREEN : GOLD, footer: { text: 'Thanks for helping make Gali better' },
      }],
    };
    try {
      const dm = await discord(env, 'POST', '/users/@me/channels', { recipient_id: b.discord_user_id });
      await post(env, dm.id, msg);
    } catch {
      // DMs closed: tell them in #bugs instead
      if (env.BUG_CHANNEL) await post(env, env.BUG_CHANNEL, { content: `<@${b.discord_user_id}> update on your report:`, allowed_mentions: { users: [b.discord_user_id] }, ...msg }).catch(() => {});
    }
  }
}

// Gives Miner / Founding Miner to linked players and takes back what this bot gave after an unlink.
// Runs right after /link and /unlink, and every minute for what failed or changed (each player at most every 15 min).
async function roleSync(env, userId = null) {
  const rows = await botRpc(env, 'discord_role_work', { p_user_id: userId });
  for (const w of rows || []) {
    const path = `/guilds/${env.GUILD_ID}/members/${w.discord_user_id}`;
    const want = [['miner', env.MINER_ROLE], ['founding', env.FOUNDING_ROLE]].filter(([k]) => w[k]);
    try {
      const member = await discord(env, 'GET', path);
      const got = {};
      for (const [k, role] of want) {
        const has = member.roles.includes(role);
        if (w.kind === 'add') { if (!has) await discord(env, 'PUT', `${path}/roles/${role}`); got[`p_${k}`] = has ? 'had' : 'bot'; }
        else if (has) await discord(env, 'DELETE', `${path}/roles/${role}`);
      }
      await botRpc(env, 'discord_role_done', { p_user_id: w.discord_user_id, p_kind: w.kind, ...got });
    } catch (e) {
      // left the server: nothing to take back
      if (w.kind === 'remove' && /^Discord 404/.test(e.message)) await botRpc(env, 'discord_role_done', { p_user_id: w.discord_user_id, p_kind: 'remove' });
      else console.log('role change failed', w.kind, e.message);
    }
  }
}

async function newRelease(env, state) {
  const s = await rpc(env, 'discord_stats');
  const v = s?.build?.version;
  if (!v || v === state.last_build) return {};
  if (state.last_build && env.ANNOUNCE_CHANNEL) {
    const tag = { new: '🆕', fix: '🛠️', change: '🔄' };
    const notes = (s.build.notes || []).slice(0, 15).map((n) => `${tag[n.tag] || '•'} ${clip(n.text, 180)}`).join('\n');
    await post(env, env.ANNOUNCE_CHANNEL, { embeds: [{
      title: clip(`Gali ${v} is out${s.build.headline ? `: ${s.build.headline}` : ''}`, 250),
      description: clip(notes || 'Update now at https://gali.lol', 3500), url: 'https://gali.lol', color: GREEN,
    }] });
  }
  return { last_build: v };
}

// #market: NFT mints and Market buys since the last run
const MARKET = {
  cert: (e) => `🏅 **${e.who}** minted a **${e.item}** NFT`,
  milestone: (e) => `🎖️ **${e.who}** minted a **${e.item}** NFT`,
  nugs: (e) => `💰 **${e.who}** bought **${e.item}**${e.amount ? ` (${e.amount})` : ''}`,
  card: (e) => `🃏 **${e.who}** bought a **${e.item}**`,
  skill: (e) => `🥊 **${e.who}** learned the **${e.item.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}** skill${e.amount ? ` for ${e.amount}` : ''}`,
};
async function marketFeed(env, state) {
  if (!env.MARKET_CHANNEL) return {};
  if (!state.market_after) return { market_after: new Date().toISOString() }; // first run: start from now
  const rows = await botRpc(env, 'discord_market_events', { p_after: state.market_after });
  if (!rows?.length) return {};
  const lines = rows.map((e) => {
    const line = (MARKET[e.kind] || ((x) => `• ${x.who}: ${x.item}`))({ ...e, who: clip(e.who, 24) });
    return e.asset ? `${line} · [view](https://solscan.io/token/${e.asset})` : line;
  });
  await post(env, env.MARKET_CHANNEL, { embeds: [{ description: clip(lines.join('\n'), 4000), color: GOLD, footer: { text: 'Gali Market' } }] });
  return { market_after: rows[rows.length - 1].at };
}

// #GaliTV: each newly published video once
const TV_FILES = 'https://rckvfpwtdyvvvjqqlffn.supabase.co/storage/v1/object/public/gali-tv/';
async function tvFeed(env, state) {
  if (!env.TV_CHANNEL) return {};
  if (!state.tv_ready) { await botRpc(env, 'discord_tv_new', { p_init: true }); return { tv_ready: true }; }
  const rows = await botRpc(env, 'discord_tv_new');
  for (const v of rows || []) {
    const show = v.series === 'cartoon' ? `Gali cartoon · Episode ${v.episode ?? ''}`.trim() : v.series === 'fan' ? 'Fan video' : 'Gali TV';
    await post(env, env.TV_CHANNEL, { embeds: [{
      author: { name: show }, title: clip(v.title, 250), url: `https://tv.gali.lol/?v=${v.id}`,
      description: clip([v.description, v.credit ? `By ${v.credit}` : ''].filter(Boolean).join('\n'), 600) || undefined,
      image: v.poster_path ? { url: TV_FILES + v.poster_path } : undefined, color: 0x8b5cf6, footer: { text: 'Watch on tv.gali.lol' },
    }] });
  }
  return {};
}

// #open-ticket: one pinned "Report a bug" panel (posted again if someone deletes it)
async function bugPanel(env, state) {
  if (!env.TICKET_CHANNEL) return {};
  if (state.panel_msg && state.panel_ch === env.TICKET_CHANNEL) {
    const r = await fetch(`${API}/channels/${env.TICKET_CHANNEL}/messages/${state.panel_msg}`, { headers: { authorization: `Bot ${env.DISCORD_TOKEN}` } });
    if (r.ok || r.status !== 404) return {};
  }
  const m = await post(env, env.TICKET_CHANNEL, {
    embeds: [{
      title: 'Found a bug in Gali?',
      description: `Tap **Report a bug**, pick how bad it is, and tell us what happened. The team sees it right away, and you get a DM when it changes.\n\nEvery report is listed in <#${env.BUG_CHANNEL}>. Check your own with \`/mybugs\`.`,
      color: GOLD,
    }],
    components: [{ type: 1, components: [{ type: 2, style: 1, custom_id: 'bugpanel', label: 'Report a bug', emoji: { name: '🐞' } }] }],
  });
  await discord(env, 'PUT', `/channels/${env.TICKET_CHANNEL}/pins/${m.id}`).catch(() => {});
  return { panel_msg: m.id, panel_ch: env.TICKET_CHANNEL };
}

// ---------- uptime: the team channel hears when a Gali service goes down or comes back ----------
// Checked every 2 minutes; a service counts as down after 2 failed checks in a row, so one slow answer never alerts.
const UPTIME = [
  ['gali.lol', () => fetch('https://gali.lol/', { method: 'HEAD' })],
  ['play.gali.lol (web game)', () => fetch('https://play.gali.lol/', { method: 'HEAD' })],
  ['admin.gali.lol', () => fetch('https://admin.gali.lol/', { method: 'HEAD' })],
  ['relay.gali.lol (chat, lobby, ORE feed)', () => fetch('https://relay.gali.lol/health')],
  ['api.gali.lol arcade', () => fetch('https://api.gali.lol/games', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"config"}' })],
  ['api.gali.lol RPC', () => fetch('https://api.gali.lol/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"getLatestBlockhash","params":[{"commitment":"confirmed"}]}' }).then(async (r) => (r.ok && (await r.json()).result ? r : { ok: false, status: 'no result' }))],
  ['Supabase database', () => fetch(`${'https://rckvfpwtdyvvvjqqlffn.supabase.co'}/rest/v1/rpc/waitlist_count`, { method: 'POST', headers: { apikey: env_key, 'content-type': 'application/json' }, body: '{}' })],
];
let env_key = '';
async function uptime(env, state) {
  if (!env.ALERT_CHANNEL) return {};
  const now = Date.now();
  if (state.up_at && now - state.up_at < 115_000) return {};
  env_key = env.SUPABASE_KEY || '';
  const fails = { ...(state.up_fails || {}) };
  const down = { ...(state.up_down || {}) };
  await Promise.all(UPTIME.map(async ([name, check]) => {
    let ok = false, why = '';
    try {
      const r = await Promise.race([check(), new Promise((_, no) => setTimeout(() => no(new Error('timed out after 15 s')), 15_000))]);
      ok = Boolean(r.ok);
      why = ok ? '' : `answered ${r.status}`;
    } catch (e) { why = String(e.message || e).slice(0, 120); }
    if (ok) {
      fails[name] = 0;
      if (down[name]) {
        const mins = Math.max(1, Math.round((now - down[name]) / 60_000));
        delete down[name];
        await post(env, env.ALERT_CHANNEL, { content: `✅ **${name}** is back up (down about ${mins} min).` }).catch(() => {});
      }
    } else {
      fails[name] = (fails[name] || 0) + 1;
      if (fails[name] === 2 && !down[name]) {
        down[name] = now;
        await discord(env, 'POST', `/channels/${env.ALERT_CHANNEL}/messages`, { content: `@here 🔴 **${name}** is down: ${why}.`, allowed_mentions: { parse: ['everyone'] } }).catch(() => {});
      }
    }
  }));
  return { up_at: now, up_fails: fails, up_down: down };
}

async function cron(env) {
  const tasks = [duePosts(env), bugChanges(env), roleSync(env)];
  const state = (await botRpc(env, 'discord_state').catch(() => null)) || {};
  const patch = {};
  for (const r of await Promise.allSettled([...tasks, newRelease(env, state), marketFeed(env, state), tvFeed(env, state), bugPanel(env, state), uptime(env, state), xFeed(env, state), aiChat(env, state, { discord, rpc })])) {
    if (r.status === 'rejected') console.log('cron task failed', r.reason?.message);
    else if (r.value && typeof r.value === 'object') Object.assign(patch, r.value);
  }
  if (Object.keys(patch).length) await botRpc(env, 'discord_state', { p_patch: patch });
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === 'GET') return new Response('Gali Discord bot is running.');
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    const body = await req.text();
    if (!(await verify(req, env, body))) return new Response('Bad signature', { status: 401 });
    const i = JSON.parse(body);
    try {
      if (i.type === 1) return json({ type: 1 });
      if (i.guild_id && env.GUILD_ID && i.guild_id !== env.GUILD_ID) return say('This bot only works in the Gali server.');
      if (i.type === 2) return await onCommand(i, env, ctx);
      if (i.type === 3) return await onButton(i, env);
      if (i.type === 5) return await onModal(i, env, ctx);
    } catch (e) {
      console.log('interaction failed', e.message);
      return say('Something went wrong. Try again in a minute.');
    }
    return json({ type: 1 });
  },
  async scheduled(_event, env, ctx) { ctx.waitUntil(cron(env)); },
};
