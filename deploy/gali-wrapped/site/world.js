// The Gali map in 3D: the lobby and ORE Island as two pixel dioramas on a night sea.
// Both textures are the game's own art: the lobby captured from gali.lol, the island drawn from the game atlas.
// The 25 ORE claims on the island stand in for the 5x5 board: they light up with the scan and the favourite square.
import * as THREE from './vendor/three.module.min.js';

const CLAIMS = [[57, 115], [109, 104], [32, 142], [95, 134], [158, 109], [235, 85], [271, 105], [239, 123], [295, 142], [260, 155], [135, 142], [198, 102], [116, 173], [170, 146], [72, 155], [214, 152], [235, 189], [199, 190], [162, 182], [276, 192], [94, 193], [186, 233], [47, 181], [236, 226], [143, 208]];
const ISLE = { w: 514, h: 308 }, LOBBY = { w: 1404, h: 962 };
const COL = { sea: 0x070d20, sea2: 0x0c1a3a, rim: 0x1b2a55, cell: 0x22305e, green: 0x14f195, gold: 0xffcf4a, teal: 0x3ee6ff };
const WINS = [18, 7, 13, 2, 24, 11, 5, 20, 9, 16, 3, 22, 14, 1, 25, 8, 19, 12, 6, 23, 10, 15, 4, 21, 17];

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const tex = (src) => new Promise((ok) => new THREE.TextureLoader().load(src, (t) => { t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; t.colorSpace = THREE.SRGBColorSpace; ok(t); }, undefined, () => ok(null)));

/** a pixel diorama: the top face plus darker copies stacked under it, so the cut-out reads as a thick slab */
function slab(t, w, h, depth) {
  const g = new THREE.Group(), geo = new THREE.PlaneGeometry(w, h);
  const layers = 10;
  for (let i = layers; i >= 0; i--) {
    const shade = i === 0 ? 1 : 0.18 + 0.22 * (1 - i / layers);
    const m = new THREE.MeshBasicMaterial({ map: t, transparent: false, alphaTest: 0.5, color: new THREE.Color(shade * (i ? 0.75 : 1), shade * (i ? 0.62 : 1), shade * (i ? 0.5 : 1)) });
    const p = new THREE.Mesh(geo, m); p.rotation.x = -Math.PI / 2; p.position.y = -i * (depth / layers); g.add(p);
  }
  return g;
}

