/**
 * Web stand-in for the Android email wallet (chain/nativeEmail.native.tsx). The web signs in with email through
 * its own Privy bridge (chain/webWallet.ts), so here everything is off and EmailHost passes the app through.
 */
import type { ReactNode } from 'react';
import type { PublicKey, Transaction } from '@solana/web3.js';

export const nativeEmailOn = () => false;
export function EmailHost({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
const off = () => Promise.reject(new Error('Email sign-in on this screen uses the web wallet.'));
export const nativeEmailConnect = (): Promise<PublicKey> => off();
export const nativeEmailOwner = (): Promise<PublicKey> => off();
export const nativeEmailSignRaw = (_raw: Uint8Array): Promise<Uint8Array> => off();
export const nativeEmailSignTx = (_tx: Transaction): Promise<Transaction> => off();
export const nativeEmailSignMessage = (_msg: Uint8Array): Promise<Uint8Array> => off();
export const nativeEmailLogout = async () => undefined;
