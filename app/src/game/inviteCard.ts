/**
 * The invite card: a 2.4 second looping GIF (600x338) made in the browser from the player's name and invite code,
 * for the Profile > INVITE FRIENDS panel's SAVE CARD (web only; the phone app shares the link instead).
 * Drawn on a canvas frame by frame, then encoded with gifenc on one shared palette.
 */
import { Asset } from 'expo-asset';
import { applyPalette, GIFEncoder, quantize } from 'gifenc';
import { F } from '../ui/kit';
import { INVITE_BONUS, INVITE_NUGS } from './referrals';

const W = 600;
const H = 338;
const FRAMES = 30;
const DELAY = 80; // ms a frame
const GOLD = '#ffcf4a';
const GREEN = '#14f195';
const TEAL = '#3ee6ff';
const NAVY = '#070d20';
const CREAM = '#f4ead2';

const ART = {
  logo: require('../../assets/brand/wordmark.png'), // the official GALI logo
  nugs: require('../../assets/icons/nugs.png'),
};

/* ---------------- the pick and the rock, drawn cell by cell so they stay pixel art ---------------- */
const CELL = 4;
/** head up, grip at the bottom middle (column 9, row 17): e outline, H/h steel, b gold band, w/W wood */
const PICK = [
  '.....eeeeeeeee.....',
  '...eeHHHHHHHHHee...',
  '.eehhhhhhhhhhhhhee.',
  'ehhhe.ebbbbe...ehhe',
  'ehe...ebwWbe....ehe',
  'e.....ebwWbe......e',
  ...Array(12).fill('.......ewWe........'),
];
const PICK_COL: Record<string, string> = { e: '#262a3a', H: '#e6ecf8', h: '#9aa6c0', b: '#ffcf4a', w: '#8a5a2e', W: '#c08848' };
const ROCK = [
  '.....eeeeeee......',
  '...eessssssseee...',
  '..esssSssssssse...',
  '.essSSssgssssssee.',
  'esssssssssssGsse..',
  'essgsssssssssssse.',
  'esssssssSsssgssse.',
  'essssGssssssssssse',
  'eeeeeeeeeeeeeeeeee',
];
const ROCK_COL: Record<string, string> = { e: '#1f1a24', s: '#6f6878', S: '#9d95a6', g: '#c8a03a', G: '#ffcf4a' };
const PIVOT = { x: 485, y: 190 };
const ROCK_AT = { x: 486, y: 244 };
const easeIn = (x: number) => x * x * x;
const easeOut = (x: number) => 1 - (1 - x) ** 2;
/** the pick's angle (radians, 0 = head up, + = towards the rock) for frame f of 30 */
function pickAngle(f: number) {
  const deg = (d: number) => (d * Math.PI) / 180;
  if (f < 14) return deg(100 - 150 * easeOut(f / 14)); // lifted back over the shoulder
  if (f < 19) return deg(-50 + Math.sin((f - 14) * 1.3) * 3); // held up, a small tremble
  if (f < 22) return deg(-50 + 168 * easeIn((f - 18) / 3)); // brought down hard
  if (f < 26) return deg(118); // the front point bites into the rock
  return deg(118 - 18 * ((f - 25) / 4)); // pulled back out
}
function drawCells(g: CanvasRenderingContext2D, rows: string[], col: Record<string, string>, ox: number, oy: number, angle = 0, px = 0, py = 0) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  for (let y = 0; y < rows.length; y++) {
    for (let x = 0; x < rows[y].length; x++) {
      const k = rows[y][x];
      if (k === '.') continue;
      g.fillStyle = col[k];
      const dx = (x - px) * CELL;
      const dy = (y - py) * CELL;
      const rx = Math.round((ox + dx * c - dy * s) / 2) * 2;
      const ry = Math.round((oy + dx * s + dy * c) / 2) * 2;
      g.fillRect(rx, ry, CELL + (angle ? 1 : 0), CELL + (angle ? 1 : 0));
    }
  }
}
function drawStrike(g: CanvasRenderingContext2D, f: number) {
  const impact = f >= 21 && f < 26;
  const k = f - 21; // frames since the hit
  // the rock shakes on the hit and its gold flashes
  const shake = impact && k < 3 ? (k % 2 ? -3 : 3) : 0;
  const col = impact && k < 2 ? { ...ROCK_COL, g: '#fff4c2', G: '#ffffff' } : ROCK_COL;
  drawCells(g, ROCK, col, ROCK_AT.x + shake, ROCK_AT.y);
  // the pick, turning round the miner's grip
  drawCells(g, PICK, PICK_COL, PIVOT.x, PIVOT.y, pickAngle(f), 9, 17);
  if (f >= 21) {
    // sparks burst out from where the head lands, then fall
    const hx = 510;
    const hy = 244;
    const life = f - 21;
    if (life < 5) {
      for (let i = 0; i < 9; i++) {
        const a = -Math.PI * (0.1 + 0.8 * (i / 8));
        const r = 10 + life * 9;
        g.fillStyle = i % 3 ? '#ffcf4a' : '#fff4c2';
        g.fillRect(Math.round(hx + Math.cos(a) * r), Math.round(hy + Math.sin(a) * r + life * life * 1.2), life < 3 ? 4 : 3, life < 3 ? 4 : 3);
      }
      // rock chips
      for (let i = 0; i < 4; i++) {
        g.fillStyle = '#6f6878';
        g.fillRect(Math.round(hx - 8 + (i - 1.5) * life * 7), Math.round(hy - 6 - life * 6 + life * life * 2), 4, 4);
      }
    }
    // a gold nugget pops out and lands on the grass
    const n = Math.min(1, (f - 21) / 8);
    const nx = Math.round(hx + 26 * n);
    const ny = Math.round(hy - 10 - 40 * Math.sin(n * Math.PI) + 34 * n);
    g.fillStyle = '#3a2a10';
    g.fillRect(nx - 1, ny - 1, 10, 8);
    g.fillStyle = '#ffcf4a';
    g.fillRect(nx, ny, 8, 6);
    g.fillStyle = '#fff4c2';
    g.fillRect(nx + 1, ny + 1, 3, 2);
  }
}

