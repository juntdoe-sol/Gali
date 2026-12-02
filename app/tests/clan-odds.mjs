// Clan pool: wallet derivation, round size and smart skip.
import assert from 'node:assert/strict';
import { clanSeed } from '../../supabase/functions/_shared/clanKey.ts';
import { COST_RATE, odds, sizeOf, soloSpots } from '../../supabase/functions/_shared/clanOdds.ts';
const K = 'ab'.repeat(32);
assert.equal(clanSeed(K, 3).length, 32);
assert.deepEqual(clanSeed(K, 3), clanSeed(K.toUpperCase() + '\n', 3n));
assert.notDeepEqual(clanSeed(K, 3), clanSeed(K, 4));
for (const bad of [undefined, '', 'zz', 'ab'.repeat(31)]) assert.throws(() => clanSeed(bad, 3));
assert.throws(() => clanSeed(K, 0));
const mask = 0b1111111111;
assert.equal(soloSpots(mask).length, 10);
assert.ok(Math.abs(COST_RATE - 0.11504) < 1e-9);
// 0.1 SOL on 10 solo spots of an average 10.7 SOL board: about 1 in 108
const board = Array(25).fill(428_000_000n);
const o = odds(board, mask, 10_000_000n, 1.073, 0);
assert.ok(1 / o.solo > 105 && 1 / o.solo < 112, String(1 / o.solo));
assert.equal(o.play, false); // an average board costs more than buying
assert.equal(odds(Array(25).fill(280_000_000n), mask, 10_000_000n, 1.073, 0).play, true); // a 7 SOL board
assert.equal(odds(board, mask, 10_000_000n, 1.073, 300).play, true); // a big motherlode makes it worth it
assert.equal(odds(board, 0, 10_000_000n, 1, 0).play, false);
assert.equal(odds(board, mask, 10_000_000n, NaN, 0).play, false);
assert.equal(sizeOf(5_000_000n, 500, 0n), null);
assert.deepEqual(sizeOf(2_000_000_000n, 500, 10_000_000n), { per: 10_000_000n, stake: 100_000_000n, fee: 1_000_000n });
for (let i = 0; i < 2000; i++) {
  const have = BigInt(Math.floor(Math.random() * 3e9)), spare = 10_000_000n;
  const s = sizeOf(have, 100 + Math.floor(Math.random() * 4900), spare);
  if (s) assert.ok(s.stake + s.fee + spare <= have, 'spends more than it has');
}
console.log('clan pool: wallet, size and skip rules passed');
