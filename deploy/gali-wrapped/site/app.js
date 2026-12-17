// ORE Wrapped 2026 page: connect or paste a wallet, check it is a Gali player, wait for the scan, play the video live, download.
// The API is the Supabase edge function ore-wrapped (actions: start, get). Every number shown comes from it.
// When the year is ready it opens as a tap-through story (stories.js) while the Mac mini renders the MP4s;
// the last slide hands over the video. The map behind it is the Gali lobby and ORE Island in 3D (world.js).
import { mountWorld } from './world.js';
import { openStory, closeStory, wireStory, storyVideoChanged } from './stories.js';
const API = 'https://rckvfpwtdyvvvjqqlffn.supabase.co/functions/v1/ore-wrapped';
const KEY = 'sb_publishable_Kyd6aSVrdTjDRkUK3bw5bA_GIM_5PFh'; // public publishable key, same as the game
const LIVE = true;
const POLL_MS = 5000;
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const $ = (s) => document.querySelector(s);
const stage = $('#stage'), form = $('#go'), input = $('#wallet'), note = $('#note'), fileNote = $('#file-note');
const local = ['localhost', '127.0.0.1'].includes(location.hostname);
let wallet = '', result = null, ratio = matchMedia('(max-width: 40rem)').matches ? 'portrait' : 'landscape', pollTimer = 0, seq = 0;

