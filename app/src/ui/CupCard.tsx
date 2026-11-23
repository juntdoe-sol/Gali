import { useEffect, useState } from 'react';
import { Linking, StyleSheet, TextInput, View } from 'react-native';
import { COLORS } from '../game/constants';
import { CUP_PAGE, roundName, useCup } from '../game/cup';
import { Btn, INPUT, T } from './kit';

const when = (iso: string | null) =>
  iso ? `${new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC` : 'Date coming soon';

/** The Gali Tester Cup in the Fight Club menu: sign up, then play your bracket match in its own room. */
export function CupCard({ onPlay, signedIn }: { onPlay: (room: string) => void; signedIn: boolean }) {
  const { cup, busy, error, load, join, leave } = useCup();
  const [x, setX] = useState('');
  useEffect(() => {
    if (!signedIn) return;
    void load();
    const id = setInterval(() => void load(), 20_000);
    return () => clearInterval(id);
  }, [signedIn, load]);
  if (!cup) return null;
  const m = cup.match;
  const left = Math.max(0, cup.size - cup.count);
  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <T v="display" style={{ fontSize: 20, color: COLORS.gold }}>
          {cup.title.toUpperCase()}
        </T>
        <T v="label" style={{ color: COLORS.teal, fontSize: 10 }}>
          {cup.status === 'signup' ? `${cup.count}/${cup.size} IN` : cup.status === 'live' ? 'LIVE' : 'FINISHED'}
        </T>
      </View>
      <T v="muted" style={{ fontSize: 12 }}>
        {cup.size}-player knockout · {when(cup.starts_at)}
        {cup.prize ? ` · Winner gets the ${cup.prize}` : ''}
      </T>

      {!signedIn ? (
        <T v="muted" style={{ fontSize: 12, color: COLORS.text }}>Connect your wallet to sign up.</T>
      ) : cup.status === 'signup' && !cup.joined ? (
        <>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <TextInput
              value={x}
              onChangeText={(t) => setX(t.replace(/[^A-Za-z0-9_@]/g, '').slice(0, 16))}
              placeholder="@yourXhandle"
              placeholderTextColor={COLORS.muted}
              autoCapitalize="none"
              autoCorrect={false}
              style={[INPUT, { flex: 1 }]}
            />
            <Btn kind="gold" label={busy ? '…' : 'JOIN'} disabled={busy || x.replace('@', '').length < 1} onPress={() => void join(x)} />
          </View>
          <T v="muted" style={{ fontSize: 11 }}>
            {left > 0 ? `${left} ${left === 1 ? 'spot' : 'spots'} left. ` : 'Full: you join as an alternate. '}Your X handle shows on the bracket and stream.
          </T>
        </>
      ) : cup.status === 'signup' ? (
        <>
          <T style={{ fontSize: 13, color: COLORS.green }}>
            You&apos;re in as @{cup.x}
            {cup.place && cup.place > cup.size ? ` (alternate #${cup.place - cup.size})` : ''}. The bracket is drawn when sign-ups close.
          </T>
          <Btn kind="plain" label="DROP OUT" disabled={busy} onPress={() => void leave()} />
        </>
      ) : cup.champion ? (
        <T style={{ fontSize: 14, color: COLORS.gold }}>You won the cup. The belt is yours, champ.</T>
      ) : m ? (
        <>
          <T style={{ fontSize: 13, color: COLORS.text }}>
            {roundName(m.round, m.rounds)} · {m.need > 1 ? `best of 3 (${m.me}–${m.them})` : 'one fight'}
          </T>
          {m.ready && m.opponent ? (
            <>
              <T style={{ fontSize: 13, color: COLORS.teal }}>
                vs {m.opponent.name} (@{m.opponent.x}). Meet in room {m.room}: the result counts by itself.
              </T>
              <Btn kind="gold" label={`PLAY CUP MATCH · ROOM ${m.room}`} onPress={() => onPlay(m.room)} />
            </>
          ) : (
            <T v="muted" style={{ fontSize: 12 }}>Waiting for your next opponent to win their match.</T>
          )}
        </>
      ) : cup.joined && cup.out ? (
        <T v="muted" style={{ fontSize: 12 }}>You&apos;re out of this cup. Watch the rest on the bracket.</T>
      ) : cup.status === 'live' ? (
        <T v="muted" style={{ fontSize: 12 }}>Sign-ups are closed. The cup is being played now.</T>
      ) : null}

      {error ? <T style={{ fontSize: 12, color: COLORS.red }}>{error}</T> : null}
      <Btn kind="plain" label="SEE THE BRACKET · GALI.LOL/EVENT" onPress={() => void Linking.openURL(CUP_PAGE)} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: 8, padding: 12, borderWidth: 2, borderColor: COLORS.gold, backgroundColor: 'rgba(40,28,6,0.55)' },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
});
