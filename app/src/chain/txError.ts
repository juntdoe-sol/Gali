/**
 * What to tell a player when a transaction or a sign-in does not go through: what happened, whether anything was
 * spent, and what to do next. Pure text, so every case is tested (tests/tx-error.mjs). The card is ui/TxNotice.tsx.
 */
export type TxKind = 'cancelled' | 'no-wallet' | 'closed' | 'unsure' | 'pending' | 'failed' | 'refused' | 'expired' | 'funds' | 'round' | 'busy' | 'earlier' | 'network' | 'other';
export interface TxNotice { kind: TxKind; title: string; what: string; money: string; next: string; signature?: string }

const CODE: Record<string, string> = { '-1': 'auth', '-2': 'payload', '-3': 'declined', '-4': 'unsent' };
type Raw = { message?: unknown; code?: unknown; signature?: unknown; userInfo?: { jsonRpcErrorCode?: unknown } };

/** `action`: "Deploy", "Claim ORE", "Sign in"... `signIn`: no transaction was involved, only a wallet approval. */
export function explainTx(action: string, e: unknown, signIn = false): TxNotice {
  const r = (e && typeof e === 'object' ? e : {}) as Raw;
  // the Android wallet link puts some reasons in `code` ("Timed out waiting for response"), so both are read
  const m = `${String(r.message ?? e ?? '')}${typeof r.code === 'string' && / /.test(r.code) ? ` ${r.code}` : ''}`;
  const code = CODE[String(r.userInfo?.jsonRpcErrorCode ?? r.code ?? '')] ?? String(r.code ?? '');
  const again = `Tap ${action} again when you are ready.`;
  const nothing = signIn ? 'Nothing was sent and nothing was spent.' : 'Nothing was sent. No SOL or tokens left your wallet.';
  const plain = m.replace(/\s*\(at: [^)]*\)/g, '').trim();
  const n = (kind: TxKind, title: string, what: string, money: string, next: string): TxNotice => ({ kind, title: title.toUpperCase(), what, money, next });
  // where the wallet link was when it broke (chain/client.ts adds it)
  const late = !signIn && (/\(at: wallet approval\)/.test(m) || /did not respond|check your wallet activity/i.test(m));

  if (typeof r.signature === 'string' && r.signature)
    return { ...n('pending', `${action} pending`, 'Your transaction was sent, but the network has not confirmed it yet.', 'It may still go through, so your SOL or tokens may already have moved.', 'Do not send it again yet. Open the transaction below, or check your balance in a minute.'), signature: r.signature };
  if (/Previous transaction confirmed/.test(m)) return n('earlier', 'Earlier one is done', 'A transaction you sent before has now been confirmed.', `This ${action} was not sent.`, `Check your balance first. Then ${again.charAt(0).toLowerCase()}${again.slice(1)}`);
  if (/Previous transaction failed/.test(m)) return n('earlier', 'Earlier one failed', 'A transaction you sent before did not go through.', `This ${action} was not sent. The earlier one may have cost a small network fee.`, again);
  if (/already pending/i.test(m)) return n('busy', 'One at a time', 'Another transaction is still running.', `This ${action} was not sent.`, 'Wait for the first one to finish, then try again.');
  if (/never landed/i.test(m)) return n('expired', `${action} expired`, 'The network dropped the transaction before it was recorded.', 'Nothing was spent.', again);
  if (/RoundLocked|WrongRound/.test(m)) return n('round', 'Round closed first', 'The mining round closed before your deploy got in.', 'Your SOL was not deployed. A small network fee may apply.', 'Wait for the next round, then deploy again.');
  if (/AutopilotOn/.test(m)) return n('other', 'Autopilot is running', 'You cannot deploy by hand while autopilot is on.', nothing, 'Stop autopilot first, then deploy again.');
  if (code === 'ERROR_WALLET_NOT_FOUND' || /no installed wallet|wallet not found|no wallet|found no installed/i.test(m)) return n('no-wallet', 'No wallet app found', 'Gali could not find a Solana wallet app on this phone.', nothing, 'Install a wallet app such as Phantom or Solflare, or sign in with your email.');
  // the chain or the network said no. This comes before the "declined" words: "Rejected before sending" is not the player cancelling
  const poor = /insufficient|custom program error: 0x1\b|"Custom":\s*1\b|not enough|AccountNotFound|no record of a prior credit/i.test(m);
  if (/failed on chain/i.test(m)) return n(poor ? 'funds' : 'failed', `${action} failed`, poor ? 'The network stopped the transaction because the balance was too low.' : 'The network processed the transaction and it failed.', 'The payment was undone. Only a small network fee was spent.', poor ? 'Add funds or use a smaller amount, then try again.' : `Check your balance. ${again}`);
  if (poor) return n('funds', 'Not enough balance', `Your wallet does not have enough for this ${action} and its network fee.`, nothing, 'Add funds or use a smaller amount, then try again.');
  if (/Rejected before sending|simulation failed/i.test(m)) return n('refused', `${action} refused`, 'The network checked the transaction and refused it before it was sent.', 'Nothing was spent.', `Wait a moment. ${again}`);
  if (code === 'payload') return n('refused', `${action} refused`, 'Your wallet could not accept this transaction.', nothing, `Check your balance. ${again}`);
  // Seed Vault and the other wallet apps (Solana Mobile's wallet library) use these two words for word
  if (code === 'unsent' || /transactions? not submitted/i.test(m)) return n('refused', `${action} not sent`, 'Your wallet approved it but could not send it to the network.', 'It was not submitted, so nothing should have been spent.', `Check your balance and your wallet activity. ${again}`);
  if (/auth_token not valid/i.test(m)) return n('other', 'Sign in again', 'Your wallet no longer accepts the old connection to Gali.', nothing, 'Open Profile, disconnect, then connect your wallet again.');
  // the player said no in the wallet
  if (code === 'declined' || /not signed|declin|user (?:rejected|denied|cancel)|rejected the request|denied|sign-in cancelled|sign-in was not completed/i.test(m) || (code === 'auth' && !late) || /authorization request failed/i.test(m))
    return n('cancelled', `${action} cancelled`, signIn ? 'The sign-in was not approved.' : 'The request was not approved in your wallet.', nothing, again);
  // the wallet closed or went quiet. Before the approval step nothing can have been sent; after it, only the wallet knows
  // Back, or a swipe, on the wallet's approval sheet (seen with Solana Mobile's Mock Wallet, which acts like Seed Vault)
  if (late && /CancellationException|cancelled by user|session (?:was )?closed/i.test(m)) return n('closed', `${action} cancelled`, 'Your wallet was closed before it finished.', 'If you did not approve it, nothing was sent and nothing was spent.', `If you did approve it, check your wallet activity first. If not, tap ${action} again.`);
  if ((late && /cancel|closed|timed? ?out|did not respond|abort|session/i.test(m)) || (late && /^ERROR_SESSION/.test(code)))
    return n('unsure', 'Check your wallet', 'Your wallet closed or stopped answering during the approval.', 'Gali cannot tell if it was sent.', 'Open your wallet and check its recent activity before you try again.');
  if (/^ERROR_SESSION/.test(code) || /cancel|closed|did not respond|session/i.test(m)) return n('closed', `${action} cancelled`, 'Your wallet was closed before you approved anything.', nothing, again);
  if (/pick a wallet|wallet disconnected|wallet changed|reconnect|connect a wallet/i.test(m)) return n('other', 'Wallet not connected', 'The connected wallet is missing or has changed.', nothing, 'Open Profile, connect your wallet again, then retry.');
  if (/network|fetch|timed? ?out|offline|429|50[234]|took too long|did not answer|rate/i.test(m)) return late ? n('unsure', 'Connection problem', 'The connection broke during the approval.', 'Gali cannot tell if it was sent.', 'Check your wallet activity before you try again.') : n('network', 'Connection problem', 'Gali could not reach the network.', nothing, `Check your internet. ${again}`);
  if (late) return n('unsure', 'Check your wallet', 'Something went wrong during the approval in your wallet.', 'Gali cannot tell if it was sent.', 'Check your wallet activity before you try again.');
  // Gali's own checks ("Payment not sent.", "Wallet returned an invalid signature"...) all stop before sending
  return n('other', `${action} not sent`, /^[A-Z][^{}\n]{6,130}$/.test(plain) && !/Error|0x|\bmint\b|\bat\b.*:\d/.test(plain) ? plain : 'Something went wrong before it could be sent.', nothing, `Check your balance. ${again}`);
}
