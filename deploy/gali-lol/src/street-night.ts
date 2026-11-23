/** The Gali Fightclub warehouse front at night, live: the game's own building art (app/src/engine/fightclubStreet.ts)
 *  under a night sky, its neon buzzing, the drum fires flickering, embers rising and the neon shining in the puddles. */
import { paintFightclubStreet, STREET_H, STREET_LIGHTS, STREET_W } from '../../../app/src/engine/fightclubStreet';

const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const rnd = (i: number) => { let h = Math.imul(i ^ 0x9e3779b9, 2654435761); h ^= h >>> 15; return (h >>> 0) / 4294967296; };
const hexA = (hex: string, a: number) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

export function mountStreet(canvas: HTMLCanvasElement, o: { anchorX?: number; still?: number } = {}) {
  const bld = document.createElement('canvas'); bld.width = STREET_W; bld.height = STREET_H;
  const bg = bld.getContext('2d')!; paintFightclubStreet(bg);
  // night tint over the painted building only
  bg.globalCompositeOperation = 'source-atop'; bg.fillStyle = 'rgba(16,18,52,0.5)'; bg.fillRect(0, 0, STREET_W, STREET_H); bg.globalCompositeOperation = 'source-over';
  const embers: { x: number; y: number; vy: number; vx: number; life: number; max: number }[] = [];
  let visible = true;
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(([e]) => { visible = e.isIntersecting; }) : null;
  io?.observe(canvas);
  const c = canvas.getContext('2d')!;
  const frame = (now: number) => {
    if (o.still === undefined) requestAnimationFrame(frame);
    if (!visible && o.still === undefined) return;
    let W = canvas.width, H = canvas.height;
    if (o.still === undefined) {
      const r = canvas.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
      W = Math.max(1, Math.round(r.width * dpr)); H = Math.max(1, Math.round(r.height * dpr));
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    }
    const t = reduce ? 0 : now;
    c.imageSmoothingEnabled = false;
    // sky
    const sky = c.createLinearGradient(0, 0, 0, H); sky.addColorStop(0, '#05071a'); sky.addColorStop(0.62, '#140c2c'); sky.addColorStop(1, '#22102e');
    c.fillStyle = sky; c.fillRect(0, 0, W, H);
    const px = Math.max(2, Math.round(H / 240));
    for (let i = 0; i < 140; i++) { const x = rnd(i) * W, y = rnd(i + 999) * H * 0.6, tw = 0.35 + 0.65 * Math.abs(Math.sin(t / (900 + rnd(i + 7) * 1600) + i)); c.fillStyle = `rgba(230,236,255,${tw * (0.4 + rnd(i + 3) * 0.6)})`; c.fillRect(Math.round(x), Math.round(y), px, px); }
    // moon
    const mx = W * 0.86, my = H * 0.16, mr = Math.max(14, H * 0.05);
    c.fillStyle = 'rgba(255,240,200,0.08)'; c.beginPath(); c.arc(mx, my, mr * 2.4, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#f4ead0'; c.beginPath(); c.arc(mx, my, mr, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#d8ccae'; c.fillRect(Math.round(mx - mr * 0.4), Math.round(my - mr * 0.2), px * 2, px * 2); c.fillRect(Math.round(mx + mr * 0.2), Math.round(my + mr * 0.3), px * 3, px * 2);
    // the building: integer scale, sitting on the street
    const Z = Math.max(2, Math.floor(Math.min((H * 0.78) / STREET_H, (W * (W < H ? 1.6 : 1.1)) / STREET_W)));
    const bw = STREET_W * Z, bh = STREET_H * Z, ground = Math.round(H * 0.9);
    const bx = Math.round(W * (o.anchorX ?? 0.5) - bw / 2), by = ground - bh;
    // a far skyline behind, drifting slowly
    const drift = (t / 120) % 400;
    for (let i = 0; i < 24; i++) {
      const w = (40 + rnd(i + 50) * 90) * px / 2, h = (60 + rnd(i + 80) * 160) * px / 2, x = ((i * 70 * px / 2 - drift) % (W + 200)) - 100;
      c.fillStyle = '#0d0a1e'; c.fillRect(Math.round(x), Math.round(ground - h - bh * 0.25), Math.round(w), Math.round(h + bh * 0.25));
      for (let k = 0; k < 6; k++) if (rnd(i * 13 + k) > 0.6) { c.fillStyle = 'rgba(255,214,120,0.55)'; c.fillRect(Math.round(x + rnd(i + k) * w), Math.round(ground - h - bh * 0.2 + rnd(i * 3 + k) * h), px, px); }
    }
    // street
    c.fillStyle = '#100e18'; c.fillRect(0, ground, W, H - ground);
    c.fillStyle = '#1c1928'; c.fillRect(0, ground, W, px * 2);
    c.drawImage(bld, bx, by, bw, bh);
    // lights: neon buzz, fire flicker, lamps steady (additive glow)
    c.globalCompositeOperation = 'lighter';
    const buzz = Math.floor(t / 90) % 37 === 0 || Math.floor(t / 90) % 53 === 0;
    for (const L of STREET_LIGHTS) {
      let k = 1;
      if (L.kind === 'neon') k = buzz ? 0.25 : 0.75 + 0.25 * Math.sin(t / 500 + L.y);
      else if (L.kind === 'fire') k = 0.6 + 0.4 * Math.abs(Math.sin(t / 70 + L.x) * Math.sin(t / 130 + L.y));
      else k = 0.7;
      const gx = bx + L.x * Z, gy = by + L.y * Z, gr = L.r * Z;
      const gl = c.createRadialGradient(gx, gy, 0, gx, gy, gr); gl.addColorStop(0, hexA(L.c, 0.32 * k)); gl.addColorStop(1, hexA(L.c, 0));
      c.fillStyle = gl; c.fillRect(gx - gr, gy - gr, gr * 2, gr * 2);
      // the neon reflected in the wet street
      if (L.kind === 'neon') { const ry = ground + (ground - gy) * 0.18, rr = gr * 0.7; const rg = c.createRadialGradient(gx, ry, 0, gx, ry, rr); rg.addColorStop(0, hexA(L.c, 0.16 * k * (0.8 + 0.2 * Math.sin(t / 240)))); rg.addColorStop(1, hexA(L.c, 0)); c.fillStyle = rg; c.fillRect(gx - rr, ry - rr * 0.35, rr * 2, rr * 0.7); }
    }
    c.globalCompositeOperation = 'source-over';
    // embers from the drums
    if (!reduce) {
      if (embers.length < 50 && Math.random() < 0.35) { const d = Math.random() < 0.5 ? 88 : 200; embers.push({ x: bx + (d + (Math.random() - 0.5) * 10) * Z, y: by + 172 * Z, vy: -(0.4 + Math.random() * 0.8) * Z / 2, vx: (Math.random() - 0.5) * 0.3 * Z, life: 0, max: 60 + Math.random() * 60 }); }
      for (let i = embers.length - 1; i >= 0; i--) {
        const e = embers[i]; e.life++; e.x += e.vx + Math.sin((e.life + i) / 9) * 0.2 * Z; e.y += e.vy;
        c.globalAlpha = 1 - e.life / e.max; c.fillStyle = e.life % 6 < 3 ? '#ffb347' : '#ff6a1a'; c.fillRect(Math.round(e.x), Math.round(e.y), Math.max(1, Z / 2), Math.max(1, Z / 2));
        if (e.life > e.max) embers.splice(i, 1);
      }
      c.globalAlpha = 1;
    }
    // low mist along the street
    const mist = c.createLinearGradient(0, ground - bh * 0.12, 0, H); mist.addColorStop(0, 'rgba(140,120,200,0)'); mist.addColorStop(0.5, `rgba(140,120,200,${0.07 + 0.03 * Math.sin(t / 2000)})`); mist.addColorStop(1, 'rgba(11,10,16,0.85)');
    c.fillStyle = mist; c.fillRect(0, ground - bh * 0.12, W, H - ground + bh * 0.12);
  };
  if (o.still !== undefined) frame(o.still); else requestAnimationFrame(frame);
}
