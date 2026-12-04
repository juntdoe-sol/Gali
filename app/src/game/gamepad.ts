/**
 * Game controllers in the computer browser (Xbox, PlayStation, Switch Pro and most USB or Bluetooth pads, through the
 * browser's standard mapping). The phone app never runs this.
 *
 * In the game the controller presses the same keys the keyboard does, so every mode keeps one set of rules:
 *   stick or D-pad  walk (arrow keys)        A  jump, swing in Cave Run (Space)
 *   X  hit (F; J in Cave Run)                Y  ride a cart (E)
 *   LB / RB / RT  your three skills (Q, R, X) LT  grab (T)
 *   B  back / close (Escape)                 Start  mining panel (M)    Select  travel (G)
 * Fight Club reads the controller itself (`padFight`), because letters such as K and L also open pages.
 * When a window is open, the stick and D-pad move between its buttons, A presses one, B closes it, LB and RB change tab.
 */
import { Platform } from 'react-native';

const WEB = Platform.OS === 'web' && typeof window !== 'undefined' && typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function';
const DEAD = 0.35;
// standard mapping button numbers
const A = 0, B = 1, X = 2, Y = 3, LB = 4, RB = 5, LT = 6, RT = 7, SELECT = 8, START = 9, UP = 12, DOWN = 13, LEFT = 14, RIGHT = 15;
const GAME_KEYS: Record<number, string[]> = { [A]: [' '], [X]: ['f', 'j'], [Y]: ['e'], [LB]: ['q'], [RB]: ['r'], [RT]: ['x'], [LT]: ['t'], [B]: ['Escape'], [START]: ['m'], [SELECT]: ['g'] };

/** Marks a view for the controller (web only: react-native-web turns dataSet into data-pad). A window covers the game; a side panel sits beside it. */
export const PAD_WINDOW = { dataSet: { pad: 'window' } } as object;
export const PAD_SIDE = { dataSet: { pad: 'side' } } as object;

