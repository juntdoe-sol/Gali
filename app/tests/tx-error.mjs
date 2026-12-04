// What the phone app tells a player after a transaction error, rejection or cancellation (src/chain/txError.ts).
// The real messages come from chain/client.ts, the wallet adapter and Solana nodes.
import assert from 'node:assert/strict';
import { explainTx } from '../src/chain/txError.ts';
const err = (message, more = {}) => Object.assign(new Error(message), more);
const cases = [
  ['declined in the wallet', err('transaction not signed', { code: -3 }), 'cancelled', /Nothing was sent/],
  ['declined, words only', err('User declined the request (at: wallet approval)'), 'cancelled', /Nothing was sent/],
  ['declined, raw native error', { message: 'x', code: 'JSON_RPC_ERROR', userInfo: { jsonRpcErrorCode: -3 } }, 'cancelled', /Nothing was sent/],
  ['authorization refused', err('authorization request failed (at: wallet authorization)', { code: -1 }), 'cancelled', /Nothing was sent/],
  ['wallet closed before approval', err('java.util.concurrent.CancellationException (at: opening wallet)'), 'closed', /Nothing was sent/],
  ['session closed early', err('The session was closed', { code: 'ERROR_SESSION_CLOSED' }), 'closed', /Nothing was sent/],
  ['wallet closed during approval', err('java.util.concurrent.CancellationException (at: wallet approval)', { code: 'EUNSPECIFIED' }), 'closed', /did not approve it, nothing was sent/],
  ['wallet silent', err('Wallet did not respond. Check your wallet activity before trying again.'), 'unsure', /cannot tell/],
  // word for word what Solana Mobile's wallet library answers (Seed Vault Wallet, Phantom, Solflare), through React Native
  ['Seed Vault: sign declined', err('-3/sign request declined (at: wallet approval)', { code: -3 }), 'cancelled', /Nothing was sent/],
  ['Seed Vault: sign declined, unmapped', { message: 'sign request declined', code: 'JSON_RPC_ERROR', userInfo: { jsonRpcErrorCode: -3 } }, 'cancelled', /Nothing was sent/],
  ['Seed Vault: connect declined', err('-1/authorization request declined (at: wallet authorization)', { code: -1 }), 'cancelled', /Nothing was sent/],
  ['Seed Vault: payload refused', err('payloads invalid for signing (at: wallet approval)', { code: -2 }), 'refused', /Nothing was sent/],
  ['Seed Vault: approved, not submitted', err('transactions not submitted (at: wallet approval)', { code: -4 }), 'refused', /not submitted/],
  ['Seed Vault: stale sign-in', err('auth_token not valid for signing (at: wallet approval)', { code: -1 }), 'other', /Nothing was sent/],
  ['wallet sheet closed at once', { message: 'Local association cancelled by user (at: opening wallet)', code: 'Session not established: Local association cancelled by user' }, 'closed', /Nothing was sent/],
  ['no answer for 90 seconds', { message: 'java.util.concurrent.ExecutionException (at: wallet approval)', code: 'Timed out waiting for response' }, 'unsure', /cannot tell/],
  ['no wallet app', err('Found no installed wallet that supports the mobile wallet protocol.', { code: 'ERROR_WALLET_NOT_FOUND' }), 'no-wallet', /Nothing was sent/],
  ['outcome unknown', err('Transaction outcome unknown. Do not repeat. Check signature: abc', { signature: 'abc' }), 'pending', /may still go through/],
  ['refused in simulation is not a cancel', err('Rejected before sending (nothing was spent): Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1771'), 'refused', /Nothing was spent/],
  ['too little SOL', err('Rejected before sending (nothing was spent): Transaction simulation failed: insufficient lamports 5, need 9'), 'funds', /Nothing was sent/],
  ['too little SOL, own check', err('insufficient SOL'), 'funds', /Nothing was sent/],
  ['no SKR at all', err('Not enough SKR in your wallet. Nothing was sent. (at: building transaction)'), 'funds', /Nothing was sent/],
  ['failed on chain', err('Transaction failed on chain (network fee may apply): {"InstructionError":[3,{"Custom":6001}]}'), 'failed', /small network fee/],
  ['dropped', err("The transaction never landed (the network dropped it). Nothing was spent. Try again."), 'expired', /Nothing was spent/],
  ['round closed', err('RoundLocked'), 'round', /not deployed/],
  ['two at once', err('A transaction is already pending'), 'busy', /not sent/],
  ['earlier one landed', err('Previous transaction confirmed. Refresh balances before another action.'), 'earlier', /not sent/],
  ['earlier one failed', err('Previous transaction failed on chain; network fee may apply. Review before retrying.'), 'earlier', /not sent/],
  ['offline', err('Network request failed'), 'network', /Nothing was sent/],
  ['read timed out', err('Network read timed out'), 'network', /Nothing was sent/],
  ['wallet changed', err('Wallet changed; reconnect before signing'), 'other', /Nothing was sent/],
  ['our own check', err('This payment is not going to Gali. Payment not sent.'), 'other', /Nothing was sent/],
  ['seen on Android: our own check with the step on it', err('SKR mint is not a token (at: building transaction)'), 'other', /Nothing was sent/],
  ['our own check with the step on it', err('This payment is not going to Gali. Payment not sent. (at: building transaction)'), 'other', /Nothing was sent/],
  ['a stack of noise', err('TypeError: undefined is not a function {"a":1}'), 'other', /Nothing was sent/],
  ['nothing at all', undefined, 'other', /Nothing was sent/],
];
for (const [name, e, kind, money] of cases) {
  const n = explainTx('Deploy', e);
  assert.equal(n.kind, kind, `${name}: ${n.kind}`);
  assert.match(n.money, money, name);
  for (const action of ['Claim ORE', 'Buy NUGS', 'Autopilot', 'Return SOL']) assert.ok(explainTx(action, e).title.length <= 20, `${name}: title too long for a phone: ${explainTx(action, e).title}`);
  for (const k of ['title', 'what', 'money', 'next']) {
    assert.ok(n[k].length > 8 && n[k].length < 140, `${name}: ${k} "${n[k]}"`);
    assert.ok(!/undefined|\[object|\{"|Exception|0x|\(at:/.test(n[k]), `${name}: technical words in ${k}: ${n[k]}`);
  }
}
// "nothing was sent" is never said when it might have been
for (const [name, e, kind] of cases) if (['unsure', 'pending'].includes(kind)) assert.ok(!/Nothing was/.test(JSON.stringify(explainTx('Swap', e))), name);
assert.equal(explainTx('Swap', err('x', { signature: 'sig1' })).signature, 'sig1');
assert.match(explainTx('Sign in', err('Sign-in cancelled.'), true).title, /SIGN IN CANCELLED/);
assert.match(explainTx('Sign in', err('declined'), true).money, /nothing was spent/);
console.log(`transaction messages: ${cases.length} cases say what happened, the money and the next step`);