// ---- the board -------------------------------------------------------------------------
const cells = [];
for (let i = 0; i < 25; i++) {
  const li = document.createElement('li');
  li.className = 'cell'; li.style.setProperty('--i', String(i));
  li.innerHTML = `<span>${i + 1}</span>`;
  $('#board').append(li); cells.push(li);
}
// idle: a winning square lights each round, the order fixed so the page is the same for everyone
const WINS = [18, 7, 13, 2, 24, 11, 5, 20, 9, 16, 3, 22, 14, 1, 25, 8, 19, 12, 6, 23, 10, 15, 4, 21, 17];
let winAt = 0;
setInterval(() => {
  if (stage.dataset.state !== 'idle' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  cells.forEach((c) => c.classList.remove('win'));
  cells[WINS[winAt++ % 25] - 1].classList.add('win');
}, 1100);

let world = null;
mountWorld($('#board-wrap')).then((w) => { world = w; world?.set(stage.dataset.state); }).catch((e) => console.error('world', e));
function fillBoard(fraction) {
  if (stage.dataset.state === 'scanning') world?.set('scanning', { progress: fraction });
  const n = Math.max(0, Math.min(25, Math.floor(fraction * 25)));
  cells.forEach((c, i) => { c.classList.toggle('on', i < n); c.classList.remove('gold'); });
}

// ---- state -----------------------------------------------------------------------------
function setState(s) {
  stage.dataset.state = s;
  if (s !== 'scanning' && s !== 'ready') world?.set(s);
  if (s !== 'idle') cells.forEach((c) => c.classList.remove('win'));
  if (s !== 'idle' && s !== 'checking' && matchMedia('(max-width: 60rem)').matches) stage.scrollIntoView({ block: 'start' });
}
function say(el, text, tone) { el.textContent = text; if (tone) el.dataset.tone = tone; else delete el.dataset.tone; }
function busy(on) {
  for (const b of [$('#connect'), $('#generate')]) { b.disabled = on; b.setAttribute('aria-busy', String(on)); }
  input.disabled = on;
}

async function call(action) {
  if (local && window.__mockApi) return window.__mockApi(action, wallet);
  if (!LIVE) { const e = new Error('not live'); e.notLive = true; throw e; }
  const r = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json', apikey: KEY, authorization: `Bearer ${KEY}` }, body: JSON.stringify({ action, wallet }) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 404) { const e = new Error('not live'); e.notLive = true; throw e; }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

async function begin(w) {
  w = w.trim();
  if (!B58.test(w)) { input.setAttribute('aria-invalid', 'true'); say(note, "That isn’t a Solana address.", 'bad'); input.focus(); return; }
  input.removeAttribute('aria-invalid'); say(note, '');
  wallet = w; input.value = w;
  const u = new URL(location.href); u.searchParams.set('w', w); history.replaceState(null, '', u);
  clearTimeout(pollTimer); const my = ++seq;
  setState('checking'); fillBoard(0); busy(true);
  try {
    let r = await call('get');
    if (my !== seq) return;
    if (r.join) return showJoin();
    if (r.status === 'none') r = await call('start');
    if (my !== seq) return;
    show(r, my);
  } catch (e) { showError(e); } finally { busy(false); }
}

function show(r, my) {
  result = r;
  if (r.join) return showJoin();
  if (r.status === 'ready' && r.vars) return showReady(r);
  if (r.status === 'error') return showError(new Error(r.error || 'scan failed'));
  if (r.status === 'empty') { setState('error'); fillBoard(0); say($('#error-head'), 'No ORE rounds in 2026'); say($('#error-text'), 'This wallet plays Gali but hasn’t mined ORE on chain this year.'); $('#retry').hidden = true; return; }
  setState('scanning');
  const read = Number(r.read) || 0, of = Number(r.of) || 0;
  $('#read').textContent = read.toLocaleString('en-US');
  $('#of').textContent = of ? of.toLocaleString('en-US') : '…';
  fillBoard(of ? read / of : 0);
  pollTimer = setTimeout(async () => {
    try { const n = await call('get'); if (my === seq) show(n, my); } catch (e) { if (my === seq) showError(e); }
  }, POLL_MS);
}

function showJoin() { setState('join'); fillBoard(0); }

function showError(e) {
  console.error(e); setState('error'); $('#retry').hidden = false; say($('#error-head'), 'That didn’t work');
  if (e?.notLive) { say($('#error-head'), 'Opening soon'); say($('#error-text'), 'Generating isn’t switched on yet. Check back shortly.'); $('#retry').hidden = true; return; }
  say($('#error-text'), navigator.onLine ? 'Something broke on our side. Try again in a minute.' : "You’re offline. Check your connection.");
}

// ---- ready: the board becomes the video -----------------------------------------------
function showReady(r) {
  const fav = Number(r.vars.fav_square);
  cells.forEach((c, i) => { c.classList.add('on'); c.classList.toggle('gold', i + 1 === fav); });
  setState('ready'); mountPlayer();
  let heat = []; try { heat = JSON.parse(r.vars.heat); } catch {}
  world?.set('ready', { fav, heat });
  updateFileNote();
  if (!storyShown) { storyShown = true; startStory(); }
}
let storyShown = false;
function startStory() {
  openStory(result.vars, { renderEnd, onClose: () => $('#replay').focus({ preventScroll: true }) });
  storyVideoChanged(); videoPill();
}
function videoPill() { const el = $('#story-video'); if (el) el.textContent = result?.video ? 'Video ready' : 'Making your video…'; el?.toggleAttribute('data-ready', !!result?.video); }

// the last story slide: the video, to keep and share
function renderEnd(el) {
  const v = result?.video;
  el.innerHTML = `
    <p class="end-kicker">That’s your 2026</p>
    <p class="end-head">${v ? 'Your video is ready' : 'Your video is on its way'}</p>
    <p class="end-text">${v ? 'One minute of your year. Post it, tag Gali.' : 'It takes about two minutes. Go back through your slides, it shows up right here.'}</p>
    ${v ? `<div class="end-actions">
      <button type="button" class="btn btn-gold" data-get="portrait">Download 9:16</button>
      <button type="button" class="btn btn-line" data-get="landscape">Download 16:9</button>
      <button type="button" class="btn btn-line" data-share>Share video</button></div>`
    : '<div class="end-wait" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>'}
    <button type="button" class="btn btn-line end-page" data-page>Back to the page</button>
    <p class="end-note" role="status"></p>`;
  el.querySelectorAll('[data-get]').forEach((b) => b.addEventListener('click', () => downloadVideo(b.dataset.get, el.querySelector('.end-note'), b)));
  el.querySelector('[data-share]')?.addEventListener('click', () => shareVideo('portrait', el.querySelector('.end-note')));
  el.querySelector('[data-page]').addEventListener('click', closeStory);
}

function mountPlayer() {
  stage.dataset.ratio = ratio;
  for (const b of document.querySelectorAll('.chip')) b.setAttribute('aria-checked', String(b.dataset.ratio === ratio));
  const box = $('#player-box'); box.textContent = '';
  const p = document.createElement('hyperframes-player');
  p.setAttribute('src', `film/${ratio}/#v=${encodeURIComponent(JSON.stringify(result.vars))}`);
  p.setAttribute('controls', '');
  p.setAttribute('width', ratio === 'landscape' ? '1920' : '1080');
  p.setAttribute('height', ratio === 'landscape' ? '1080' : '1920');
  box.append(p);
}

function videoUrl() { return result?.video?.[ratio] || ''; }
function updateFileNote() {
  const has = !!videoUrl();
  $('#download').disabled = !has; $('#share').disabled = !has && !navigator.share;
  say(fileNote, has ? '' : 'Your video file is still rendering. The preview above is the same video.');
  videoPill(); storyVideoChanged();
  if (!has && result?.status === 'ready') { clearTimeout(pollTimer); const my = seq; pollTimer = setTimeout(async () => { try { const n = await call('get'); if (my === seq && n.status === 'ready') { result = n; updateFileNote(); } } catch {} }, POLL_MS * 2); }
}

const fileName = (r) => `ore-wrapped-2026-${r === 'landscape' ? '16x9' : '9x16'}.mp4`;
async function fetchFile(r = ratio) {
  const res = await fetch(result?.video?.[r] || ''); if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new File([await res.blob()], fileName(r), { type: 'video/mp4' });
}
async function downloadVideo(r, noteEl, b) {
  b.disabled = true; b.setAttribute('aria-busy', 'true'); say(noteEl, 'Getting your video…');
  try {
    const f = await fetchFile(r); const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000); say(noteEl, 'Saved. Post it and tag Gali.');
  } catch (e) { console.error(e); say(noteEl, "The download didn’t start. Try again.", 'bad'); }
  finally { b.disabled = false; b.removeAttribute('aria-busy'); }
}
const SHARE_TEXT = 'My ORE Wrapped 2026, presented by Gali.';
async function shareVideo(r, noteEl) {
  try {
    if (result?.video?.[r] && navigator.canShare) {
      const f = await fetchFile(r);
      if (navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], text: `${SHARE_TEXT} wrapped.gali.lol` }); return; }
    }
    if (navigator.share) { await navigator.share({ title: 'ORE Wrapped 2026', text: SHARE_TEXT, url: 'https://wrapped.gali.lol' }); return; }
    window.open(`https://x.com/intent/post?text=${encodeURIComponent(`${SHARE_TEXT} Make yours at wrapped.gali.lol`)}`, '_blank', 'noopener');
  } catch (e) { if (e?.name !== 'AbortError') say(noteEl, "Sharing didn’t work here. Download the video and post it yourself.", 'bad'); }
}
$('#download').addEventListener('click', () => downloadVideo(ratio, fileNote, $('#download')));
$('#share').addEventListener('click', () => shareVideo(ratio, fileNote));
$('#replay').addEventListener('click', startStory);
wireStory();