/** Fight Club is on screen: the fight reads the controller through padFight() and no keys are sent for its buttons. */
let fighting = false;
export const setPadFight = (on: boolean) => {
  fighting = on;
};
const listeners = new Set<(name: string | null) => void>();
/** Called with the controller's name when one connects, and null when the last one goes. */
export function onPad(fn: (name: string | null) => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const pad = () => {
  if (!WEB) return null;
  for (const p of navigator.getGamepads()) if (p && p.connected) return p;
  return null;
};
const pressed = (p: Gamepad, i: number) => Boolean(p.buttons[i]?.pressed || (p.buttons[i]?.value ?? 0) > 0.5);

/** The controller in Fight Club: the stick (smooth) and the six fight buttons. Null when none is connected. */
export function padFight() {
  const p = pad();
  if (!p) return null;
  const ax = p.axes[0] ?? 0, ay = p.axes[1] ?? 0;
  const mx = pressed(p, LEFT) ? -1 : pressed(p, RIGHT) ? 1 : Math.abs(ax) < 0.2 ? 0 : ax;
  const my = pressed(p, UP) ? -1 : pressed(p, DOWN) ? 1 : Math.abs(ay) < 0.25 ? 0 : ay;
  return { mx, my, jump: pressed(p, A) || my < -0.7, light: pressed(p, X), heavy: pressed(p, Y), special: pressed(p, B), dodge: pressed(p, RB) || pressed(p, RT), skill: pressed(p, LB) || pressed(p, LT) };
}

function send(type: 'keydown' | 'keyup', key: string) {
  const t = document.activeElement;
  // never type into a text box; a focused button would take Space as a click, so the game hears it from the page instead
  const target = t && t !== document.body && !/^(INPUT|TEXTAREA|BUTTON)$/.test(t.tagName) && !(t as HTMLElement).isContentEditable && t.getAttribute('role') !== 'button' ? t : document.body;
  target.dispatchEvent(new KeyboardEvent(type, { key, code: key === ' ' ? 'Space' : key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true }));
}

/* ---------------- windows: move between buttons ---------------- */
const FOCUSABLE = '[role="button"],[role="tab"],[role="link"],button,input,textarea,[role="switch"],[role="checkbox"]';
const visible = (e: Element) => {
  const r = e.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return false;
  // a see-through backdrop that closes the window when tapped is not a button to stop on
  if (r.width > innerWidth * 0.9 && r.height > innerHeight * 0.7) return false;
  const s = getComputedStyle(e as HTMLElement);
  if (s.visibility === 'hidden' || s.pointerEvents === 'none' || (e as HTMLElement).getAttribute('aria-disabled') === 'true') return false;
  // further down a scrolling window: still a stop, scrolled into view when reached
  if (r.bottom < 0 || r.top > innerHeight) return r.right > 0 && r.left < innerWidth;
  if (r.right < 0 || r.left > innerWidth) return false;
  const mid = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2)));
  return Boolean(mid && (e === mid || e.contains(mid) || mid.contains(e)));
};
/** The window on top, if any: a dialog, or the arcade and Cave Run panels (they cover the game without being one). */
function topWindow(): Element | null {
  const dialogs = [...document.querySelectorAll('[aria-modal="true"],[data-pad="window"]')].filter((d) => d.getBoundingClientRect().width > 0);
  return dialogs[dialogs.length - 1] ?? null;
}
function controls(root: Element) {
  return [...root.querySelectorAll(FOCUSABLE)].filter(visible) as HTMLElement[];
}
function ring(el: HTMLElement) {
  el.focus({ preventScroll: false });
  el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  // the gold focus outline (ui/kit.tsx FocusRing) shows after an arrow key
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: false }));
}
function move(root: Element, dx: number, dy: number) {
  const list = controls(root);
  if (!list.length) return;
  const cur = document.activeElement as HTMLElement | null;
  if (!cur || !list.includes(cur)) return ring(list[0]);
  const a = cur.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  let best: HTMLElement | null = null, score = Infinity;
  for (const el of list) {
    if (el === cur) continue;
    const b = el.getBoundingClientRect(), bx = b.left + b.width / 2, by = b.top + b.height / 2;
    const along = (bx - ax) * dx + (by - ay) * dy;
    if (along <= 4) continue;
    const across = Math.abs((bx - ax) * dy) + Math.abs((by - ay) * dx);
    const s = along + across * 2.5;
    if (s < score) {
      score = s;
      best = el;
    }
  }
  if (best) ring(best);
}
/** Press a highlighted control. react-native-web buttons run onPress on a click (a made-up Enter key does nothing). */
function activate(el: HTMLElement | null) {
  if (!el || el === document.body) return;
  if (/^(INPUT|TEXTAREA)$/.test(el.tagName)) return el.focus();
  el.click();
}
/** True for the Enter a controller sent to press a button: page shortcuts leave it alone. */
export const fromPad = (e: Event) => Boolean((e as Event & { galiPad?: boolean }).galiPad);

function nextTab(root: Element, step: number) {
  const tabs = controls(root).filter((e) => e.getAttribute('role') === 'tab');
  if (!tabs.length) return;
  const on = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
  const t = tabs[(on + step + tabs.length) % tabs.length];
  activate(t);
  ring(t);
}

/* ---------------- the loop ---------------- */
let last: boolean[] = [];
let heldDirs = new Set<string>();
let repeatAt = 0;
let raf = 0;
let named: string | null = null;

