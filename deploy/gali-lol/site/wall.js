// The crisis wall flight: the hero watches Ore Island; scrolling pulls the camera out over the whole island,
// sails west across the water to the lobby, then the lobby camera zooms from the whole map into Fight Club,
// the market, the games row, the fountain and the Ore Island dock as the sections pass.
(() => {
  const RM = !!window.galiCalm;
  const root = document.documentElement;
  const lc = document.getElementById('lobby'), ic = document.getElementById('island');
  const heroEl = document.getElementById('surface');
  let lobby = null;
  const clamp = (v) => Math.max(0, Math.min(1, v));
  const ease = (t) => t * t * (3 - 2 * t);

  function place() {
    const y = scrollY, vh = innerHeight;
    const H = heroEl ? heroEl.offsetHeight : vh;
    const max = Math.max(1, root.scrollHeight - vh);
    // 1. the island pulls back as the hero scrolls away
    const a = ease(clamp(y / (H * 0.4)));
    // 2. the sail west
    const s0 = H * 0.35, s1 = H * 0.95; // the sail lands as part 2 snaps in
    const k = ease(clamp((y - s0) / (s1 - s0)));
    // 3. the lobby tour fills the rest of the page
    // lobby stops sit on the parts: whole map at part 2, plaza at part 3, Fight Club at part 4
    const top = (el) => (el ? el.getBoundingClientRect().top + y : 0);
    const p2 = top(document.getElementById('finds')), p3 = top(document.querySelector('.p3')), p4 = top(document.getElementById('crew'));
    const t = y < p3 ? 0.5 * clamp((y - p2) / Math.max(1, p3 - p2)) : 0.5 + 0.5 * clamp((y - p3) / Math.max(1, p4 - p3));
    // the hand-off from the island to the lobby is a short crossfade with a small drift (none with motion off),
    // not a full-screen slide; with motion off the cameras hold still and only step between the parts
    const drift = RM ? 0 : 12;
    if (window.galiIsland) window.galiIsland.setT(RM ? 0 : a);
    if (ic) { ic.style.transform = RM ? 'none' : `translate3d(${(k * drift).toFixed(2)}vw,0,0) scale(${(1 - 0.06 * a).toFixed(4)})`; ic.style.opacity = (1 - k).toFixed(3); ic.style.visibility = k >= 1 ? 'hidden' : ''; }
    if (lc) { lc.style.transform = RM ? 'none' : `translate3d(${((k - 1) * drift).toFixed(2)}vw,0,0)`; lc.style.opacity = k.toFixed(3); lc.style.visibility = k <= 0 ? 'hidden' : 'visible'; }
    if (window.galiIsland) window.galiIsland.setActive(k < 1);
    if (lobby) lobby.setT(RM ? (y < p3 - vh / 2 ? 0 : y < p4 - vh / 2 ? 0.5 : 1) : t);
    root.style.setProperty('--d', (0.3 * a * (1 - Math.sin(Math.PI * k) * 0.8)).toFixed(3));
    root.style.setProperty('--lead', Math.max(0, 1 - y / (vh * 0.35)).toFixed(3));
  }
  addEventListener('scroll', () => requestAnimationFrame(place), { passive: true });
  addEventListener('resize', () => requestAnimationFrame(place));

  /* ---------- the reticle: scans the busy spots on Ore Island, locks on when one hits ---------- */
  const svg = document.getElementById('leaders');
  const strip = document.querySelector('.hero .hr');
  let ret = null, rx = -999, ry = -999, tgt = -1, nextHop = 0;
  if (svg) {
    svg.innerHTML = '<g class="ret"><path class="br" d="M-34 -18V-34H-18M18 -34H34V-18M34 18V34H18M-18 34H-34V18"/><circle r="14"/><path class="cx" d="M-50 0H-22M22 0H50M0 -50V-22M0 22V50"/><rect class="dot" x="-3" y="-3" width="6" height="6"/></g>';
    ret = svg.querySelector('.ret');
  }
  function onStage(c) {
    const [x, y] = window.galiIsland.toScreen(c.cx, c.cy - 6);
    const bottom = strip ? strip.getBoundingClientRect().top - 50 : innerHeight - 200;
    const rv = document.getElementById('reviews');
    if (rv && !rv.hidden) { const b = rv.getBoundingClientRect(); if (x > b.left - 50 && x < b.right + 50 && y > b.top - 50 && y < b.bottom + 50) return false; }
    return x > innerWidth * 0.52 && x < innerWidth - 60 && y > 130 && y < bottom;
  }
  function leaders(now) {
    if (!ret) return;
    const isl = window.galiIsland;
    if (!isl || innerWidth <= 1180 || scrollY > innerHeight * 0.4) { svg.style.opacity = 0; return; }
    svg.style.opacity = '';
    const r = isl.round(), claims = isl.claims();
    if (r.hit && r.winner >= 0) tgt = r.winner;
    else if (now > nextHop || tgt < 0 || !claims[tgt] || !onStage(claims[tgt])) {
      const pool = isl.occupied().filter((i) => claims[i] && onStage(claims[i]));
      const all = pool.length ? pool : claims.filter(onStage).map((c) => c.i);
      if (all.length) tgt = all[Math.floor(Math.random() * all.length)];
      nextHop = now + 1300 + Math.random() * 600;
    }
    const c = claims[tgt]; if (!c) return;
    const [x, y] = isl.toScreen(c.cx, c.cy - 6);
    if (rx < -900 || RM) { rx = x; ry = y; } else { rx += (x - rx) * 0.12; ry += (y - ry) * 0.12; }
    const lock = r.hit && r.winner === tgt;
    ret.setAttribute('transform', `translate(${rx.toFixed(1)} ${ry.toFixed(1)}) scale(${lock ? 1.25 : 1})`);
    ret.classList.toggle('lock', lock);
  }

  /* ---------- the hit: the wall flashes once ---------- */
  let wasHit = false;
  function tick() {
    const isl = window.galiIsland;
    if (isl) {
      const r = isl.round();
      if (r.hit && !wasHit && !RM && scrollY < innerHeight) { document.body.classList.add('wall-hit'); setTimeout(() => document.body.classList.remove('wall-hit'), 900); }
      wasHit = r.hit;
    }
    leaders(performance.now());
    if (!RM) requestAnimationFrame(tick);
  }

  function start() {
    if (window.galiIsland) window.galiIsland.setActive(true);
    if (lc && window.mountLobby) {
      lobby = window.galiLobby = window.mountLobby(lc, 'atlas.png');
      setTimeout(() => lobby.engine.setTime(0.03), 50);
    }
    place();
    if (RM) { setInterval(tick, 1000); }
    else requestAnimationFrame(tick);
  }
  if (document.readyState === 'complete') start(); else addEventListener('load', start, { once: true });

})();

