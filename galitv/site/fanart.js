// "Send your fan art" on Memes & Fan Art. Loaded the first time someone opens the form.
// No sign-in: one picture or video a week per person (by "Made by" name and by browser). The file goes to a
// private review bucket, and the Gali team approves it on the admin page before it airs.
const FN = 'https://rckvfpwtdyvvvjqqlffn.supabase.co/functions/v1/tv-submit';
const IMG = ['image/png', 'image/jpeg', 'image/webp'];
const VID = ['video/mp4', 'video/webm', 'video/quicktime'];
const MAX_IMG = 10 * 1024 * 1024, MAX_VID = 50 * 1024 * 1024, MAX_SECONDS = 180;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
const when = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

// what the dialog shows and holds
let dlg;
const S = { step: 'form', checked: false, status: null, file: null, meta: null, busy: false, err: '', pct: 0, phase: '' };
/** A random id kept in this browser: with the "Made by" name, it is what the one-a-week limit counts. */
function deviceId() {
  let id = store.get('galitv:device');
  if (!id) { id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`; store.set('galitv:device', id); }
  return id;
}

async function call(body) {
  const r = await fetch(FN, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || `The server answered ${r.status}. Try again.`); Object.assign(e, j, { status: r.status }); throw e; }
  return j;
}
function put(url, file, onp) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url); x.setRequestHeader('Content-Type', file.type); x.setRequestHeader('x-upsert', 'false');
    x.upload.onprogress = (e) => e.lengthComputable && onp(e.loaded / e.total);
    x.onload = () => (x.status < 300 ? resolve() : reject(new Error(`The upload failed (${x.status}). Try again.`)));
    x.onerror = () => reject(new Error('The upload failed: check your connection and try again.'));
    x.send(file);
  });
}

/* ---------- shrinking: big pictures in a canvas, big videos with WebCodecs (Mediabunny) ---------- */
async function shrinkPicture(f) {
  const bmp = await createImageBitmap(f);
  for (const side of [2560, 2048, 1600]) {
    const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/webp', 0.9));
    if (blob && blob.size <= MAX_IMG) return new File([blob], f.name.replace(/\.[^.]+$/, '.webp'), { type: 'image/webp' });
  }
  throw new Error('That picture is too big even after shrinking. Export it under 10 MB.');
}
async function shrinkVideo(f, onp) {
  const M = await import('https://cdn.jsdelivr.net/npm/mediabunny@1.61.3/dist/bundles/mediabunny.min.mjs');
  const input = new M.Input({ source: new M.BlobSource(f), formats: M.ALL_FORMATS });
  const dur = await input.computeDuration();
  const vt = await input.getPrimaryVideoTrack();
  if (!vt || !dur) throw new Error('That video could not be read. Try an MP4.');
  const videoBps = Math.min(4_000_000, ((46 * 1048576 * 8) / dur) * 0.95 - 96_000);
  const long = videoBps < 1_500_000 ? 960 : 1280;
  const size = vt.displayWidth >= vt.displayHeight ? { width: Math.min(vt.displayWidth, long) } : { height: Math.min(vt.displayHeight, long) };
  const mp4 = await M.canEncodeVideo('avc');
  const output = new M.Output({ format: mp4 ? new M.Mp4OutputFormat({ fastStart: 'in-memory' }) : new M.WebMOutputFormat(), target: new M.BufferTarget() });
  const conv = await M.Conversion.init({ input, output, video: { ...size, codec: mp4 ? 'avc' : 'vp9', bitrate: Math.round(videoBps), forceTranscode: true }, audio: { codec: mp4 ? 'aac' : 'opus', bitrate: 96_000 } });
  if (!conv.isValid) throw new Error('This browser cannot shrink that video. Export it under 50 MB and try again.');
  conv.onProgress = onp;
  await conv.execute();
  const out = new File([output.target.buffer], f.name.replace(/\.[^.]+$/, mp4 ? '.mp4' : '.webm'), { type: mp4 ? 'video/mp4' : 'video/webm' });
  if (out.size > MAX_VID) throw new Error('Still over 50 MB after shrinking. Trim the video and try again.');
  return out;
}
function measure(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    if (file.type.startsWith('image/')) {
      const im = new Image();
      im.onload = () => resolve({ url, w: im.naturalWidth, h: im.naturalHeight, d: null });
      im.onerror = () => resolve({ url, w: null, h: null, d: null });
      im.src = url;
    } else {
      const v = document.createElement('video'); v.preload = 'metadata'; v.muted = true;
      v.onloadedmetadata = () => resolve({ url, w: v.videoWidth, h: v.videoHeight, d: v.duration });
      v.onerror = () => resolve({ url, w: null, h: null, d: null });
      v.src = url;
    }
  });
}

/* ---------- the dialog ---------- */
function ensure() {
  if (dlg) return;
  dlg = document.createElement('dialog');
  dlg.className = 'fa';
  dlg.setAttribute('aria-labelledby', 'fa-t');
  dlg.innerHTML = '<div class="fa-card"><header class="fa-hd"><h2 id="fa-t">Send your fan art</h2><button type="button" class="fa-x" data-x aria-label="Close">✕</button></header><div class="fa-bd" id="fa-bd"></div></div>';
  document.body.append(dlg);
  dlg.addEventListener('click', onClick);
  dlg.addEventListener('change', onChange);
  dlg.addEventListener('input', (e) => { if (e.target.id === 'fa-credit') store.set('galitv:credit', e.target.value); if (S.err) { S.err = ''; dlg.querySelector('.fa-err')?.remove(); } });
  dlg.addEventListener('cancel', (e) => { if (S.busy) e.preventDefault(); });
  dlg.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('fa-drop') && !S.file) { e.preventDefault(); dlg.querySelector('#fa-file').click(); } });
  dlg.addEventListener('click', (e) => { if (e.target === dlg && !S.busy) dlg.close(); });
  dlg.addEventListener('dragover', (e) => { if (S.step === 'form') { e.preventDefault(); dlg.querySelector('.fa-drop')?.classList.add('over'); } });
  dlg.addEventListener('dragleave', () => dlg.querySelector('.fa-drop')?.classList.remove('over'));
  dlg.addEventListener('drop', (e) => { if (S.step !== 'form') return; e.preventDefault(); void pick(e.dataTransfer.files[0]); });
}
export function open() {
  ensure();
  S.err = '';
  if (S.step === 'done') S.step = 'form';
  draw();
  dlg.showModal();
  // a browser that already sent one this week sees when the next one opens, before filling anything in
  if (S.step === 'form' && !S.checked) {
    S.checked = true;
    call({ action: 'status', device: deviceId() }).then((r) => { if (r.last) { S.status = r; S.step = 'blocked'; draw(); } }).catch(() => {});
  }
}

const RULES = 'Your own work, or made with permission. Gali, ORE, miners, memes: all good. Nothing NSFW, hateful or someone else’s art.';
function draw() {
  const bd = dlg.querySelector('#fa-bd');
  const err = S.err ? `<p class="fa-err" role="alert">${esc(S.err)}</p>` : '';
  const lead = '<p class="fa-lead">Made a meme or a drawing of Gali? Send it in. The team checks every post, and the good ones air on <b>CH 03</b> with your name on them.</p>';
  if (S.step === 'blocked' || S.step === 'done') {
    const l = S.status?.last;
    const said = { pending: 'The team is reviewing it.', approved: 'It is on air on CH 03.', rejected: `It was not accepted${l?.reason ? `: ${esc(l.reason)}` : '.'}` };
    bd.innerHTML = `<div class="fa-done">
      <b class="fa-big">${S.step === 'done' ? 'Sent!' : 'See you next week'}</b>
      ${l ? `<p>You sent <b>“${esc(l.title)}”</b> on ${when(l.created_at)}. ${said[l.status] || ''}</p>` : ''}
      ${S.status?.next_at ? `<p>Your next post opens <b>${when(S.status.next_at)}</b>.</p>` : ''}
      ${S.step === 'done' ? '<p class="fa-note">Approved posts show up on CH 03 with your name. Follow <a href="https://x.com/Gali_Game" target="_blank" rel="noopener">@Gali_Game</a> to see when it airs.</p>' : ''}
      <div class="fa-wallets"><button type="button" class="btn gold" data-x><span>Back to Gali TV</span></button></div></div>`;
    return;
  }
  // form
  const f = S.file, m = S.meta;
  const credit = store.get('galitv:credit') || '';
  const keep = (id) => esc(dlg.querySelector(`#${id}`)?.value ?? '');
  bd.innerHTML = `${lead}
    <input type="file" id="fa-file" accept="${[...IMG, ...VID].join(',')}" hidden>
    <${f ? 'div' : 'label for="fa-file"'} class="fa-drop${f ? ' has' : ''}" ${f ? '' : 'tabindex="0" role="button"'}>
      ${f ? (f.type.startsWith('image/') ? `<img src="${m.url}" alt="Your picture">` : `<video src="${m.url}" muted playsinline controls></video>`) : '<b>Choose a picture or a video</b><span>PNG, JPG or WebP up to 10 MB. MP4, WebM or MOV up to 3 minutes. Bigger files get shrunk here first.</span>'}
    </${f ? 'div' : 'label'}>
    ${f ? `<p class="fa-meta">${esc(f.name)} · ${mb(f.size)}${m.w ? ` · ${m.w}×${m.h}` : ''}${m.d ? ` · ${Math.round(m.d)} s` : ''} <button type="button" class="fa-link" data-pick>Change</button></p>` : ''}
    <div class="fa-grid">
      <label>Title<input id="fa-title" maxlength="80" placeholder="Matt vs the motherlode" value="${keep('fa-title')}"></label>
      <label>Made by<input id="fa-credit" maxlength="40" placeholder="@yourhandle" value="${esc(dlg.querySelector('#fa-credit')?.value ?? credit)}"></label>
      <label class="wide">A line about it (optional)<input id="fa-desc" maxlength="300" value="${keep('fa-desc')}"></label>
    </div>
    <label class="fa-check"><input type="checkbox" id="fa-ok" ${dlg.querySelector('#fa-ok')?.checked ? 'checked' : ''}> ${RULES}</label>
    ${S.busy ? `<div class="fa-prog"><i style="width:${Math.round(S.pct * 100)}%"></i><span>${esc(S.phase)}</span></div>` : ''}
    ${err}
    <div class="fa-wallets"><button type="button" class="btn gold" data-send ${S.busy ? 'disabled' : ''}><span>${S.busy ? 'Sending…' : 'Send it in'}</span></button><button type="button" class="btn light" data-x ${S.busy ? 'disabled' : ''}><span>Cancel</span></button></div>
    <p class="fa-note">One post a week per person. No sign-up needed.</p>`;
}

async function onClick(e) {
  if (e.target.closest('[data-x]')) { if (!S.busy) dlg.close(); return; }
  if (e.target.closest('[data-pick]')) { dlg.querySelector('#fa-file').click(); return; }
  if (e.target.closest('[data-send]')) void send();
}
function onChange(e) { if (e.target.id === 'fa-file') void pick(e.target.files[0]); }

async function pick(f) {
  if (!f || S.busy) return;
  S.err = '';
  if (![...IMG, ...VID].includes(f.type)) { S.err = 'Pick a PNG, JPG or WebP picture, or an MP4, WebM or MOV video.'; return draw(); }
  const isVid = VID.includes(f.type);
  try {
    if (!isVid && f.size > MAX_IMG) { S.busy = true; S.phase = 'Shrinking the picture…'; S.pct = 0.3; draw(); f = await shrinkPicture(f); }
    let m = await measure(f);
    if (isVid && m.d && m.d > MAX_SECONDS + 1) { URL.revokeObjectURL(m.url); throw new Error(`That video is ${Math.round(m.d)} seconds. Gali TV takes up to 3 minutes.`); }
    if (isVid && f.size > MAX_VID) {
      URL.revokeObjectURL(m.url);
      S.busy = true; S.phase = 'Shrinking the video… keep this open'; S.pct = 0; draw();
      f = await shrinkVideo(f, (p) => { S.pct = p; S.phase = `Shrinking the video ${Math.round(p * 100)}%`; const bar = dlg.querySelector('.fa-prog i'); const t = dlg.querySelector('.fa-prog span'); if (bar) { bar.style.width = `${Math.round(p * 100)}%`; t.textContent = S.phase; } });
      m = await measure(f);
    }
    if (S.meta?.url) URL.revokeObjectURL(S.meta.url);
    S.file = f; S.meta = m;
    if (!dlg.querySelector('#fa-title')?.value) setTimeout(() => { const t = dlg.querySelector('#fa-title'); if (t && !t.value) t.value = f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim().slice(0, 80); }, 0);
  } catch (err) { S.err = err?.message || String(err); }
  finally { S.busy = false; draw(); }
}

async function send() {
  const v = (id) => dlg.querySelector(`#${id}`)?.value.trim() ?? '';
  S.err = '';
  if (!S.file) S.err = 'Pick a picture or a video first.';
  else if (!v('fa-title')) S.err = 'Give it a title.';
  else if (!v('fa-credit')) S.err = 'Say who made it: your X handle or a name.';
  else if (!dlg.querySelector('#fa-ok').checked) S.err = 'Tick the box to confirm it’s yours to share.';
  if (S.err) return draw();
  const fields = { title: v('fa-title'), credit: v('fa-credit'), description: v('fa-desc') };
  S.busy = true; S.phase = 'Getting ready…'; S.pct = 0; draw();
  // keep what was typed: draw() rebuilt the inputs from the old values
  for (const [id, val] of [['fa-title', fields.title], ['fa-credit', fields.credit], ['fa-desc', fields.description]]) { const i = dlg.querySelector(`#${id}`); if (i) i.value = val; }
  dlg.querySelector('#fa-ok').checked = true;
  try {
    const slot = await call({ action: 'start', device: deviceId(), ...fields, type: S.file.type, size: S.file.size, width: S.meta.w, height: S.meta.h, duration_s: S.meta.d });
    S.phase = 'Uploading 0%'; draw();
    await put(slot.url, S.file, (p) => { S.pct = p; const bar = dlg.querySelector('.fa-prog i'), t = dlg.querySelector('.fa-prog span'); if (bar) { bar.style.width = `${Math.round(p * 100)}%`; t.textContent = `Uploading ${Math.round(p * 100)}%`; } });
    const done = await call({ action: 'finish', id: slot.id, token: slot.token });
    S.status = { last: { title: fields.title, status: 'pending', created_at: new Date().toISOString() }, next_at: done.next_at };
    S.step = 'done'; S.busy = false;
    if (S.meta?.url) URL.revokeObjectURL(S.meta.url);
    S.file = null; S.meta = null;
    draw();
  } catch (err) {
    S.busy = false;
    if (err?.status === 429 && err.last) { S.status = { last: err.last, next_at: err.next_at }; S.step = 'blocked'; draw(); return; }
    S.err = err?.message || String(err);
    draw();
    for (const [id, val] of [['fa-title', fields.title], ['fa-credit', fields.credit], ['fa-desc', fields.description]]) { const i = dlg.querySelector(`#${id}`); if (i) i.value = val; }
    dlg.querySelector('#fa-ok').checked = true;
  }
}