function frame() {
  raf = requestAnimationFrame(frame);
  const p = pad();
  if (!p) return release();
  const now = performance.now();
  const b = p.buttons.map((_, i) => pressed(p, i));
  const down = (i: number) => b[i] && !last[i];
  const up = (i: number) => !b[i] && last[i];
  const ax = p.axes[0] ?? 0, ay = p.axes[1] ?? 0;
  const dirs = new Set<string>();
  if (b[LEFT] || ax < -DEAD) dirs.add('ArrowLeft');
  if (b[RIGHT] || ax > DEAD) dirs.add('ArrowRight');
  if (b[UP] || ay < -DEAD) dirs.add('ArrowUp');
  if (b[DOWN] || ay > DEAD) dirs.add('ArrowDown');
  const win = fighting ? null : topWindow();
  if (fighting) {
    // Fight Club reads the stick and buttons itself (padFight); Start opens its menu
    walk(new Set());
    if (down(START)) send('keydown', 'Escape'), send('keyup', 'Escape');
  } else if (win) {
    walk(new Set());
    // a window: the stick moves between its buttons, a step at a time with a steady repeat while held
    const fresh = [...dirs].some((d) => !lastDirs.has(d));
    if (dirs.size && (fresh || now > repeatAt)) {
      repeatAt = now + (fresh ? 380 : 140);
      move(win, dirs.has('ArrowRight') ? 1 : dirs.has('ArrowLeft') ? -1 : 0, dirs.has('ArrowDown') ? 1 : dirs.has('ArrowUp') ? -1 : 0);
    }
    if (down(A)) {
      const el = document.activeElement as HTMLElement | null;
      if (el && win.contains(el) && el !== document.body) activate(el);
      else move(win, 0, 1);
    }
    if (down(B)) send('keydown', 'Escape'), send('keyup', 'Escape');
    if (down(LB) || down(LT)) nextTab(win, -1);
    if (down(RB) || down(RT)) nextTab(win, 1);
  } else if (side() && (dpad(b) || inside(side()))) {
    // the mining panel beside the game: the D-pad moves through its buttons and A presses one, while the stick still walks
    const panel = side() as Element;
    const stick = new Set<string>();
    if (ax < -DEAD) stick.add('ArrowLeft');
    if (ax > DEAD) stick.add('ArrowRight');
    if (ay < -DEAD) stick.add('ArrowUp');
    if (ay > DEAD) stick.add('ArrowDown');
    walk(stick);
    const pads = new Set<string>();
    if (b[LEFT]) pads.add('l');
    if (b[RIGHT]) pads.add('r');
    if (b[UP]) pads.add('u');
    if (b[DOWN]) pads.add('d');
    const fresh = [...pads].some((d) => !lastPads.has(d));
    if (pads.size && (fresh || now > repeatAt)) {
      repeatAt = now + (fresh ? 380 : 140);
      move(panel, pads.has('r') ? 1 : pads.has('l') ? -1 : 0, pads.has('d') ? 1 : pads.has('u') ? -1 : 0);
    }
    lastPads = pads;
    if (down(A)) activate(document.activeElement as HTMLElement | null);
    // B leaves the panel: the buttons go back to the game
    if (down(B)) (document.activeElement as HTMLElement | null)?.blur();
    for (const n of [X, Y, LB, RB, RT, LT, START, SELECT]) {
      if (down(n)) for (const k of GAME_KEYS[n]) send('keydown', k);
      if (up(n)) for (const k of GAME_KEYS[n]) send('keyup', k);
    }
  } else {
    walk(dirs);
    for (const [i, keys] of Object.entries(GAME_KEYS)) {
      const n = Number(i);
      if (down(n)) for (const k of keys) send('keydown', k);
      if (up(n)) for (const k of keys) send('keyup', k);
    }
  }
  lastDirs = dirs;
  last = b;
}
let lastDirs = new Set<string>();
let lastPads = new Set<string>();
const side = () => [...document.querySelectorAll('[data-pad="side"]')].find((d) => d.getBoundingClientRect().width > 0) ?? null;
const inside = (el: Element | null) => Boolean(el && document.activeElement && document.activeElement !== document.body && el.contains(document.activeElement));
const dpad = (b: boolean[]) => b[UP] || b[DOWN] || b[LEFT] || b[RIGHT];
/** Hold the arrow keys the stick points at; let go of the rest. */
function walk(dirs: Set<string>) {
  for (const d of heldDirs) if (!dirs.has(d)) send('keyup', d);
  for (const d of dirs) if (!heldDirs.has(d)) send('keydown', d);
  heldDirs = dirs;
}
function release() {
  walk(new Set());
  last.forEach((on, i) => on && GAME_KEYS[i]?.forEach((k) => send('keyup', k)));
  last = [];
}

function connected() {
  const p = pad();
  const name = p ? p.id.replace(/\s*\(.*$/, '').trim() || 'Controller' : null;
  if (name === named) return;
  named = name;
  listeners.forEach((fn) => fn(name));
  if (p && !raf) raf = requestAnimationFrame(frame);
  if (!p && raf) {
    cancelAnimationFrame(raf);
    raf = 0;
    release();
  }
}

/** Start listening for controllers (computer browser only). */
export function startGamepad() {
  if (!WEB) return;
  window.addEventListener('gamepadconnected', connected);
  window.addEventListener('gamepaddisconnected', connected);
  connected();
}