/* ---------- one flick, one page: wheel, swipe and keys move a whole part at a time ---------- */
(() => {
  const parts = () => [...document.querySelectorAll('.part')];
  const reduce = !!window.galiCalm;
  let lock = false, lastWheel = 0;
  function current() {
    const ps = parts(), y = scrollY + 4;
    let i = 0; ps.forEach((p, k) => { if (p.offsetTop <= y) i = k; });
    return i;
  }
  // a part taller than the screen scrolls normally until its edge, then pages
  function canPage(dir) {
    const ps = parts(), p = ps[current()]; if (!p) return false;
    const top = p.offsetTop, bottom = top + p.offsetHeight, vh = innerHeight;
    if (p.offsetHeight <= vh + 4) return true;
    return dir > 0 ? scrollY + vh >= bottom - 4 : scrollY <= top + 4;
  }
  function go(dir) {
    const ps = parts(), i = current(), j = Math.max(0, Math.min(ps.length - 1, i + dir));
    if (j === i) return false;
    lock = true;
    const target = dir > 0 ? ps[j].offsetTop : Math.max(ps[j].offsetTop, ps[j].offsetTop + ps[j].offsetHeight - innerHeight);
    scrollTo({ top: target, behavior: reduce ? 'auto' : 'smooth' });
    setTimeout(() => { lock = false; }, reduce ? 150 : 850);
    return true;
  }
  addEventListener('wheel', (e) => {
    if (e.ctrlKey || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    const dir = e.deltaY > 0 ? 1 : -1;
    if (!canPage(dir)) return;              // let a tall part scroll inside
    e.preventDefault();
    const now = performance.now(), quiet = now - lastWheel > 220; lastWheel = now;
    if (lock || !quiet && Math.abs(e.deltaY) < 30) return; // swallow the trackpad's momentum tail
    go(dir);
  }, { passive: false });
  let ty = 0, tt = 0, moved = false;
  addEventListener('touchstart', (e) => { ty = e.touches[0].clientY; tt = performance.now(); moved = false; }, { passive: true });
  addEventListener('touchmove', (e) => {
    const dy = ty - e.touches[0].clientY, dir = dy > 0 ? 1 : -1;
    if (Math.abs(dy) > 6 && canPage(dir) && !e.target.closest('.rtrack, .egrid, input, textarea')) { e.preventDefault(); moved = true; }
  }, { passive: false });
  addEventListener('touchend', (e) => {
    if (!moved || lock) return;
    const dy = ty - e.changedTouches[0].clientY;
    if (Math.abs(dy) > 40 && performance.now() - tt < 900) go(dy > 0 ? 1 : -1);
  }, { passive: true });
  addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select, [contenteditable]')) return;
    const k = e.key, dir = ['ArrowDown', 'PageDown', ' '].includes(k) ? 1 : ['ArrowUp', 'PageUp'].includes(k) ? -1 : 0;
    if (!dir || (k === ' ' && e.shiftKey)) return;
    if (!canPage(dir)) return;
    e.preventDefault(); if (!lock) go(dir);
  });
})();

