// Story mode: the year as tap-through slides (like a Wrapped story) while the video renders on the Mac mini.
// Every slide is drawn on a 1080x1920 canvas, so what the player sees is exactly the image they save or share.
// Only the player's own vars are drawn: no number is made up here.
const W = 1080, H = 1920;
const C = { navy: '#070d20', navy2: '#0c1530', grid: '#16224a', ink: '#f4f1e6', ink2: '#d6d9ec', muted: '#9aa6d8', gold: '#ffcf4a', goldDeep: '#b8860b', green: '#14f195', greenDeep: '#0bb873', teal: '#3ee6ff', cell: '#0f1a3a', edge: '#22305e' };
const FONT = '"Jersey 15", monospace';
const SLIDE_MS = 7000;

const img = (src) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src; });
let IMGS = null;
const loadAssets = async () => {
  if (IMGS) return IMGS;
  await document.fonts.load(`80px ${FONT}`).catch(() => {});
  const [logo, ore, sol, founder, oreLogo] = await Promise.all(['wordmark', 'ore', 'sol', 'founder-art', 'ore-logo'].map((n) => img(`assets/img/${n}.png`)));
  IMGS = { logo, ore, sol, founder, oreLogo };
  return IMGS;
};

// ---- drawing helpers -------------------------------------------------------------------
const ease = (k) => 1 - Math.pow(1 - Math.min(1, Math.max(0, k)), 3);
function text(ctx, s, x, y, size, color, opts = {}) {
  ctx.font = `${size}px ${FONT}`; ctx.fillStyle = color; ctx.textAlign = opts.align || 'left'; ctx.textBaseline = 'alphabetic';
  if (opts.drop) { ctx.fillStyle = opts.drop; ctx.fillText(s, x, y + Math.round(size * 0.06)); ctx.fillStyle = color; }
  ctx.fillText(s, x, y);
  return ctx.measureText(s).width;
}
function fitSize(ctx, s, size, max) { ctx.font = `${size}px ${FONT}`; const w = ctx.measureText(s).width; return w > max ? Math.floor(size * max / w) : size; }
function wrap(ctx, s, size, max) {
  ctx.font = `${size}px ${FONT}`; const out = []; let line = '';
  for (const w of s.split(/\s+/)) { const t = line ? line + ' ' + w : w; if (ctx.measureText(t).width > max && line) { out.push(line); line = w; } else line = t; }
  if (line) out.push(line); return out;
}
/** a number in its final text, counted up from 0 (or from `from`) with the same commas and decimals */
function counted(fin, k, from = 0) {
  const target = Number(String(fin).replace(/,/g, '')); if (!isFinite(target) || k >= 1) return fin;
  const dec = (String(fin).split('.')[1] || '').length; const v = from + (target - from) * ease(k);
  return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}
function frame(ctx, V, I) {
  ctx.fillStyle = C.navy; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = C.grid; for (let x = 0; x <= W; x += 120) ctx.fillRect(x, 0, 2, H); for (let y = 0; y <= H; y += 120) ctx.fillRect(0, y, W, 2);
  ctx.imageSmoothingEnabled = false; if (I.oreLogo) ctx.drawImage(I.oreLogo, 90, 156, 64, 64);
  text(ctx, 'ORE WRAPPED 2026', 172, 210, 52, C.ink2);
  text(ctx, V.wallet_short || '', W - 90, 210, 44, C.muted, { align: 'right' });
  ctx.fillStyle = C.edge; ctx.fillRect(90, 1700, W - 180, 4);
  if (I.logo) { ctx.imageSmoothingEnabled = false; const h = 84, w = h * I.logo.width / I.logo.height; ctx.drawImage(I.logo, 90, 1745, w, h); }
  text(ctx, 'wrapped.gali.lol', W - 90, 1812, 52, C.teal, { align: 'right' });
}
const label = (ctx, s, y = 420) => text(ctx, s.toUpperCase(), 90, y, 64, C.teal);
const big = (ctx, s, y, size = 240, color = C.gold) => text(ctx, s, 90, y, fitSize(ctx, s, size, W - 180), color, { drop: color === C.gold ? C.goldDeep : undefined });
const line = (ctx, parts, y, size = 60, x = 90) => { for (const [s, c] of parts) x += text(ctx, s, x, y, size, c); };

