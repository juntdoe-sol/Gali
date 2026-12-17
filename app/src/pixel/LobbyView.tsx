'use dom';
/**
 * The canvas the lobby is drawn on. A DOM component like the island and Cave Run: a plain
 * <canvas> on the web, a WebView on Android. The walking, the crowd and the touch
 * controls all run inside it; the app only sends the other players and reads back where you are.
 */
import { useEffect, useRef, type Ref } from 'react';
import { useDOMImperativeHandle, type DOMImperativeFactory, type DOMProps } from 'expo/dom';
import { LobbyEngine, type LobbyEvent, type LobbyOpts, type LobbySnap } from '../engine/lobby';
import { zoneTouches } from './zoneTouch';
import type { Look } from '../engine/types';

export interface LobbyRef extends DOMImperativeFactory {
  /** where the app's game buttons sit (ui/zones.tsx), so a finger on one is pressed even mid-walk */
  zones: (...args: any[]) => void;
  push: (...args: any[]) => void;
  goTo: (...args: any[]) => void;
  opts: (...args: any[]) => void;
  attack: (...args: any[]) => void;
  skill: (...args: any[]) => void;
  peerSkill: (...args: any[]) => void;
  jump: (...args: any[]) => void;
  ride: (...args: any[]) => void;
  grab: (...args: any[]) => void;
  /** a line over your miner's head */
  note: (...args: any[]) => void;
  /** Christmas: throw a snowball, or play another miner's */
  snowball: (...args: any[]) => void;
  peerSnowball: (...args: any[]) => void;
}

export default function LobbyView({ ref, onEvent, atlas, look, opts }: { ref: Ref<LobbyRef>; onEvent: (e: LobbyEvent) => void; atlas: string; look: Look; opts: LobbyOpts; dom?: DOMProps }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<LobbyEngine | null>(null);
  const zt = useRef<ReturnType<typeof zoneTouches> | null>(null);
  const zonesWas = useRef<unknown>(null);
  const pending = useRef<LobbySnap | null>(null);

  useDOMImperativeHandle(
    ref,
    () => ({
      zones: (z: any) => {
        zonesWas.current = z;
        zt.current?.set(z);
      },
      push: (s: any) => {
        if (engine.current) engine.current.push(s as LobbySnap);
        else pending.current = s as LobbySnap;
      },
      goTo: (id: any) => engine.current?.goTo(String(id) as never),
      opts: (o: any) => engine.current?.setOpts(o as Partial<LobbyOpts>),
      attack: () => engine.current?.attack(),
      skill: (move: unknown, color: unknown) => engine.current?.skill(move as 'jump' | 'dash' | 'burst' | 'guard', String(color)),
      peerSkill: (id: unknown, move: unknown, color: unknown) => engine.current?.peerSkill(String(id), move as 'jump' | 'dash' | 'burst' | 'guard', String(color)),
      jump: () => engine.current?.jump(),
      ride: () => engine.current?.ride(),
      grab: () => engine.current?.grab(),
      note: (text: unknown, color: unknown) => engine.current?.note(String(text), String(color)),
      snowball: () => engine.current?.snowball(),
      peerSnowball: (from: unknown, x0: unknown, y0: unknown, x1: unknown, y1: unknown, target: unknown) =>
        engine.current?.peerSnowball(String(from), Number(x0), Number(y0), Number(x1), Number(y1), typeof target === 'string' ? target : null),
    }),
    [],
  );

  // your look changed (you picked the girl or boy miner)
  useEffect(() => {
    engine.current?.setLook(look);
  }, [look.sex, look.hat, look.fit, look.pick, look.pet]);

  useEffect(() => {
    const cv = canvas.current;
    if (!cv) return;
    if (typeof document !== 'undefined') {
      document.body.style.margin = '0';
      document.body.style.overflow = 'hidden';
      document.body.style.background = '#2f7fc4';
    }
    const e = new LobbyEngine(cv, (ev) => onEvent(ev), look, opts);
    engine.current = e;
    if (pending.current) e.push(pending.current);
    void e.start(atlas);
    const z = zoneTouches((id) => onEvent({ t: 'zone', id } as never));
    z.set(zonesWas.current);
    zt.current = z;
    return () => {
      z.stop();
      e.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <canvas
      ref={canvas}
      data-gali-lobby="1"
      style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', display: 'block', imageRendering: 'pixelated', touchAction: 'none', background: '#2f7fc4', userSelect: 'none' }}
    />
  );
}