/* ---------- beta tester reviews type themselves out, one after another ---------- */
(() => {
  const box = document.getElementById('reviews'), track = document.getElementById('rTrack');
  if (!box || !track) return;
  const reduce = !!window.galiCalm;
  const txt = box.querySelector('.rtxt'), who = box.querySelector('.rwho'), stars = box.querySelector('.rstars-t');
  let started = false;
  function start() {
    const cards = [...track.querySelectorAll('.rcard')].map((c) => ({
      q: (c.querySelector('q') || {}).textContent || '',
      who: (c.querySelector('.who') || {}).innerHTML || '',
      stars: (c.querySelector('.rstars') || {}).outerHTML || '',
    })).filter((c) => c.q);
    if (!cards.length || started) return;
    started = true;
    let i = 0;
    const show = async () => {
      for (;;) {
        const c = cards[i % cards.length]; i++;
        stars.innerHTML = c.stars; who.innerHTML = c.who; who.classList.remove('in');
        if (reduce) { txt.textContent = c.q; who.classList.add('in'); await wait(6000); continue; }
        txt.textContent = '';
        for (const ch of c.q) { txt.textContent += ch; await wait(ch === ' ' ? 22 : 34 + Math.random() * 30); }
        who.classList.add('in');
        await wait(2600);
        while (txt.textContent.length) { txt.textContent = txt.textContent.slice(0, -2); await wait(10); }
        await wait(250);
      }
    };
    show();
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  new MutationObserver(start).observe(track, { childList: true });
  start();
})();


/* ---------- the pager and the arrival: markers on the right, and each page powers on as you land ---------- */
(() => {
  const parts = [...document.querySelectorAll('.part')];
  if (!parts.length) return;
  const reduce = !!window.galiCalm;
  // the markers
  const nav = document.createElement('nav');
  nav.className = 'pager'; nav.setAttribute('aria-label', 'Pages');
  nav.innerHTML = '<span class="pg-rail"><i></i></span>' + parts.map((p, k) => `<button type="button" aria-label="Page ${k + 1}"><b>0${k + 1}</b></button>`).join('');
  document.body.appendChild(nav);
  const btns = [...nav.querySelectorAll('button')], fill = nav.querySelector('.pg-rail i');
  btns.forEach((b, k) => b.addEventListener('click', () => scrollTo({ top: parts[k].offsetTop, behavior: reduce ? 'auto' : 'smooth' })));

  // what moves on each page, in order
  const SEL = [
    '#mark, #surface .tag, #surface .haz, #surface .hcta, #surface .reviews, #surface .win',
    '.finds .fpic, .finds .ftxt, .finds .stat, .finds .find.mini',
    '.p3 .join .frame, .p3 .field, .p3 .submit, .p3 .cardwrap, .p3 .earn .inner, .p3 .ecard, .p3 .side',
    '.p4 .chead, .p4 .cm, .p4 .cgrid',
  ];
  const HEAD = ['#surface .tag', '.ftxt h2, .find.mini h3', '#joinH, .p3 .ehead h2, .p3 .side h3', '.p4 .chead h2'];
  const GLYPH = '█▓▒░#@%&*+=<>/\\';
  function decode(el) {
    if (reduce || el.dataset.busy) return;
    const full = el.dataset.text || (el.dataset.text = el.textContent);
    el.dataset.busy = 1;
    const n = full.length, t0 = performance.now(), dur = 520 + n * 12;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur), shown = Math.floor(k * n);
      let out = full.slice(0, shown);
      for (let i = shown; i < n; i++) out += full[i] === ' ' ? ' ' : GLYPH[(Math.random() * GLYPH.length) | 0];
      el.textContent = out;
      if (k < 1) requestAnimationFrame(step); else { el.textContent = full; delete el.dataset.busy; }
    };
    requestAnimationFrame(step);
  }
  function count(el) {
    if (reduce) return;
    const target = Number(String(el.textContent).replace(/[^0-9]/g, '')) || 0;
    if (!target) return;
    const t0 = performance.now(), dur = 900;
    const step = (now) => { const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = Math.round(target * e).toLocaleString('en-US'); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  let cur = -1;
  function arrive(k) {
    if (k === cur) return;
    cur = k;
    parts.forEach((p, i) => p.classList.toggle('act', i === k));
    btns.forEach((b, i) => { b.classList.toggle('on', i === k); if (i === k) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    fill.style.height = (parts.length > 1 ? (k / (parts.length - 1)) * 100 : 0) + '%';
    if (reduce) return;
    const els = [...parts[k].querySelectorAll(SEL[k] || '')];
    els.forEach((el, i) => { el.classList.remove('arr'); el.style.setProperty('--i', i); });
    void parts[k].offsetWidth;
    els.forEach((el) => el.classList.add('arr'));
    parts[k].querySelectorAll(HEAD[k] || 'x').forEach((h, i) => setTimeout(() => decode(h), 120 + i * 140));
    if (k === 0) parts[0].querySelectorAll('[data-win="waitlist"], [data-win="beta"]').forEach((el) => setTimeout(() => count(el), 500));
  }
  function which() {
    const y = scrollY + innerHeight * 0.45;
    let k = 0; parts.forEach((p, i) => { if (p.offsetTop <= y) k = i; });
    return k;
  }
  addEventListener('scroll', () => requestAnimationFrame(() => arrive(which())), { passive: true });
  addEventListener('load', () => arrive(which()));
  arrive(which());
})();


/* phones: the store badges show on the last page (the footer keeps one quiet row there) */
(() => {
  const src = document.querySelector('.gfoot .stores'), dest = document.querySelector('.p4in');
  if (!src || !dest) return;
  const c = src.cloneNode(true); c.classList.remove('stores'); c.classList.add('stores-m'); c.setAttribute('aria-hidden', 'true');
  dest.appendChild(c);
})();

/* ---------- the crew viewer, before anyone hovers: the GALI logo on black, on a slow loop ---------- */
(() => {
  const grid = document.querySelector('.p4 .cgrid');
  if (!grid) return;
  const reel = document.createElement('div');
  reel.className = 'crewreel'; reel.setAttribute('aria-hidden', 'true');
  reel.innerHTML = '<div class="rl-logo"><img src="brand-logo-1x.png" width="165" height="73" alt="" draggable="false"><i class="rl-shine"></i></div><span class="rl-hint">&#9664;  HOVER A NAME TO DIG THEM UP</span>';
  grid.appendChild(reel);
})();


/* phones: a hint in the empty bio slot under the crew viewer */
(() => {
  const g = document.querySelector('.p4 .cgrid'); if (!g) return;
  const h = document.createElement('div'); h.className = 'tap-hint'; h.setAttribute('aria-hidden', 'true');
  h.textContent = '▲  TAP A NAME TO DIG THEM UP';
  g.appendChild(h);
})();
