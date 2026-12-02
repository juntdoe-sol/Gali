/**
 * Gali Tester Cup: a 16-player Fight Club knockout (supabase/sql/tester-cup.sql). Sign up here with an X handle;
 * each match has its own private room, and a Fight Club match there between the two players counts on its own.
 * The public bracket is gali.lol/event.
 */
import { create } from 'zustand';
import { onPlayPass, playAsk, playCall } from './play';

export const CUP_PAGE = 'https://gali.lol/event';

export type CupMe = {
  id: string;
  title: string;
  status: 'signup' | 'live' | 'done';
  starts_at: string | null;
  size: number;
  prize: string;
  count: number;
  joined: boolean;
  x: string | null;
  place: number | null;
  out: boolean;
  champion: boolean | null;
  match: {
    round: number;
    rounds: number;
    need: number;
    room: string;
    ready: boolean;
    me: number;
    them: number;
    opponent: { name: string; x: string } | null;
  } | null;
};

type State = {
  cup: CupMe | null;
  busy: boolean;
  error: string | null;
  load: () => Promise<void>;
  join: (x: string) => Promise<boolean>;
  leave: () => Promise<void>;
};

export const useCup = create<State>((set) => ({
  cup: null,
  busy: false,
  error: null,
  load: async () => {
    const r = await playCall<{ cup: CupMe | null }>('cup', {});
    if (r) set({ cup: r.cup });
  },
  join: async (x) => {
    set({ busy: true, error: null });
    const r = await playAsk<{ cup: CupMe }>('cupjoin', { x: x.trim().replace(/^@/, '') });
    if (r.ok) set({ busy: false, cup: r.cup });
    else set({ busy: false, error: r.error });
    return Boolean(r.ok);
  },
  leave: async () => {
    set({ busy: true, error: null });
    const r = await playAsk<{ cup: CupMe }>('cupleave', {});
    if (r.ok) set({ busy: false, cup: r.cup });
    else set({ busy: false, error: r.error });
  },
}));

onPlayPass((wallet) => {
  if (wallet) void useCup.getState().load();
  else useCup.setState({ cup: null, error: null });
});

export const roundName = (round: number, rounds: number) =>
  round === rounds ? 'FINAL' : round === rounds - 1 ? 'SEMIFINAL' : round === rounds - 2 ? 'QUARTERFINAL' : `ROUND OF ${2 ** (rounds - round + 1)}`;
