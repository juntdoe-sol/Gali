/** The result card of a transaction that did not go through (phone app only: ui/TxNotice.tsx). */
import { create } from 'zustand';
import { explainTx, type TxNotice } from '../chain/txError';
import { PHONE_APP } from '../ui/layout';

export const useTxNotice = create<{ notice: TxNotice | null }>(() => ({ notice: null }));
export const closeTxNotice = () => useTxNotice.setState({ notice: null });

/** Thrown on after a card was shown, so an outer handler does not show a second one. */
export class CardShown extends Error {}

/** Phone app: show the card and return its short line. In a browser: null, and the caller shows what it always did. */
export function txCard(action: string, e: unknown, signIn = false): string | null {
  if (!PHONE_APP) return null;
  if (e instanceof CardShown) return e.message; // the card is already up for this one
  console.warn('[gali] not done', action, e);
  const notice = explainTx(action, e, signIn);
  useTxNotice.setState({ notice });
  return `${notice.what} ${notice.money}`;
}
