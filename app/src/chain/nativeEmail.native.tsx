/**
 * Sign in with email on Android: a Privy wallet made for the player, no wallet app needed. The web build has its own
 * Privy bridge (email-login/, chain/webWallet.ts); this file is the phone's, on Privy's native Expo SDK.
 *
 * <EmailHost> wraps the app in Privy's provider and keeps its hooks in a module-level bridge, so chain/client.ts can
 * sign with the email wallet the same way it signs with a wallet app. The login itself is a small email + code
 * window (below); a Solana wallet is made for the player on their first sign-in.
 */
import { PrivyProvider, useEmbeddedSolanaWallet, useLoginWithEmail, usePrivy } from '@privy-io/expo';
import { PublicKey, Transaction } from '@solana/web3.js';
import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Modal, TextInput, View } from 'react-native';
import { create } from 'zustand';
import { COLORS } from '../game/constants';
import { Btn, INPUT, Scrim, T, Window } from '../ui/kit';

const APP_ID = process.env.EXPO_PUBLIC_PRIVY_APP_ID ?? '';
const CLIENT_ID = process.env.EXPO_PUBLIC_PRIVY_CLIENT_ID ?? '';
/** Email sign-in is on in this build (both Privy ids are set). */
export const nativeEmailOn = () => Boolean(APP_ID && CLIENT_ID);

type Provider = { request: (r: { method: string; params: Record<string, unknown> }) => Promise<Record<string, unknown>> };
type Wallet = { address: string; getProvider: () => Promise<Provider> };
/** what the hooks hold right now, refreshed on every render of the bridge */
let api: {
  ready: boolean;
  user: unknown;
  wallets: Wallet[];
  status: string;
  create: (() => Promise<unknown>) | null;
  sendCode: (o: { email: string }) => Promise<unknown>;
  loginWithCode: (o: { code: string; email: string }) => Promise<unknown>;
  logout: () => Promise<void>;
} | null = null;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(get: () => T | null | undefined, ms: number): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) return null;
    await wait(150);
  }
}

/** the login window's state: open while a sign-in is waiting on it */
const useLogin = create<{ open: boolean; done: ((ok: boolean) => void) | null }>(() => ({ open: false, done: null }));

function Bridge() {
  const { isReady, user, logout } = usePrivy();
  const sol = useEmbeddedSolanaWallet() as unknown as { wallets?: Wallet[]; status?: string; create?: () => Promise<unknown> };
  const { sendCode, loginWithCode } = useLoginWithEmail();
  api = {
    ready: isReady,
    user,
    wallets: sol.wallets ?? [],
    status: sol.status ?? '',
    create: sol.create ?? null,
    sendCode: sendCode as (o: { email: string }) => Promise<unknown>,
    loginWithCode: loginWithCode as (o: { code: string; email: string }) => Promise<unknown>,
    logout,
  };
  return null;
}

/** The app inside Privy's provider, with the bridge and the login window. */
export function EmailHost({ children }: { children: ReactNode }) {
  if (!nativeEmailOn()) return <>{children}</>;
  return (
    <PrivyProvider appId={APP_ID} clientId={CLIENT_ID} config={{ embeddedWallets: { solana: { createOnLogin: 'users-without-wallets' } } } as never}>
      <Bridge />
      {children}
      <EmailLogin />
    </PrivyProvider>
  );
}

/** The player's email wallet, made now if they have none yet (the automatic one does not always fire). */
async function walletNow(): Promise<Wallet> {
  const a = await until(() => (api?.ready ? api : null), 15_000);
  if (!a?.user) throw new Error('Sign in with email first.');
  let w = await until(() => api?.wallets[0] ?? null, 4_000);
  if (!w && api?.create && api.status !== 'creating') {
    await api.create().catch(() => undefined);
    w = await until(() => api?.wallets[0] ?? null, 20_000);
  }
  if (!w) throw new Error('Your email wallet is not ready yet. Try again in a moment.');
  return w;
}

/** Sign in with email (the window asks for the email and the code) and hand back the wallet. */
export async function nativeEmailConnect(): Promise<PublicKey> {
  if (!nativeEmailOn()) throw new Error('Email sign-in is not on in this build.');
  await until(() => (api?.ready ? api : null), 15_000);
  if (!api?.user) {
    const ok = await new Promise<boolean>((done) => useLogin.setState({ open: true, done }));
    if (!ok) throw new Error('Sign-in cancelled.');
  }
  return new PublicKey((await walletNow()).address);
}

/** The signed-in email wallet's address (no window). */
export async function nativeEmailOwner(): Promise<PublicKey> {
  return new PublicKey((await walletNow()).address);
}