// ---- the slides (same order as the video) ----------------------------------------------
function slides(V) {
  const list = [
    { id: 'title', draw(ctx, k, I) {
      frame(ctx, V, I);
      const ow = text(ctx, 'ORE', 90, 700, 260, C.ink); text(ctx, 'WRAPPED', 90, 920, 260, C.ink);
      if (I.oreLogo) { const s = 230 * (0.85 + 0.15 * ease(k * 2)); ctx.drawImage(I.oreLogo, 90 + ow + 50 + (230 - s) / 2, 495 + (230 - s) / 2, s, s); }
      big(ctx, '2026', 1180, 300);
      text(ctx, 'presented by', 90, 1330, 64, C.teal);
      if (I.logo) { const h = 150, w = h * I.logo.width / I.logo.height; ctx.drawImage(I.logo, 90, 1370, w, h); }
    } },
    V.first_date && { id: 'first', draw(ctx, k, I) { frame(ctx, V, I); label(ctx, 'You first mined ORE on'); big(ctx, V.first_date.slice(0, Math.ceil(V.first_date.length * ease(k * 1.6))), 760, 170); text(ctx, 'your first ORE deploy', 90, 880, 60, C.ink2); } },
    { id: 'rounds', draw(ctx, k, I) {
      frame(ctx, V, I); label(ctx, 'In 2026 you played'); big(ctx, counted(V.rounds, k), 760, 300); text(ctx, 'ROUNDS', 90, 880, 90, C.ink);
      if (I.sol) ctx.drawImage(I.sol, 90, 993, 72, 72);
      line(ctx, [[`${V.sol} SOL`, C.green], [' deployed', C.ink2]], 1050, 72, I.sol ? 186 : 90);
    } },
    V.fav_square && { id: 'square', draw(ctx, k, I) {
      frame(ctx, V, I); label(ctx, 'Your favourite square'); big(ctx, `#${V.fav_square}`, 720, 260);
      line(ctx, [['on it in ', C.ink2], [V.fav_rounds, C.gold], [' rounds', C.ink2]], 830, 60);
      const heat = (() => { try { return JSON.parse(V.heat); } catch { return []; } })(); const fav = Number(V.fav_square);
      const s = 136, g = 16, x0 = (W - (5 * s + 4 * g)) / 2, y0 = 920;
      for (let i = 0; i < 25; i++) {
        const x = x0 + (i % 5) * (s + g), y = y0 + Math.floor(i / 5) * (s + g); const on = ease(k * 2 - i * 0.03);
        ctx.fillStyle = C.cell; ctx.fillRect(x, y, s, s);
        ctx.globalAlpha = on * (i + 1 === fav ? 1 : 0.25 + 0.75 * (heat[i] || 0)); ctx.fillStyle = i + 1 === fav ? C.gold : C.green; ctx.fillRect(x, y, s, s); ctx.globalAlpha = 1;
        ctx.strokeStyle = i + 1 === fav ? C.goldDeep : C.edge; ctx.lineWidth = 4; ctx.strokeRect(x + 2, y + 2, s - 4, s - 4);
        text(ctx, String(i + 1), x + 14, y + 44, 40, i + 1 === fav ? C.navy : C.navy2);
      }
    } },
    { id: 'ore', draw(ctx, k, I) {
      frame(ctx, V, I); label(ctx, 'ORE earned in 2026'); big(ctx, counted(V.ore, k), 760, 300); text(ctx, 'ORE', 90, 880, 90, C.ink);
      if (V.big_ore) line(ctx, [['biggest round: ', C.ink2], [`+${V.big_ore} ORE`, C.gold], [` in ${V.big_round}`, C.ink2]], 1010, 60);
      if (I.ore) { ctx.imageSmoothingEnabled = false; const s = 360 * ease(k * 1.5); ctx.drawImage(I.ore, W / 2 - s / 2, 1330 - s / 2, s, s); }
    } },
    V.month && { id: 'month', draw(ctx, k, I) {
      frame(ctx, V, I); label(ctx, 'Busiest month'); big(ctx, V.month, 700, 200);
      line(ctx, [['peak hour ', C.ink2], [V.hour, C.gold]], 820, 60); line(ctx, [['longest streak ', C.ink2], [V.streak, C.gold]], 900, 60);
      const m = (() => { try { return JSON.parse(V.months); } catch { return []; } })(); const top = m.indexOf(Math.max(...m)); const L = 'JFMAMJJASOND';
      const bw = 60, gap = 13, x0 = 90, base = 1560, hMax = 520;
      for (let i = 0; i < 12; i++) {
        const h = Math.max(6, (m[i] || 0) * hMax * ease(k * 2 - i * 0.04)), x = x0 + i * (bw + gap);
        ctx.fillStyle = i === top ? C.gold : C.edge; ctx.fillRect(x, base - h, bw, h);
        text(ctx, L[i], x + bw / 2, base + 60, 44, i === top ? C.gold : C.muted, { align: 'center' });
      }
    } },
    { id: 'gali', draw(ctx, k, I) {
      frame(ctx, V, I); label(ctx, 'Your Gali year');
      const rows = [['joined Gali', V.gali_joined, C.ink], V.gali_ore && ['ORE mined in Gali', `${V.gali_ore} ORE`, C.gold], ['SOL deployed in Gali', `${V.gali_sol} SOL`, C.green]].filter(Boolean);
      rows.forEach(([a, b, c], i) => { const y = 640 + i * 300; if (ease(k * 2.2 - i * 0.35) <= 0) return;
        text(ctx, a, 90, y, 56, C.muted); text(ctx, b, 90, y + 150, fitSize(ctx, b, 150, W - 180), c); ctx.fillStyle = C.edge; ctx.fillRect(90, y + 200, W - 180, 3); });
    } },
    { id: 'rank-gali', draw(ctx, k, I) {
      frame(ctx, V, I);
      if (V.founder_no) {
        label(ctx, 'Closed beta'); big(ctx, 'FOUNDING', 600, 170); big(ctx, `MINER ${V.founder_no}`, 770, 170);
        if (I.founder) { const w = 520, h = w * I.founder.height / I.founder.width, s = 0.8 + 0.2 * ease(k * 2); ctx.save(); ctx.translate(W / 2, 1180); ctx.scale(s, s);
          ctx.drawImage(I.founder, -w / 2, -h / 2 + 20, w, h); ctx.strokeStyle = C.gold; ctx.lineWidth = 10; ctx.strokeRect(-w / 2, -h / 2 + 20, w, h); ctx.restore(); }
        line(ctx, [['XP rank ', C.ink2], [V.xp_rank, C.gold], [` of ${V.players} players`, C.ink2]], 1620, 60);
      } else {
        label(ctx, 'Your Gali rank'); big(ctx, 'XP RANK', 700, 200); big(ctx, V.xp_rank, 960, 300); text(ctx, `of ${V.players} players, all time`, 90, 1080, 64, C.ink2);
      }
    } },
    { id: 'type', draw(ctx, k, I) {
      frame(ctx, V, I); label(ctx, 'Your miner type');
      const p = V.personality || (V.rounds && V.fav_square ? `${V.rounds} rounds, and square #${V.fav_square} got your most SOL.` : 'A year on the ORE board.');
      const words = wrap(ctx, p, 110, W - 180); let shown = Math.ceil(p.split(/\s+/).length * ease(k * 1.4)), n = 0;
      words.forEach((l, i) => { const ws = l.split(' '); const vis = ws.slice(0, Math.max(0, shown - n)).join(' '); n += ws.length; text(ctx, vis, 90, 640 + i * 130, 110, C.ink); });
    } },
    V.rank && { id: 'rank', draw(ctx, k, I) {
      frame(ctx, V, I); label(ctx, 'All-time, among every ORE miner');
      big(ctx, `#${counted(V.rank, k, Number(String(V.rank_of).replace(/,/g, '')))}`, 800, 280);
      line(ctx, [[`of ${V.rank_of} miners  `, C.ink2], [V.top_pct, C.gold]], 920, 64);
    } },
  ];
  return list.filter(Boolean);
}

