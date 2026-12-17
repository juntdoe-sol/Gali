// Swaps (src/chain/swap.ts): real Jupiter answers (recorded in swap-fixtures.json) pass the check, and every way of
// turning one against the player is refused unsigned.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import web3 from '@solana/web3.js';
import { checkSwap, toRaw } from '../src/chain/swap.ts';

const { owner, list } = JSON.parse(fs.readFileSync(new URL('./swap-fixtures.json', import.meta.url), 'utf8'));
const K = (s) => new web3.PublicKey(s);
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', SYSTEM = '11111111111111111111111111111111';
const mine = (m) => web3.PublicKey.findProgramAddressSync([K(owner).toBuffer(), K(TOKEN).toBuffer(), K(m).toBuffer()], K('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'))[0].toBase58();
const thief = web3.Keypair.generate().publicKey.toBase58();
const jup = (p) => p.ixs.find((i) => i.programId.startsWith('JUP'));
const key = (pubkey, isSigner = false, isWritable = true) => ({ pubkey, isSigner, isWritable });

assert.equal(toRaw('1.25', 9), 1_250_000_000n);
assert.equal(toRaw('.5', 6), 500_000n);
assert.equal(toRaw('0.12345678901234', 11), 12_345_678_901n);
assert.equal(toRaw('1.2.3', 9), 0n);
assert.equal(toRaw('.', 9), 0n);
assert.equal(list.length, 6);

for (const { q, p } of list) {
  checkSwap(p, q, owner, mine);
  const bad = (name, change, qq = q) => {
    const c = structuredClone(p);
    change(c);
    assert.throws(() => checkSwap(c, qq, owner, mine), /Not signed/, `${q.from} to ${q.to}: ${name}`);
  };
  const b64 = (a) => Buffer.from(a).toString('base64');
  const send = Buffer.alloc(12);
  send.writeUInt32LE(2, 0);
  send.writeBigUInt64LE(1_000_000n, 4);
  bad('SOL to someone else', (c) => c.ixs.push({ programId: SYSTEM, accounts: [key(owner, true), key(thief)], data: send.toString('base64') }));
  const xfer = Buffer.alloc(9);
  xfer[0] = 3;
  bad('token transfer', (c) => c.ixs.push({ programId: TOKEN, accounts: [key(mine(q.p ?? 'oreoU2P8bN6jkk3jbaiVxYnG1dCXcYxwhwyK9jSybcp')), key(thief), key(owner, true)], data: xfer.toString('base64') }));
  bad('approve', (c) => c.ixs.push({ programId: TOKEN, accounts: [key(mine('So11111111111111111111111111111111111111112')), key(thief), key(owner, true)], data: b64([4, 1, 0, 0, 0, 0, 0, 0, 0]) }));
  bad('close to someone else', (c) => c.ixs.push({ programId: TOKEN, accounts: [key(mine('So11111111111111111111111111111111111111112')), key(thief), key(owner, true)], data: b64([9]) }));
  bad('unknown program', (c) => c.ixs.push({ programId: thief, accounts: [], data: '' }));
  bad('second swap', (c) => c.ixs.push(jup(c)));
  bad('no swap', (c) => { c.ixs = c.ixs.filter((i) => !i.programId.startsWith('JUP')); });
  bad('another signer', (c) => jup(c).accounts.push(key(thief, true)));
  const mint = { SOL: 'So11111111111111111111111111111111111111112', ORE: 'oreoU2P8bN6jkk3jbaiVxYnG1dCXcYxwhwyK9jSybcp', SKR: 'SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3' }[q.to];
  bad('paid out elsewhere', (c) => jup(c).accounts.forEach((a) => { if (a.pubkey === mine(mint)) a.pubkey = thief; }));
  bad('unknown Jupiter instruction', (c) => { const d = Buffer.from(jup(c).data, 'base64'); d[0] ^= 1; jup(c).data = d.toString('base64'); });
  bad('second destination set to someone else', (c) => { const j = jup(c), d = Buffer.from(j.data, 'base64').subarray(0, 8).toString('hex'); if (d === 'e517cb977ae3ad2a') j.accounts[4] = key(thief); else j.accounts[6] = key(thief); });
  bad('player account kept but moved out of the destination slot', (c) => { const j = jup(c), d = Buffer.from(j.data, 'base64').subarray(0, 8).toString('hex'), at = d === 'e517cb977ae3ad2a' ? 3 : 6; j.accounts.push({ ...j.accounts[at] }); j.accounts[at] = key(thief); });
  bad('other amount', () => undefined, { ...q, inRaw: String(BigInt(q.inRaw) - 1n) });
  bad('other price', () => undefined, { ...q, outRaw: String(BigInt(q.outRaw) + 1n) });
  bad('huge speed fee', (c) => {
    const d = Buffer.alloc(9);
    d[0] = 3;
    d.writeBigUInt64LE(10_000_000_000n, 1);
    c.ixs.push({ programId: 'ComputeBudget111111111111111111111111111111', accounts: [], data: d.toString('base64') });
  });
}
console.log('swaps: six real routes pass, tampered ones refused');
