// Mining Card payouts: the card wallet's key (CARD_KEY, a solana-keygen JSON array) and one plain SOL transfer,
// built and signed here with no Solana SDK. Pure apart from the ed25519 signer passed in, so tests can check the bytes.

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function b58enc(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = '1' + s; }
  return s;
}

export function b58dec(s: string): Uint8Array {
  let n = 0n;
  for (const c of s) {
    const i = B58.indexOf(c);
    if (i < 0) throw new Error('bad base58');
    n = n * 58n + BigInt(i);
  }
  const out: number[] = [];
  while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return Uint8Array.from(out);
}

/** The 32-byte seed from a solana-keygen JSON key (64 numbers: seed then public key), or null. */
export function seedOf(json: string | undefined): Uint8Array | null {
  try {
    const a = JSON.parse(json ?? '');
    if (!Array.isArray(a) || a.length !== 64 || !a.every((x) => Number.isInteger(x) && x >= 0 && x < 256)) return null;
    return Uint8Array.from(a.slice(0, 32));
  } catch {
    return null;
  }
}

const SYSTEM = new Uint8Array(32); // 11111111111111111111111111111111

/** The unsigned message of a legacy transaction with one System transfer `from` -> `to`. */
export function transferMessage(from: Uint8Array, to: Uint8Array, lamports: bigint, blockhash: Uint8Array): Uint8Array {
  if (from.length !== 32 || to.length !== 32 || blockhash.length !== 32) throw new Error('bad key');
  if (lamports <= 0n) throw new Error('bad amount');
  const data = new Uint8Array(12);
  const dv = new DataView(data.buffer);
  dv.setUint32(0, 2, true); // Transfer
  dv.setBigUint64(4, lamports, true);
  return Uint8Array.from([
    1, 0, 1, // one signer (the payer), no read-only signers, one read-only account (the System program)
    3, ...from, ...to, ...SYSTEM,
    ...blockhash,
    1, // one instruction
    2, 2, 0, 1, // program index 2, accounts [0, 1]
    data.length, ...data,
  ]);
}

/** A signed transaction (base64) and its signature (base58), from a message and its signer. */
export function signedTransfer(message: Uint8Array, sign: (m: Uint8Array) => Uint8Array): { tx: string; sig: string } {
  const s = sign(message);
  if (s.length !== 64) throw new Error('bad signature');
  const raw = Uint8Array.from([1, ...s, ...message]);
  let bin = '';
  for (const b of raw) bin += String.fromCharCode(b);
  return { tx: btoa(bin), sig: b58enc(s) };
}

/**
 * The SOL a card order costs, from the card's dollar value and the SOL price: the card's SOL (what the redeemer
 * gets), plus the payout's network fee to the card wallet, plus Gali's 1% to the revenue wallet.
 */
export const PAYOUT_FEE_LAMPORTS = 10_000n;
export function cardPrice(usd: number, solUsd: number): { sol: bigint; pay: bigint; fee: bigint } {
  if (!(usd > 0) || !(solUsd > 0)) throw new Error('bad price');
  const sol = BigInt(Math.ceil((usd / solUsd) * 1e9));
  return { sol, pay: sol + PAYOUT_FEE_LAMPORTS, fee: sol / 100n };
}