// ---- the player ------------------------------------------------------------------------
const $ = (s, r = document) => r.querySelector(s);
let S = null; // { vars, list, i, t0, paused, raf, canvas, onVideo }

export function openStory(vars, hooks) {
  const root = $('#story'); if (!root) return;
  const list = slides(vars);
  S = { vars, list, i: 0, t0: 0, held: 0, raf: 0, hooks, total: list.length + 1 };
  const bars = $('.story-bars', root); bars.textContent = '';
  for (let j = 0; j < S.total; j++) { const b = document.createElement('span'); b.innerHTML = '<i></i>'; bars.append(b); }
  root.hidden = false; document.documentElement.classList.add('story-open');
  loadAssets().then(() => go(0));
  $('.story-close', root).focus({ preventScroll: true });
}

export function closeStory() {
  const root = $('#story'); if (!root || root.hidden) return;
  cancelAnimationFrame(S?.raf); root.hidden = true; document.documentElement.classList.remove('story-open');
  S?.hooks?.onClose?.();
}

export function storyVideoChanged() { if (S && !$('#story').hidden) S.hooks?.renderEnd?.($('.story-end')); }

function go(i) {
  if (!S) return;
  S.i = Math.max(0, Math.min(S.total - 1, i)); S.t0 = performance.now(); S.held = 0;
  const root = $('#story'), end = S.i === S.list.length;
  root.dataset.end = String(end);
  [...$('.story-bars', root).children].forEach((b, j) => b.firstChild.style.transform = `scaleX(${j < S.i ? 1 : 0})`);
  $('.story-count', root).textContent = `${S.i + 1} / ${S.total}`;
  $('#story-prev').disabled = S.i === 0;
  if (end) { S.hooks?.renderEnd?.($('.story-end', root)); }
  cancelAnimationFrame(S.raf); S.raf = requestAnimationFrame(tick);
}

