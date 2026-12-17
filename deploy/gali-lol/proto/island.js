// gali.lol background prototype: a night round on Ore Island, drawn with the game's own atlas.
// World units are the island map's pixels (720x420). We render at world resolution into a small
// canvas and let CSS scale it up with nearest-neighbour, so every light and particle stays pixel art.
(() => {
  const cv = document.getElementById('island');
  const g = cv.getContext('2d');
  const labels = document.getElementById('labels') || document.body;
  let T = 0, active = false, running = false, lastO = [0, 0];
  const RM = { matches: !!window.galiCalm };

  const FITS = ['#3ee6ff', '#14f195', '#ffcf4a', '#ff6b6b', '#b48cff', '#ff9a3c', '#f4f1e8'];
  const PICKS = ['#c9d3e0', '#ffcf4a', '#3ee6ff'];
  const HATS = ['hat-yellow', 'hat-yellow', 'hat-teal', 'hat-red', 'hat-yellow', 'hat-crown'];
  const SEA = '#0a1634';
  const DEPLOY = 9000, REVEAL = 3800;

  let W, atlas, S = 4, lw = 0, lh = 0, dark, dg;
  let rand = mulberry(7);

  Promise.all([
    fetch('world.json').then(r => r.json()),
    new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = 'atlas.png'; }),
  ]).then(([w, img]) => { W = w; atlas = img; start(); });

  function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  const pick = a => a[Math.floor(rand() * a.length)];
  const R = n => W.rects[n];

  // ---------- sprites ----------
  function blit(c, name, x, y, flip = false, alpha = 1) {
    const r = R(name); if (!r) return;
    const [sx, sy, w, h, ax, ay] = r;
    c.globalAlpha = alpha;
    if (flip) { c.save(); c.translate(Math.round(x), 0); c.scale(-1, 1); c.drawImage(atlas, sx, sy, w, h, -ax, Math.round(y - ay), w, h); c.restore(); }
    else c.drawImage(atlas, sx, sy, w, h, Math.round(x - ax), Math.round(y - ay), w, h);
    c.globalAlpha = 1;
  }
  const tints = new Map();
  function tinted(name, color, shade) {
    const k = name + color + (shade ? 's' : '');
    if (tints.has(k)) return tints.get(k);
    const r = R(name); if (!r) return null;
    const [sx, sy, w, h] = r;
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const t = c.getContext('2d');
    t.drawImage(atlas, sx, sy, w, h, 0, 0, w, h);
    t.globalCompositeOperation = shade ? 'multiply' : 'source-in';
    t.fillStyle = color; t.fillRect(0, 0, w, h);
    if (shade) { t.globalCompositeOperation = 'destination-in'; t.drawImage(atlas, sx, sy, w, h, 0, 0, w, h); }
    tints.set(k, c); return c;
  }
  const frames = new Map();
  function minerFrame(look, pose, f) {
    const k = `${look.fit}${look.pick}${look.hat}${pose}${f}`;
    if (frames.has(k)) return frames.get(k);
    const M = W.miner, PAD = 6;
    const c = document.createElement('canvas'); c.width = M.w + PAD * 2; c.height = M.h + PAD;
    const t = c.getContext('2d');
    const base = `miner-${pose}-${f}`;
    const put = (n, col) => {
      const r = R(n); if (!r) return;
      if (col) t.drawImage(tinted(n, col, true), PAD, PAD);
      else t.drawImage(atlas, r[0], r[1], r[2], r[3], PAD, PAD, r[2], r[3]);
    };
    for (const layer of M.order) {
      if (layer === 'hat') {
        const r = R(look.hat); const [hx, hy] = (M.head[pose] || [])[f] || [10, 3];
        if (r) t.drawImage(atlas, r[0], r[1], r[2], r[3], PAD + hx - r[4], PAD + hy - r[5], r[2], r[3]);
      } else if (layer === 'fit') put(`${base}-fit`, look.fit);
      else if (layer === 'pick') put(`${base}-pick`, look.pick);
      else put(`${base}-${layer}`);
    }
    frames.set(k, c); return c;
  }

  // ---------- world state ----------
  let miners = [], fx = [], flies = [], ships = [], round = 0, roundT = 0, winner = -1, motherlode = false, you = null;
  const occupied = () => new Set(miners.filter(m => m.claim >= 0).map(m => m.claim));

  function newMiner(x, y, look, name) {
    return { x, y, tx: x, ty: y, claim: -1, pose: 'idle', since: 0, facing: 1, look, name, el: null, ph: rand() * 1000 };
  }
  function sendTo(m, ci, now) {
    const c = W.claims[ci];
    m.claim = ci;
    m.tx = c.stand[0] + Math.round((rand() - 0.5) * 10);
    m.ty = c.stand[1] + Math.round((rand() - 0.5) * 4);
    m.pose = 'walk'; m.since = now;
  }

  function start() {
    const n = innerWidth < 700 ? 10 : 18;
    for (let i = 0; i < n; i++) {
      const c = W.claims[Math.floor(rand() * W.claims.length)];
      const m = newMiner(c.stand[0] + (rand() - 0.5) * 30, c.stand[1] + (rand() - 0.5) * 20,
        { fit: pick(FITS), pick: pick(PICKS), hat: pick(HATS) });
      miners.push(m);
    }
    const [fx0, fy0, fw, fh] = W.fit;
    for (let i = 0; i < (innerWidth < 700 ? 8 : 16); i++)
      flies.push({ x: fx0 + rand() * fw, y: fy0 + rand() * fh, a: rand() * 6.28, s: 4 + rand() * 5 });
    for (const sh of W.ships) ships.push({ kind: sh.kind, path: sh.path, d: rand() * 1000, flip: false });
    resize();
    addEventListener('resize', resize);
    newRound(0);
    if (RM.matches) settle();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });
    kick();
  }

  // reduced motion: everyone already standing at a spot, no movement
  function settle() { for (const m of miners) { m.x = m.tx; m.y = m.ty; m.pose = 'idle'; } }

  function newRound(now) {
    round++; roundT = now; winner = -1;
    motherlode = round % 5 === 0;
    const taken = occupied();
    for (const m of miners) {
      if (m === you && m.claim >= 0) continue;
      if (m.claim < 0 || rand() < 0.55) {
        let ci, tries = 0;
        do { ci = Math.floor(rand() * W.claims.length); } while (taken.has(ci) && ++tries < 10);
        taken.add(ci); sendTo(m, ci, now);
      }
    }
  }

  // ---------- driven from the page: T is how far down the island part of the page we are, 0..1 ----------
  function kick() {
    if (!W || !active) return;
    if (RM.matches) { const [x, y] = camTarget(); cam.x = x; cam.y = y; draw(0); return; }
    if (!running && !document.hidden) { running = true; last = performance.now(); requestAnimationFrame(loop); }
  }
  window.galiIsland = {
    setT(t) { T = Math.max(0, Math.min(1, t)); if (RM.matches) kick(); },
    round() { const el = performance.now() - roundT; return { left: Math.max(0, DEPLOY - el), deploy: DEPLOY, reveal: REVEAL, hit: winner >= 0, winner, motherlode, el }; },
    toScreen(x, y) { const r = cv.getBoundingClientRect(); return [r.left + (lastO[0] + x) * S * (r.width / (lw * S)), r.top + (lastO[1] + y) * S * (r.height / (lh * S))]; },
    claims() { return W ? W.claims : []; },
    occupied() { return [...occupied()]; },
    resize() { if (W) resize(); },
    setActive(on) { if (on === active) return; active = on; if (on) { const [x, y] = camTarget(); cam.x = x; cam.y = y; } kick(); },
  };

  // ---------- camera ----------
  const STOPS = [[350, 222], [372, 226]]; // hero framing, then the whole island centred
  const cam = { x: 352, y: 262 };
  function camTarget() {
    const p = T;
    const seg = p * (STOPS.length - 1), i = Math.min(STOPS.length - 2, Math.floor(seg)), k = seg - i;
    const e = k * k * (3 - 2 * k);
    let x = STOPS[i][0] + (STOPS[i + 1][0] - STOPS[i][0]) * e;
    const y = STOPS[i][1] + (STOPS[i + 1][1] - STOPS[i][1]) * e;
    if (innerWidth > 1180) x -= lw * 0.17 * Math.max(0, 1 - T); // hero: the panel covers the sea, the island sits right
    return [x, y];
  }

  function resize() {
    // the whole island always fits its box: whole-pixel scale when there is room, a plain fit on small screens
    const vw = innerWidth, vh = innerHeight;
    S = vw < 760 ? 2 : Math.min(vw, vh) >= 1300 ? 3 : 2; // game scale
    lw = Math.ceil(vw / S); lh = Math.ceil(vh / S);
    cv.width = lw; cv.height = lh;
    dark = document.createElement('canvas'); dark.width = lw; dark.height = lh; dg = dark.getContext('2d');
    let [x, y] = camTarget(); cam.x = x; cam.y = y;
    if (RM.matches && W && active) draw(0);
  }

  // ---------- loop ----------
  let last = performance.now(), acc = 0;
  function loop(now) {
    if (document.hidden || !active) { running = false; return; }
    const dt = now - last;
    const step = innerWidth < 700 ? 1000 / 24 : 1000 / 30;
    if (dt < step - 1) { requestAnimationFrame(loop); return; }
    last = now;
    update(Math.min(dt, 100), now);
    draw(now);
    requestAnimationFrame(loop);
  }

  function update(dt, now) {
    const [tx, ty] = camTarget();
    const k = Math.min(1, dt / 1000 * 3.2);
    cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k;

    const el = now - roundT;
    if (winner < 0 && el > DEPLOY) {
      const busy = [...occupied()];
      winner = busy.length ? busy[Math.floor(rand() * busy.length)] : Math.floor(rand() * W.claims.length);
      if (you && you.claim >= 0 && round === you.luckyRound) winner = you.claim;
      for (const m of miners) if (m.pose !== 'walk') { m.pose = m.claim === winner || motherlode ? 'cheer' : 'idle'; m.since = now; }
      burst(winner, now);
    }
    if (el > DEPLOY + REVEAL) newRound(now);

    for (const m of miners) {
      if (m.pose === 'walk') {
        const dx = m.tx - m.x, dy = m.ty - m.y, d = Math.hypot(dx, dy);
        const sp = 24 * dt / 1000;
        if (d <= sp) { m.x = m.tx; m.y = m.ty; m.pose = winner >= 0 ? 'idle' : 'swing'; m.since = now; }
        else { m.x += dx / d * sp; m.y += dy / d * sp; if (Math.abs(dx) > 0.5) m.facing = dx > 0 ? 1 : -1; }
      }
      if (m.pose === 'swing') {
        const cyc = 6 * 90 + 380, t = (now - m.since + m.ph) % cyc, f = Math.floor(t / 90);
        if (f === 3 && !m.hitDone) {
          m.hitDone = true;
          const ix = m.x + 6 * m.facing, iy = m.y - 1;
          for (let i = 0; i < 3; i++) fx.push({ x: ix, y: iy, vx: (rand() - 0.5) * 22, vy: -10 - rand() * 14, life: 420, c: '#d9b98a' });
        }
        if (f !== 3) m.hitDone = false;
      }
    }
    for (const p of fx) { p.life -= dt; if (p.wait > 0) { p.wait -= dt; continue; } p.x += p.vx * dt / 1000; p.y += p.vy * dt / 1000; p.vy += (p.g ?? 60) * dt / 1000; }
    fx = fx.filter(p => p.life > 0);
    for (const f of flies) { f.a += dt / 1000 * 0.6; f.x += Math.cos(f.a) * f.s * dt / 1000; f.y += Math.sin(f.a * 1.3) * f.s * 0.6 * dt / 1000; }
    for (const s of ships) s.d += dt / 1000 * 5;
  }

  function burst(ci, now) {
    const list = motherlode ? W.claims.map(c => c.i) : [ci];
    for (const i of list) {
      const c = W.claims[i];
      const n = motherlode ? 10 : 34;
      const delay = motherlode ? (c.cy - 120) * 6 : 0;
      for (let k = 0; k < n; k++) {
        const a = rand() * 6.283, v = 20 + rand() * 46;
        fx.push({ x: c.cx, y: c.cy - 4, vx: Math.cos(a) * v, vy: Math.sin(a) * v * 0.7 - 30, life: 900 + rand() * 700 + delay, wait: delay, c: rand() < 0.7 ? '#ffcf4a' : rand() < 0.5 ? '#fff1b8' : '#14f195', g: 70 });
      }
    }
  }

  // ---------- draw ----------
  const hash = (x, y) => { let h = x * 374761393 + y * 668265263; h = (h ^ h >>> 13) * 1274126177; return ((h ^ h >>> 16) >>> 0) / 4294967296; };

  function draw(now) {
    const ox = Math.round(lw / 2 - cam.x), oy = Math.round(lh / 2 - cam.y);
    lastO = [ox, oy];
    const el = now - roundT;
    g.imageSmoothingEnabled = false;

    // sea, with slow stepped swell lines
    g.fillStyle = SEA; g.fillRect(0, 0, lw, lh);
    const t = Math.floor(now / 700);
    for (let y = -((oy % 6 + 6) % 6); y < lh; y += 6) {
      for (let x = -((ox % 9 + 9) % 9); x < lw; x += 9) {
        const wx = x - ox, wy = y - oy, h = hash(Math.floor(wx / 9), Math.floor(wy / 6));
        if (h < 0.18) {
          const on = (Math.floor(h * 97) + t) % 4;
          if (on === 0) continue;
          g.fillStyle = on === 2 ? '#1b3a6b' : '#13284f';
          g.fillRect(x + (on === 3 ? 1 : 0), y, on === 2 ? 4 : 3, 1);
        }
      }
    }
    for (const s of W.islets) blit(g, s.palm ? 'islet-palm' : s.rock ? 'islet-rock' : 'islet-bare', ox + s.x, oy + s.y);
    for (const s of ships) {
      const p = s.path, L = p.length, d = s.d % L, i = Math.floor(d), k = d - i;
      const a = p[i], b = p[(i + 1) % L];
      blit(g, 'ship-' + s.kind, ox + a[0] + (b[0] - a[0]) * k, oy + a[1] + (b[1] - a[1]) * k, b[0] < a[0]);
    }

    // land
    const gr = R('ground');
    g.drawImage(atlas, gr[0], gr[1], gr[2], gr[3], ox, oy, gr[2], gr[3]);

    // spots: occupied spots glow teal; at the reveal the losers go dark and the winner turns gold
    const busy = occupied();
    for (const c of W.claims) {
      const [bx, by] = c.box;
      let col = '', fa = 0, ea = 0;
      if (winner >= 0) {
        const r = el - DEPLOY;
        if (motherlode) {
          const k = Math.max(0, Math.min(1, (r - (c.cy - 120) * 6) / 260));
          col = '#ffcf4a'; fa = k * (0.38 + 0.14 * Math.sin(now / 120 + c.cy)); ea = k;
        } else if (c.i === winner) { col = '#ffcf4a'; fa = 0.4 + 0.18 * Math.sin(now / 140); ea = 1; }
        else { const order = (c.i * 11) % 25; col = '#02050f'; fa = Math.max(0, Math.min(1, (r - order * 30) / 300)) * 0.6; }
      } else if (you && c.i === you.claim) { col = '#5ceeff'; fa = 0.3 + 0.1 * Math.sin(now / 260); ea = 1; }
      else if (busy.has(c.i)) { col = '#5ceeff'; fa = 0.16; ea = 0.45; }
      if (!col) continue;
      const f = tinted(`claim-${c.i}-fill`, col), e = tinted(`claim-${c.i}-edge`, col);
      if (f && fa > 0) { g.globalAlpha = fa; g.drawImage(f, ox + bx, oy + by); }
      if (e && ea > 0) { g.globalAlpha = ea; g.drawImage(e, ox + bx, oy + by); }
      g.globalAlpha = 1;
    }

    // everything standing, sorted by feet
    const items = [];
    const vis = (x, y) => x + ox > -40 && x + ox < lw + 40 && y + oy > -10 && y + oy < lh + 60;
    for (const p of W.props) {
      if (!vis(p.x, p.y)) continue;
      let f = 0;
      if (p.ms > 0) f = Math.floor(now / p.ms) % p.n;
      else if (p.sway && p.n > 1) { const w = Math.sin(now / 900 + p.x * 0.07); f = w > 0.55 ? 1 : w < -0.55 ? 2 : 0; }
      const name = R(`${p.s}-${f}`) ? `${p.s}-${f}` : `${p.s}-0`;
      items.push([p.y, () => blit(g, name, ox + p.x, oy + p.y)]);
    }
    const M = W.miner;
    for (const m of miners) {
      if (!vis(m.x, m.y)) continue;
      items.push([m.y, () => {
        const P = M.poses[m.pose];
        let f;
        if (m.pose === 'swing') f = Math.min(5, Math.floor(((now - m.since + m.ph) % (6 * 90 + 380)) / 90));
        else if (m.pose === 'cheer') f = Math.floor((now - m.since) / P.ms) % P.n;
        else f = Math.floor((now + m.ph) / P.ms) % P.n;
        const fr = minerFrame(m.look, m.pose, f);
        const x = Math.round(ox + m.x), y = Math.round(oy + m.y);
        g.fillStyle = 'rgba(4,8,20,0.35)'; g.fillRect(x - 5, y - 1, 10, 2);
        if (m.facing < 0) { g.save(); g.translate(x, 0); g.scale(-1, 1); g.drawImage(fr, -M.ax - 6, y - M.ay - 6); g.restore(); }
        else g.drawImage(fr, x - M.ax - 6, y - M.ay - 6);
      }]);
    }
    items.sort((a, b) => a[0] - b[0]);
    for (const [, f] of items) f();

    // night: a dark layer with every lamp, fire and the winning spot cut out of it
    dg.globalCompositeOperation = 'source-over';
    dg.clearRect(0, 0, lw, lh);
    dg.fillStyle = 'rgba(5,9,30,0.6)'; dg.fillRect(0, 0, lw, lh);
    dg.globalCompositeOperation = 'destination-out';
    const glows = [];
    const L = (x, y, r, c, a = 1) => {
      x = Math.round(ox + x); y = Math.round(oy + y);
      if (x < -r || y < -r || x > lw + r || y > lh + r) return;
      for (const [k, al] of [[1, 0.3], [0.68, 0.55], [0.38, 0.85]]) {
        dg.globalAlpha = al * a; dg.beginPath(); dg.arc(x, y, Math.round(r * k), 0, 6.283); dg.fill();
      }
      glows.push([x, y, r, c, a]);
    };
    dg.fillStyle = '#000';
    for (const l of W.lights) L(l.x, l.y, l.r * (1 - l.f * 0.3 + Math.sin(now / 90 + l.x) * l.f * 0.2), l.c);
    for (const m of miners) L(m.x + 3 * m.facing, m.y - 22, 9, '#fff1c8', 0.8);
    for (const f of flies) L(f.x, f.y, 4, '#14f195', 0.5);
    if (winner >= 0) {
      const r = el - DEPLOY;
      if (motherlode) for (const c of W.claims) L(c.cx, c.cy - 4, 30 * Math.max(0, Math.min(1, (r - (c.cy - 120) * 6) / 260)), '#ffd24a');
      else { const c = W.claims[winner]; L(c.cx, c.cy - 6, 64 * Math.min(1, r / 300), '#ffd24a'); }
    }
    dg.globalAlpha = 1;
    g.drawImage(dark, 0, 0);

    // warm add-light on top, and the lighthouse sweep
    g.globalCompositeOperation = 'lighter';
    for (const [x, y, r, c, a] of glows) { g.globalAlpha = 0.1 * a; g.fillStyle = c; g.beginPath(); g.arc(x, y, Math.round(r * 0.55), 0, 6.283); g.fill(); }
    const lh0 = W.lighthouse, ang = now / 1700;
    g.globalAlpha = 0.09; g.fillStyle = '#fff1b8'; g.beginPath();
    const X = ox + lh0.x, Y = oy + lh0.y - 26;
    g.moveTo(X, Y); g.lineTo(X + Math.cos(ang - 0.1) * 300, Y + Math.sin(ang - 0.1) * 165); g.lineTo(X + Math.cos(ang + 0.1) * 300, Y + Math.sin(ang + 0.1) * 165); g.fill();
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';

    // fireflies and particles, after the dark so they read as light
    for (const f of flies) { const on = Math.sin(now / 400 + f.s * 7) > -0.3; if (!on) continue; g.fillStyle = '#b8ffd9'; g.fillRect(Math.round(ox + f.x), Math.round(oy + f.y), 1, 1); g.fillStyle = 'rgba(20,241,149,.45)'; g.fillRect(Math.round(ox + f.x) - 1, Math.round(oy + f.y), 3, 1); g.fillRect(Math.round(ox + f.x), Math.round(oy + f.y) - 1, 1, 3); }
    for (const p of fx) {
      if (p.wait > 0) continue;
      g.fillStyle = p.c; g.fillRect(Math.round(ox + p.x), Math.round(oy + p.y), 1, 1);
    }
    if (winner >= 0 && !motherlode) {
      const c = W.claims[winner], r = el - DEPLOY;
      if (r < 900) blit(g, `fx-sparkle-${Math.floor(r / 300) % 3}`, ox + c.cx, oy + c.cy - 6);
    }

    // phosphor: the whole feed turns amber, then the hit is drawn back in green on top
    g.globalCompositeOperation = 'color'; g.fillStyle = '#ffb12e'; g.fillRect(0, 0, lw, lh);
    g.globalCompositeOperation = 'source-over';
    if (winner >= 0) {
      const r = el - DEPLOY;
      const list = motherlode ? W.claims : [W.claims[winner]];
      for (const c of list) {
        const k = motherlode ? Math.max(0, Math.min(1, (r - (c.cy - 120) * 6) / 260)) : 1;
        const e = tinted(`claim-${c.i}-edge`, '#14f195'), f = tinted(`claim-${c.i}-fill`, '#14f195');
        g.globalAlpha = k * (0.35 + 0.15 * Math.sin(now / 120)); if (f) g.drawImage(f, ox + c.box[0], oy + c.box[1]);
        g.globalAlpha = k; if (e) g.drawImage(e, ox + c.box[0], oy + c.box[1]);
      }
      g.globalAlpha = 1;
    }
    // your miner's name tag
    if (you && you.el) {
      you.el.style.transform = `translate(${Math.round((ox + you.x) * S)}px, ${Math.round((oy + you.y - 34) * S)}px) translateX(-50%)`;
    }
  }

  // ---------- the signup moment: your miner walks off the pier onto a free spot ----------
  function claimSpot(handle) {
    const now = performance.now();
    const taken = occupied();
    const near = W.claims.filter(c => !taken.has(c.i)).sort((a, b) => Math.hypot(a.cx - cam.x, a.cy - cam.y) - Math.hypot(b.cx - cam.x, b.cy - cam.y));
    const target = (near[0] || W.claims[0]).i;
    if (!you) {
      const h = W.home;
      you = newMiner(h[0], h[1] + 8, { fit: '#14f195', pick: '#ffcf4a', hat: 'hat-crown' }, handle);
      miners.push(you);
      you.el = document.createElement('div'); you.el.className = 'tag'; labels.appendChild(you.el);
    }
    you.el.textContent = handle;
    you.luckyRound = round + 1;
    sendTo(you, target, now);
    if (RM.matches) { you.x = you.tx; you.y = you.ty; you.pose = 'idle'; draw(0); }
  }
})();
