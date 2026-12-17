#!/usr/bin/env node
/**
 * One-time setup for Gali Gear: the Metaplex Core collection that holds wearable gear items (Gear 555), the same
 * items the Gali NFT market will trade. First item: the Christmas 2026 Santa Hat (G587).
 * Reuses the authority key from cert-collection.mjs (./cert-authority.json).
 *
 *   cd scripts/nft && npm install
 *   SOLANA_RPC=<mainnet RPC URL> SUPABASE_URL=https://rckvfpwtdyvvvjqqlffn.supabase.co \
 *   SUPABASE_SERVICE_ROLE_KEY=<service role key> node gear-collection.mjs
 *
 * 1. Uploads the Santa Hat images and the collection metadata to the public `gali-nft` bucket (gear/).
 * 2. Creates the "Gali Gear" collection on mainnet (the authority key pays, about 0.002 SOL).
 * 3. Writes ./.gear.env with GEAR_COLLECTION for: npx supabase secrets set --env-file scripts/nft/.gear.env
 *
 * Run it again any time: a collection already in ./gear-collection.json is reused, not made twice.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults';
import { createSignerFromKeypair, generateSigner, signerIdentity, sol } from '@metaplex-foundation/umi';
import { createCollection, mplCore } from '@metaplex-foundation/mpl-core';
import bs58 from 'bs58';

const need = (k) => {
  const v = process.env[k];
  if (!v) {
    console.error(`Set ${k} first.`);
    process.exit(1);
  }
  return v;
};
const RPC = need('SOLANA_RPC');
const SB = need('SUPABASE_URL').replace(/\/$/, '');
const KEY = need('SUPABASE_SERVICE_ROLE_KEY');
const here = (f) => new URL(f, import.meta.url);

if (!existsSync(here('cert-authority.json'))) {
  console.error('No scripts/nft/cert-authority.json. Run cert-collection.mjs first (or copy the key here).');
  process.exit(1);
}
const umi = createUmi(RPC).use(mplCore());
const secret = Uint8Array.from(JSON.parse(readFileSync(here('cert-authority.json'), 'utf8')));
const auth = createSignerFromKeypair(umi, umi.eddsa.createKeypairFromSecretKey(secret));
umi.use(signerIdentity(auth));
console.log('Collection authority:', auth.publicKey);

const bal = await umi.rpc.getBalance(auth.publicKey);
if (bal.basisPoints < sol(0.005).basisPoints) {
  console.log(`It holds ${Number(bal.basisPoints) / 1e9} SOL. Send it 0.01 SOL, then run this again.`);
  process.exit(0);
}

async function put(path, body, type) {
  const r = await fetch(`${SB}/storage/v1/object/gali-nft/${path}`, {
    method: 'POST',
    headers: { apikey: KEY, ...(KEY.startsWith('eyJ') ? { authorization: `Bearer ${KEY}` } : {}), 'content-type': type, 'x-upsert': 'true' },
    body,
  });
  if (!r.ok) throw new Error(`upload ${path}: ${r.status} ${await r.text()}`);
  return `${SB}/storage/v1/object/public/gali-nft/${path}`;
}
const files = {
  png: await put('gear/santa-hat.png', readFileSync(here('assets/santa-hat.png')), 'image/png'),
  gif: await put('gear/santa-hat.gif', readFileSync(here('assets/santa-hat.gif')), 'image/gif'),
};
const colUri = await put(
  'gear/collection.json',
  JSON.stringify({
    name: 'Gali Gear',
    symbol: 'GALI',
    description: 'Wearable gear for Gali miners: hats, clothes, shoes, weapons and pets from Gear 555. Every item works in the game and trades on the Gali NFT market.',
    image: files.png,
    external_url: 'https://gali.lol',
    properties: { files: [{ uri: files.png, type: 'image/png' }], category: 'image' },
  }),
  'application/json',
);
console.log('Uploaded', Object.values(files).join('\n  '), '\n ', colUri);

let collection;
if (existsSync(here('gear-collection.json'))) {
  collection = JSON.parse(readFileSync(here('gear-collection.json'), 'utf8')).collection;
  console.log('Reusing collection', collection);
} else {
  const col = generateSigner(umi);
  const res = await createCollection(umi, { collection: col, name: 'Gali Gear', uri: colUri, updateAuthority: auth.publicKey }).sendAndConfirm(umi);
  collection = col.publicKey;
  writeFileSync(here('gear-collection.json'), JSON.stringify({ collection, signature: bs58.encode(res.signature) }, null, 2));
  console.log('Created collection', collection);
}

writeFileSync(here('.gear.env'), `GEAR_COLLECTION=${collection}\n`, { mode: 0o600 });
console.log('\nWrote scripts/nft/.gear.env. Next:');
console.log('  npx supabase secrets set --env-file scripts/nft/.gear.env');
console.log('  npx supabase functions deploy nft --no-verify-jwt');
