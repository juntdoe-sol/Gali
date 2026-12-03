// The pool worker's solo spots must be the same 10 the app and ORE use.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import os from 'node:os'; import path from 'node:path';
const req = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const out = path.join(os.tmpdir(), 'gali-clan-solo.cjs');
await build({ stdin: { contents: "export {soloMask,bs58} from '../supabase/functions/clan-pool/core.ts'; export {distributionMask} from './src/chain/ore/accounts'; export {keccak_256} from '@noble/hashes/sha3';", resolveDir: root, loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: out, nodePaths: [path.join(root, 'node_modules')], logLevel: 'error',
  plugins: [{ name: 'deps', setup(b) { b.onResolve({ filter: /deps\.ts$/ }, () => ({ path: 'deps', namespace: 'deps' })); b.onLoad({ filter: /.*/, namespace: 'deps' }, () => ({ resolveDir: root, contents: "export * from '@solana/web3.js';export {keccak_256} from '@noble/hashes/sha3';export {Buffer} from 'node:buffer';" })); } }] });
const k = req(out);
for (let i = 494000n; i < 496000n; i++) assert.equal(k.soloMask(i), k.distributionMask(i, k.keccak_256), `round ${i}`);
console.log('clan pool: solo spots match ORE for 2000 rounds');
