// Mining Card payouts (supabase/functions/_shared/cardPay.ts): the hand-built SOL transfer must be byte-for-byte the
// one web3.js builds, signed by the card wallet, and card prices must add up.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import web3 from '@solana/web3.js';
import bs58 from 'bs58';
import { b58dec, b58enc, cardPrice, PAYOUT_FEE_LAMPORTS, seedOf, signedTransfer, transferMessage } from '../../supabase/functions/_shared/cardPay.ts';

// base58 round trips, including leading zero bytes
for (let i = 0; i < 50; i++) {
  const raw = Buffer.concat([Buffer.alloc(i % 3), crypto.randomBytes(1 + (i % 40))]);
  assert.equal(b58enc(raw), bs58.encode(raw));
  assert.deepEqual(Buffer.from(b58dec(bs58.encode(raw))), raw);
}

// the key file: 64 numbers, seed first
const kp = web3.Keypair.generate();
const seed = seedOf(JSON.stringify(Array.from(kp.secretKey)));
assert.deepEqual(Buffer.from(seed), Buffer.from(kp.secretKey.slice(0, 32)));
assert.equal(seedOf('[1,2,3]'), null);
assert.equal(seedOf('not json'), null);
assert.equal(seedOf(undefined), null);

// the transfer matches web3.js and verifies
const to = web3.Keypair.generate().publicKey;
const bh = bs58.encode(crypto.randomBytes(32));
const lamports = 123_456_789n;
const msg = transferMessage(kp.publicKey.toBytes(), to.toBytes(), lamports, b58dec(bh));
const ref = new web3.Transaction({ feePayer: kp.publicKey, recentBlockhash: bh }).add(web3.SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: to, lamports: Number(lamports) }));
assert.deepEqual(Buffer.from(msg), ref.serializeMessage());
const { tx, sig } = signedTransfer(msg, (m) => web3.Keypair.fromSecretKey(kp.secretKey) && crypto.sign(null, Buffer.from(m), crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seed)]), format: 'der', type: 'pkcs8' })));
const parsed = web3.Transaction.from(Buffer.from(tx, 'base64'));
assert.ok(parsed.verifySignatures());
assert.equal(bs58.encode(parsed.signature), sig);
assert.throws(() => transferMessage(kp.publicKey.toBytes(), to.toBytes(), 0n, b58dec(bh)));

// prices: card SOL from the dollar value, the payout fee on top to the card wallet, 1% of the card SOL to Gali
const p = cardPrice(10, 80);
assert.equal(p.sol, 125_000_000n);
assert.equal(p.pay, 125_000_000n + PAYOUT_FEE_LAMPORTS);
assert.equal(p.fee, 1_250_000n);
assert.throws(() => cardPrice(10, 0));
console.log('card payouts: transfer bytes, signature, key file and prices passed');
