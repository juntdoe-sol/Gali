/**
 * gali.lol/event: the game's own Fight Club stages, running live on the page (built to site/event/stage-live.js).
 * Same art and motion as the game (app/src/engine/fightclubStreetStages.ts): swinging lamps, crowd helmet lamps,
 * camera flashes, roof lights, welding sparks, plus a crowd cheer every few seconds.
 * Build: npx esbuild deploy/gali-lol/src/stage-live.ts --bundle --minify --format=iife --outfile=deploy/gali-lol/site/event/stage-live.js
 */
import { loadAtlas } from '../../../app/src/engine/art';
import { paintStreetScene, animateStreetScene } from '../../../app/src/engine/fightclubStreetStages';
import { WH, WW, WX0, WY0, type Scene } from '../../../app/src/engine/fightclubArt';
import { mountStreet } from './street-night';

type Opts = { focusY?: number; cheer?: boolean };
const scenes = new Map<string, Scene>();
let atlas: Promise<void> | null = null;
const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const hexA = (hex: string, a: number) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

function mount(canvas: HTMLCanvasElement, id: 'pit' | 'grotto' | 'refinery', o: Opts = {}) {
  atlas ??= loadAtlas('/atlas.png').catch(() => undefined);
  let alive = true, visible = true;
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(([e]) => { visible = e.isIntersecting; }) : null;
  io?.observe(canvas);
  void atlas.then(() => {
    const scene = scenes.get(id) ?? paintStreetScene({ id } as never);
    scenes.set(id, scene);
    const c = canvas.getContext('2d')!;
    const frame = (now: number) => {
      if (!alive) return;
      requestAnimationFrame(frame);
      if (!visible) return;
      const r = canvas.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
      const W = Math.max(1, Math.round(r.width * dpr)), H = Math.max(1, Math.round(r.height * dpr));
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      c.imageSmoothingEnabled = false;
      // cover the box with the stage, a slow drift so the camera breathes
      const Z = Math.max(W / WW, H / WH);
      const drift = reduce ? 0 : Math.sin(now / 6000) * 0.5 + 0.5;
      const ox = (W - WW * Z) * (0.5 + (drift - 0.5) * 0.4), oy = (H - WH * Z) * (o.focusY ?? 0.3);
      const sx = (x: number) => ox + (x - WX0) * Z, sy = (y: number) => oy + (y - WY0) * Z;
      c.fillStyle = '#0b0a10'; c.fillRect(0, 0, W, H);
      c.drawImage(scene.cv, ox, oy, WW * Z, WH * Z);
      const t = reduce ? 0 : now;
      animateStreetScene(c as never, { id } as never, t, sx, sy, Z);
      for (const [tx, ty] of scene.lamps) {
        const fl = 0.8 + 0.2 * Math.sin(t / 90 + tx) * Math.sin(t / 37 + ty), lx = tx + Math.sin(t / 900 + tx) * 1.5;
        const gl = c.createRadialGradient(sx(lx), sy(ty + 4), 0, sx(lx), sy(ty + 4), 40 * Z);
        gl.addColorStop(0, hexA(scene.lamp, 0.3 * fl)); gl.addColorStop(1, hexA(scene.lamp, 0));
        c.fillStyle = gl; c.fillRect(sx(lx - 40), sy(ty - 36), 80 * Z, 80 * Z);
        c.strokeStyle = '#8a8a96'; c.lineWidth = Math.max(1, Z * 0.6); c.beginPath(); c.moveTo(sx(tx), sy(2)); c.lineTo(sx(lx), sy(ty)); c.stroke();
        c.fillStyle = '#2a2a34'; c.fillRect(sx(lx - 3), sy(ty), 6 * Z, 2 * Z);
        c.fillStyle = `rgba(255,${Math.round(200 + 40 * fl)},120,1)`; c.fillRect(sx(lx - 2), sy(ty + 2), 4 * Z, 4 * Z);
      }
      // the crowd's helmet lamps; every 7 seconds a cheer runs through them
      const cheer = o.cheer !== false && !reduce && (t % 7000) < 900;
      for (let k = 0; k < scene.crowd.length; k++) {
        const [cx, cy] = scene.crowd[k];
        if ((Math.floor(t / 400) + k * 7) % 11 === 0) continue;
        const hop = cheer && k % 2 ? Math.round(Math.sin(t / 60 + k)) : 0;
        c.fillStyle = '#fff3b0'; c.fillRect(sx(cx), sy(cy - 1 + hop), Math.max(1, Z), Math.max(1, Z));
      }
    };
    requestAnimationFrame(frame);
  });
  return () => { alive = false; io?.disconnect(); };
}
(window as unknown as { GaliStage: unknown }).GaliStage = { mount, street: (cv: HTMLCanvasElement, o?: { anchorX?: number }) => { atlas ??= loadAtlas('/atlas.png').catch(() => undefined); void atlas.then(() => mountStreet(cv, o)); } };
