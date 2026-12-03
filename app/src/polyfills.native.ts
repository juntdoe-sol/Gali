// Android/iOS: must load before @solana/web3.js / anchor (Metro picks this file over polyfills.ts on native).
// Privy's polyfills (email sign-in, chain/nativeEmail.native.tsx) go first: they only fill what is missing.
import '@privy-io/expo/polyfills';
import 'react-native-get-random-values';
import 'text-encoding-polyfill';
import { Buffer } from 'buffer';

const g = globalThis as unknown as { Buffer?: typeof Buffer; process?: { env: Record<string, string> } };
if (!g.Buffer) g.Buffer = Buffer;
if (!g.process) g.process = { env: {} };
