/**
 * Frame-rate caps. Every engine draws from requestAnimationFrame, which runs at the screen's refresh rate: up to
 * 120 times a second on a Seeker. A pixel world looks the same at 30, and drawing less keeps the phone cool and the
 * battery longer. The game's own clocks run on elapsed time (dt), so a cap never slows the game down.
 *
 * - Phone (the Android app's WebView or a phone browser): the town, ORE Island and the cave draw at 30 a second;
 *   Fight Club and the Arena at 60, where fast hits need it.
 * - Desktop: 60 for everything.
 * - `?fps=N` in the URL overrides it (testing).
 */
export type PaceKind = 'world' | 'action';

/** A phone (the Android app's WebView or a phone browser). */
export const isPhone = (() => {
  if (typeof navigator === 'undefined') return false;
  if (/Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent || '')) return true;
  try {
    return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches;
  } catch {
    return false;
  }
})();

const override = (() => {
  try {
    const n = Number(new URLSearchParams(globalThis.location?.search ?? '').get('fps'));
    return Number.isFinite(n) && n >= 5 && n <= 240 ? n : 0;
  } catch {
    return 0;
  }
})();

/** The frames per second an engine of this kind aims for on this device. */
export function capFps(kind: PaceKind): number {
  if (override) return override;
  return isPhone && kind === 'world' ? 30 : 60;
}

/**
 * A gate for a requestAnimationFrame loop: true when it is time to draw a frame. Keeps the loop scheduled every
 * screen refresh (so it starts again at once) but skips the work in between.
 */
export function pacer(kind: PaceKind): (t: number) => boolean {
  const ms = 1000 / capFps(kind);
  let lastAt = -Infinity;
  return (t: number) => {
    // a little slack: refresh timestamps jitter by a fraction of a millisecond
    if (t - lastAt < ms - 1.5) return false;
    // step on a steady clock, so a 90 Hz screen gives 60 (two refreshes of three), not 45; after a stall, start again from now
    // and never ahead of now, or a 60.3 Hz panel would drop a frame every few seconds
    lastAt = t - lastAt > ms * 2 ? t : Math.min(t, lastAt + ms);
    return true;
  };
}