for (const chip of document.querySelectorAll('.chip')) {
  chip.addEventListener('click', () => { if (chip.dataset.ratio !== ratio) { ratio = chip.dataset.ratio; mountPlayer(); updateFileNote(); } });
}

// ---- wallets ---------------------------------------------------------------------------
function provider() {
  const w = window;
  return [w.phantom?.solana, w.solflare, w.backpack?.solana, w.backpack, w.solana].find((p) => p && typeof p.connect === 'function');
}
const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

$('#connect').addEventListener('click', async () => {
  const p = provider();
  if (!p) {
    if (mobile) {
      const here = encodeURIComponent(location.href), ref = encodeURIComponent(location.origin);
      $('#open-phantom').href = `https://phantom.app/ul/browse/${here}?ref=${ref}`;
      $('#open-solflare').href = `https://solflare.com/ul/v1/browse/${here}?ref=${ref}`;
      $('#wallet-links').hidden = false;
      say(note, 'Open this page in your wallet app, or paste your address.');
    } else say(note, 'No Solana wallet found in this browser. Paste your address instead.');
    return;
  }
  try {
    const res = await p.connect();
    const key = (res?.publicKey ?? p.publicKey)?.toString();
    if (!key) throw new Error('no key');
    begin(key);
  } catch (e) { console.error(e); say(note, 'The wallet did not connect. Try again, or paste your address.', 'bad'); }
});

form.addEventListener('submit', (e) => { e.preventDefault(); begin(input.value); });
input.addEventListener('input', () => { input.removeAttribute('aria-invalid'); say(note, ''); });
$('#retry').addEventListener('click', () => begin(wallet));

// ---- start -----------------------------------------------------------------------------
const boot = async () => {
  if (local) { try { await import('./dev-mock.js'); } catch {} }
  const w = new URL(location.href).searchParams.get('w');
  if (w && B58.test(w)) begin(w);
};
boot();