export async function mountWorld(host) {
  let gl;
  try { gl = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'low-power' }); } catch { host.dataset.world = 'off'; return null; }
  gl.setPixelRatio(Math.min(2, devicePixelRatio)); host.prepend(gl.domElement); gl.domElement.className = 'world-canvas';
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 400);

  // sea: a pixel wave texture drifting under both islands
  const wc = document.createElement('canvas'); wc.width = wc.height = 32; const wx = wc.getContext('2d');
  wx.fillStyle = '#070d20'; wx.fillRect(0, 0, 32, 32); wx.fillStyle = '#0d1a3c';
  for (const [x, y] of [[3, 4], [4, 4], [5, 4], [18, 11], [19, 11], [20, 11], [9, 20], [10, 20], [11, 20], [25, 27], [26, 27], [27, 27]]) wx.fillRect(x, y, 1, 1);
  const wt = new THREE.CanvasTexture(wc); wt.magFilter = THREE.NearestFilter; wt.minFilter = THREE.NearestFilter; wt.wrapS = wt.wrapT = THREE.RepeatWrapping; wt.repeat.set(40, 40); wt.colorSpace = THREE.SRGBColorSpace;
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), new THREE.MeshBasicMaterial({ map: wt }));
  sea.rotation.x = -Math.PI / 2; sea.position.y = -0.9; scene.add(sea);

  const [lobbyT, isleT] = await Promise.all([tex('assets/world/lobby.png'), tex('assets/world/ore-island.png')]);
  const world = new THREE.Group(); scene.add(world);
  const LW = 22, LH = LW * LOBBY.h / LOBBY.w, IW = 17, IH = IW * ISLE.h / ISLE.w;
  const lobby = lobbyT ? slab(lobbyT, LW, LH, 0.8) : new THREE.Group(); lobby.position.set(-12.5, 0, 0); world.add(lobby);
  const isle = isleT ? slab(isleT, IW, IH, 0.8) : new THREE.Group(); isle.position.set(12.5, 0.4, 1.5); world.add(isle);

  // the ferry route: lobby dock to the island, dashed like a map line
  const from = new THREE.Vector3(-12.5 + LW * (1300 / LOBBY.w - 0.5), 0.05, LH * (530 / LOBBY.h - 0.5));
  const to = new THREE.Vector3(12.5 - IW * 0.5 + 0.6, 0.45, 1.5 + IH * (150 / ISLE.h - 0.5));
  const mid = from.clone().lerp(to, 0.5); mid.y = 2.2;
  const curve = new THREE.QuadraticBezierCurve3(from, mid, to);
  const route = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(60)), new THREE.LineDashedMaterial({ color: COL.teal, dashSize: 0.35, gapSize: 0.3 }));
  route.computeLineDistances(); world.add(route);
  const boat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.25, 0.3), new THREE.MeshBasicMaterial({ color: COL.gold })); world.add(boat);

  // the 25 claims: short pillars that grow and colour with the state
  const claims = CLAIMS.map(([x, y]) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.34, 1, 0.34), new THREE.MeshBasicMaterial({ color: COL.cell }));
    m.position.set(isle.position.x + IW * (x / ISLE.w - 0.5), isle.position.y, isle.position.z + IH * (y / ISLE.h - 0.5));
    m.scale.y = 0.01; world.add(m); return m;
  });
  const beam = new THREE.Mesh(new THREE.BoxGeometry(0.5, 14, 0.5), new THREE.MeshBasicMaterial({ color: COL.gold, transparent: true, opacity: 0.0 })); world.add(beam);

  // labels in the page, pinned to the map
  const labels = ['Lobby', 'ORE Island'].map((s, i) => { const el = document.createElement('span'); el.className = 'world-label'; el.textContent = s; host.append(el); return { el, at: i ? new THREE.Vector3(12.5, 1.2, 1.5 - IH / 2 - 0.4) : new THREE.Vector3(-12.5, 1, -LH / 2 - 0.4) }; });

  const st = { mode: 'idle', progress: 0, fav: 0, heat: [] };
  let yaw = -0.15, drag = null, last = performance.now(), winAt = 0, winT = 0, visible = true;
  const el = gl.domElement;
  el.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, yaw }; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', (e) => { if (drag) yaw = drag.yaw - (e.clientX - drag.x) * 0.006; });
  const up = () => { drag = null; }; el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(host);

  function size() {
    const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return;
    gl.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix();
  }
  new ResizeObserver(size).observe(host); size();

  function paint(now) {
    requestAnimationFrame(paint);
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (!visible) return;
    const still = calm();
    if (!drag && !still) yaw += dt * 0.05;
    const focus = st.mode === 'idle' ? new THREE.Vector3(0, 0, 0) : new THREE.Vector3(8, 0, 1.5);
    const dist = (st.mode === 'idle' ? 64 : 44) * Math.max(1, 1.25 / cam.aspect), tilt = 0.95;
    const tx = focus.x + Math.sin(yaw) * dist * Math.cos(tilt), tz = focus.z + Math.cos(yaw) * dist * Math.cos(tilt), ty = dist * Math.sin(tilt);
    const k = still ? 1 : 1 - Math.pow(0.02, dt);
    cam.position.lerp(new THREE.Vector3(tx, ty, tz), k); cam.lookAt(focus);
    if (!still) { wt.offset.x += dt * 0.004; wt.offset.y += dt * 0.002; }
    const bt = (now / 9000) % 1; boat.position.copy(curve.getPoint(still ? 0.5 : bt)); boat.lookAt(curve.getPoint(Math.min(1, bt + 0.01)));

    winT += dt; if (winT > 1.1) { winT = 0; winAt++; }
    claims.forEach((c, i) => {
      let h = 0.15, col = COL.cell;
      if (st.mode === 'idle') { if (WINS[winAt % 25] - 1 === i) { h = 1.4; col = COL.gold; } }
      else if (st.mode === 'scanning' || st.mode === 'checking') { if (i < Math.floor(st.progress * 25)) { h = 0.9; col = COL.green; } }
      else if (st.mode === 'ready') { const isFav = i + 1 === st.fav; h = isFav ? 2.2 : 0.35 + 1.2 * (st.heat[i] || 0); col = isFav ? COL.gold : COL.green; }
      c.scale.y += (h - c.scale.y) * (still ? 1 : Math.min(1, dt * 8)); c.position.y = isle.position.y + c.scale.y / 2;
      c.material.color.setHex(col);
    });
    const fb = st.mode === 'ready' && st.fav ? claims[st.fav - 1] : null;
    beam.material.opacity += ((fb ? 0.35 : 0) - beam.material.opacity) * Math.min(1, dt * 4);
    if (fb) beam.position.set(fb.position.x, isle.position.y + 7, fb.position.z);

    gl.render(scene, cam);
    const w = host.clientWidth, h = host.clientHeight;
    for (const l of labels) { const p = l.at.clone().project(cam); l.el.style.transform = `translate(${Math.round((p.x + 1) / 2 * w)}px, ${Math.round((1 - p.y) / 2 * h)}px) translate(-50%, -100%)`; l.el.hidden = p.z > 1; }
  }
  requestAnimationFrame(paint);
  host.dataset.world = 'on';
  return { set(mode, o = {}) { Object.assign(st, { mode }, o); } };
}