function img(src: number): Promise<HTMLImageElement> {
  return new Promise((ok, no) => {
    const i = new window.Image();
    i.onload = () => ok(i);
    i.onerror = () => no(new Error('art did not load'));
    i.src = Asset.fromModule(src).uri;
  });
}
/** the same "random" every time for a seed, so the loop is steady */
const rnd = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/** Make the card. Resolves to a GIF blob. */
export async function makeInviteGif(name: string, code: string): Promise<Blob> {
  await document.fonts?.ready;
  const [logo, nugs] = await Promise.all([img(ART.logo), img(ART.nugs)]);
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingEnabled = false;
  const who = (name || 'A Gali miner').toUpperCase().slice(0, 14);
  const bonus = INVITE_BONUS.toLocaleString();

  const draw = (f: number) => {
    const t = f / FRAMES; // 0..1 around the loop
    // night sky
    g.fillStyle = NAVY;
    g.fillRect(0, 0, W, H);
    for (let i = 0; i < 46; i++) {
      const on = Math.sin((t + rnd(i)) * Math.PI * 2) > 0.2;
      g.fillStyle = on ? CREAM : '#26304f';
      const s = rnd(i + 99) > 0.8 ? 3 : 2;
      g.fillRect(Math.floor(rnd(i + 7) * W), Math.floor(rnd(i + 31) * 210), s, s);
    }
    // soil with buried ore along the bottom
    g.fillStyle = '#3a2316';
    g.fillRect(0, 286, W, 52);
    g.fillStyle = '#5bbf4e';
    g.fillRect(0, 280, W, 6);
    g.fillStyle = '#3a8a39';
    g.fillRect(0, 286, W, 3);
    for (let i = 0; i < 14; i++) {
      const x = 18 + i * 42 + Math.floor(rnd(i + 3) * 18);
      const y = 298 + Math.floor(rnd(i + 5) * 26);
      g.fillStyle = rnd(i + 11) > 0.5 ? '#6b4428' : '#4a2e1b';
      g.fillRect(x, y, 9, 6);
      if (Math.floor(t * 6 + i) % 6 === 0) {
        g.fillStyle = GOLD;
        g.fillRect(x + 3, y - 2, 3, 3);
      }
    }
    // frame
    g.fillStyle = GOLD;
    g.fillRect(0, 0, W, 4);
    g.fillRect(0, H - 4, W, 4);
    g.fillRect(0, 0, 4, H);
    g.fillRect(W - 4, 0, 4, H);

    // left: who is inviting, and what you both get
    g.drawImage(logo, 26, 16, 165, 73); // 1 logo pixel = 1 card pixel
    g.textBaseline = 'alphabetic';
    g.fillStyle = TEAL;
    g.font = `14px ${F.tiny}`;
    g.fillText("YOU'RE INVITED", 30, 104);
    g.fillStyle = CREAM;
    g.font = `46px ${F.display}`;
    g.fillText(`${who}`, 28, 146);
    g.font = `26px ${F.display}`;
    g.fillStyle = '#c9d4f2';
    g.fillText('wants you mining ORE with them', 30, 174);

    // the reward, pulsing
    const pulse = 1 + 0.06 * Math.sin(t * Math.PI * 4);
    g.save();
    g.translate(30, 186);
    g.fillStyle = 'rgba(255,207,74,0.14)';
    g.fillRect(0, 0, 330, 54);
    g.strokeStyle = GOLD;
    g.lineWidth = 3;
    g.strokeRect(1.5, 1.5, 327, 51);
    const ns = Math.round(34 * pulse);
    g.drawImage(nugs, 12 - (ns - 34) / 2, 10 - (ns - 34) / 2, ns, ns);
    g.fillStyle = GOLD;
    g.font = `30px ${F.display}`;
    g.fillText(`${bonus} PTS + ${INVITE_NUGS} NUGS`, 56, 37);
    g.restore();
    g.fillStyle = '#8ea2cc';
    g.font = `15px ${F.body}`;
    g.fillText('for both of you, on your first mining round', 30, 260);

    // right: a miner's pick, raised slowly, brought down hard on an ore rock: chips and a nugget fly
    drawStrike(g, f);

    // the code
    g.fillStyle = 'rgba(20,241,149,0.12)';
    g.fillRect(392, 22, 180, 88);
    g.strokeStyle = GREEN;
    g.lineWidth = 3;
    g.strokeRect(393.5, 23.5, 177, 85);
    g.fillStyle = '#8ea2cc';
    g.font = `12px ${F.tiny}`;
    g.fillText('INVITE CODE', 406, 44);
    g.fillStyle = GREEN;
    g.font = `36px ${F.display}`;
    g.fillText(code, 406, 80);
    g.fillStyle = CREAM;
    g.font = `12px ${F.body}`;
    g.fillText('play.gali.lol', 406, 99);
  };

  // one palette for the whole loop, from a few frames
  const sample: number[] = [];
  for (const f of [0, 7, 15, 22]) {
    draw(f);
    const d = g.getImageData(0, 0, W, H).data;
    for (let i = 0; i < d.length; i += 16) sample.push(d[i], d[i + 1], d[i + 2], d[i + 3]);
  }
  const palette = quantize(new Uint8Array(sample), 96);
  const gif = GIFEncoder();
  for (let f = 0; f < FRAMES; f++) {
    draw(f);
    const { data } = g.getImageData(0, 0, W, H);
    gif.writeFrame(applyPalette(data, palette), W, H, { palette: f === 0 ? palette : undefined, delay: DELAY, repeat: 0 });
  }
  gif.finish();
  return new Blob([new Uint8Array(gif.bytes())], { type: 'image/gif' });
}

/** Make the card and download it. */
export async function saveInviteGif(name: string, code: string) {
  const blob = await makeInviteGif(name, code);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `gali-invite-${code}.gif`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(link.href), 4000);
}