function tick(now) {
  if (!S) return;
  const root = $('#story'), end = S.i === S.list.length;
  const paused = root.dataset.paused === 'true' || document.hidden;
  if (paused) { S.t0 += now - (S.last || now); }
  S.last = now;
  const el = now - S.t0, k = Math.min(1, el / 1400);
  if (!end) {
    const ctx = $('#story-canvas').getContext('2d'); ctx.imageSmoothingEnabled = false;
    S.list[S.i].draw(ctx, matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : k, IMGS || {});
    $('.story-bars', root).children[S.i].firstChild.style.transform = `scaleX(${Math.min(1, el / SLIDE_MS)})`;
    if (el >= SLIDE_MS) return go(S.i + 1);
  } else $('.story-bars', root).children[S.i].firstChild.style.transform = 'scaleX(1)';
  S.raf = requestAnimationFrame(tick);
}

/** the current slide as a PNG file, for Save and Share */
async function slideFile() {
  const s = S.list[S.i]; const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d'); ctx.imageSmoothingEnabled = false; s.draw(ctx, 1, IMGS || {});
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
  return new File([blob], `ore-wrapped-2026-${String(S.i + 1).padStart(2, '0')}-${s.id}.png`, { type: 'image/png' });
}
function saveFile(f) { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000); }
const flash = (s) => { const n = $('.story-note'); n.textContent = s; clearTimeout(flash.t); flash.t = setTimeout(() => (n.textContent = ''), 2500); };

export function wireStory() {
  const root = $('#story'); if (!root) return;
  $('#story-next').addEventListener('click', () => go(S.i + 1));
  $('#story-prev').addEventListener('click', () => go(S.i - 1));
  $('.story-close', root).addEventListener('click', closeStory);
  const hold = (on) => { root.dataset.paused = String(on); };
  const stage = $('.story-frame', root);
  stage.addEventListener('pointerdown', () => { S.downAt = performance.now(); hold(true); });
  stage.addEventListener('pointerup', () => hold(false));
  stage.addEventListener('pointercancel', () => hold(false));
  stage.addEventListener('pointerleave', () => hold(false));
  let x0 = 0; stage.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  stage.addEventListener('touchend', (e) => { const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 50) go(S.i + (dx < 0 ? 1 : -1)); }, { passive: true });
  document.addEventListener('keydown', (e) => {
    if (root.hidden) return;
    if (e.key === 'ArrowRight') go(S.i + 1); else if (e.key === 'ArrowLeft') go(S.i - 1); else if (e.key === 'Escape') closeStory();
    else if (e.key === ' ' && e.target === document.body) { e.preventDefault(); hold(root.dataset.paused !== 'true'); }
  });
  $('#story-save').addEventListener('click', async () => { try { saveFile(await slideFile()); flash('Image saved.'); } catch (e) { console.error(e); flash('Couldn’t save that one. Try again.'); } });
  $('#story-share').addEventListener('click', async () => {
    try {
      const f = await slideFile();
      if (navigator.canShare?.({ files: [f] })) { hold(true); await navigator.share({ files: [f], text: 'My ORE Wrapped 2026, presented by Gali. wrapped.gali.lol' }); hold(false); return; }
      saveFile(f); flash('Saved. Post it with #OREWrapped.');
    } catch (e) { hold(false); if (e?.name !== 'AbortError') flash('Sharing didn’t work here. The image is saved instead.'); }
  });
}