/** Sign a transaction with the email wallet. Privy signs the serialized bytes; the message must come back the same. */
export async function nativeEmailSignTx(tx: Transaction): Promise<Transaction> {
  const w = await walletNow();
  const provider = await w.getProvider();
  const raw = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  const res = await provider.request({ method: 'signTransaction', params: { transaction: new Uint8Array(raw) } });
  const out = res.signedTransaction as Uint8Array | string | Transaction;
  if (out instanceof Uint8Array) return Transaction.from(Buffer.from(out));
  if (typeof out === 'string') return Transaction.from(Buffer.from(out, 'base64'));
  return out as Transaction;
}

/** The same for a newer-format (v0) transaction, as bytes in and bytes out. */
export async function nativeEmailSignRaw(raw: Uint8Array): Promise<Uint8Array> {
  const provider = await (await walletNow()).getProvider();
  const out = (await provider.request({ method: 'signTransaction', params: { transaction: raw } })).signedTransaction;
  if (out instanceof Uint8Array) return out;
  if (typeof out === 'string') return new Uint8Array(Buffer.from(out, 'base64'));
  throw new Error('The email wallet did not sign. Try again.');
}

/** Sign bytes with the email wallet. Returns the 64-byte signature (tried as base64 first, then as text). */
export async function nativeEmailSignMessage(msg: Uint8Array): Promise<Uint8Array> {
  const w = await walletNow();
  const provider = await w.getProvider();
  const decode = (sig: string) => {
    try {
      const b = Buffer.from(sig, 'base64');
      if (b.length === 64) return new Uint8Array(b);
    } catch {
      /* not base64 */
    }
    return null;
  };
  const first = await provider.request({ method: 'signMessage', params: { message: Buffer.from(msg).toString('base64') } });
  const sig = typeof first.signature === 'string' ? decode(first.signature) : first.signature instanceof Uint8Array ? first.signature : null;
  if (!sig) throw new Error('The email wallet did not sign. Try again.');
  return sig;
}

export async function nativeEmailLogout() {
  await api?.logout().catch(() => undefined);
}

/* ---------------- the login window ---------------- */
function EmailLogin() {
  const open = useLogin((s) => s.open);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (open) {
      setStep('email');
      setCode('');
      setErr('');
    }
  }, [open]);
  const close = (ok: boolean) => {
    useLogin.getState().done?.(ok);
    useLogin.setState({ open: false, done: null });
  };
  const send = async () => {
    const e = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return setErr('That email does not look right.');
    setBusy(true);
    setErr('');
    try {
      await api!.sendCode({ email: e });
      setStep('code');
    } catch (x) {
      setErr((x as Error)?.message || 'Could not send the code. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const verify = async () => {
    if (!/^\d{6}$/.test(code.trim())) return setErr('Enter the 6-digit code from the email.');
    setBusy(true);
    setErr('');
    try {
      await api!.loginWithCode({ code: code.trim(), email: email.trim() });
      close(true);
    } catch (x) {
      setErr((x as Error)?.message || 'That code did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };
  if (!open) return null;
  return (
    <Modal transparent visible animationType="fade" onRequestClose={() => close(false)}>
      <Scrim onPress={() => close(false)}>
        <Window title="SIGN IN WITH EMAIL" sub={step === 'email' ? 'No wallet app? We make you one.' : `We sent a code to ${email.trim()}. Check spam too.`} onClose={() => close(false)} width={400} tight>
          <View style={{ gap: 10 }}>
            {step === 'email' ? (
              <TextInput value={email} onChangeText={setEmail} placeholder="you@email.com" placeholderTextColor={COLORS.muted} autoCapitalize="none" autoComplete="email" keyboardType="email-address" autoFocus style={INPUT} onSubmitEditing={() => void send()} />
            ) : (
              <TextInput value={code} onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))} placeholder="123456" placeholderTextColor={COLORS.muted} keyboardType="number-pad" autoFocus style={INPUT} onSubmitEditing={() => void verify()} />
            )}
            {err ? <T style={{ color: COLORS.red, fontSize: 13 }}>{err}</T> : null}
            {busy ? <ActivityIndicator color={COLORS.gold} /> : <Btn kind="gold" label={step === 'email' ? 'SEND CODE' : 'SIGN IN'} onPress={() => void (step === 'email' ? send() : verify())} />}
            {step === 'code' && !busy ? (
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Btn small kind="plain" label="SEND AGAIN" onPress={() => void send()} style={{ flex: 1 }} />
                <Btn small kind="plain" label="OTHER EMAIL" onPress={() => setStep('email')} style={{ flex: 1 }} />
              </View>
            ) : null}
          </View>
        </Window>
      </Scrim>
    </Modal>
  );
}
