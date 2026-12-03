/** The "Report a player" window, opened from chat, messages, a player's card or Profile. One host, in ui/Lobby.tsx GlobalHosts. */
import { useEffect, useState } from 'react';
import { Modal, Platform, TextInput, View } from 'react-native';
import { COLORS } from '../game/constants';
import { sendReport, signIn, useDm } from '../game/dm';
import { closeReport, hidePlayer, openReport, showEveryone, useReport, type ReportReason } from '../game/reports';
import { useGame } from '../game/store';
import { Btn, Card, Choice, INPUT, ModalCenter, Scrim, T, Window } from './kit';
import { LANDSCAPE_APP, PHONE_APP } from './layout';
import { PixIcon } from './PixIcon';
import { PixSwitch } from './PixSwitch';

const REASONS: { k: ReportReason; label: string }[] = [
  { k: 'abuse', label: 'Abuse or hate' },
  { k: 'scam', label: 'Scam or spam' },
  { k: 'cheat', label: 'Cheating' },
  { k: 'name', label: 'Bad name or logo' },
  { k: 'other', label: 'Something else' },
];

export function ReportHost() {
  const target = useReport((s) => s.target);
  const pass = useDm((s) => s.pass);
  const owner = useGame((s) => s.wallet.owner);
  const [who, setWho] = useState('');
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [block, setBlock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    setWho('');
    setReason(null);
    setNote('');
    setBlock(true);
    setBusy(false);
    setErr('');
  }, [target]);
  if (!target) return null;
  const canBlock = Boolean(target.id || target.wallet);
  const go = async () => {
    if (busy) return;
    const name = target.name || who.trim();
    if (!name) return setErr('Type the player or clan name.');
    if (!reason) return setErr('Pick a reason.');
    setErr('');
    setBusy(true);
    try {
      if (!pass) await signIn();
      await sendReport({ ...target, name, reason, note: note.trim(), block: block && canBlock });
      if (block && target.id) hidePlayer(target.id);
      if (block && !target.id && target.wallet) hidePlayer(`${target.wallet.slice(0, 8)}0000`);
      useGame.getState().toast(block && canBlock ? 'Report sent. This player is blocked.' : 'Report sent. The team will look at it.', 'good');
      closeReport();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not send. Try again.');
      setBusy(false);
    }
  };
  return (
    <Modal transparent visible animationType="fade" onRequestClose={closeReport}>
      <Scrim onPress={closeReport}>
        <ModalCenter>
          <Window title="REPORT" sub={target.name || 'A player or a clan'} onClose={closeReport} width={480}>
            {target.name ? null : (
              <TextInput value={who} onChangeText={setWho} maxLength={32} placeholder="Player or clan name" placeholderTextColor={COLORS.muted} autoCapitalize="none" autoCorrect={false} style={INPUT} />
            )}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {REASONS.map((r) => (
                <View key={r.k} style={{ width: LANDSCAPE_APP ? '31%' : '48%', flexGrow: 1 }}>
                  <Choice label={r.label} on={reason === r.k} onPress={() => setReason(r.k)} />
                </View>
              ))}
            </View>
            <TextInput value={note} onChangeText={setNote} maxLength={300} placeholder="What happened? (optional)" placeholderTextColor={COLORS.muted} style={INPUT} />
            {canBlock ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <T style={{ flex: 1 }}>Block too: hide their chat and stop their messages</T>
                <PixSwitch value={block} onChange={setBlock} label="Block this player too" />
              </View>
            ) : null}
            {err ? <T style={{ color: COLORS.red }}>{err}</T> : null}
            {owner ? (
              <Btn kind="gold" label={busy ? 'SENDING' : pass ? 'SEND REPORT' : 'SIGN IN AND SEND'} disabled={busy} onPress={() => void go()} />
            ) : (
              <T v="muted">Connect a wallet to send a report, or write to hello@gali.lol.</T>
            )}
          </Window>
        </ModalCenter>
      </Scrim>
    </Modal>
  );
}

/** Profile: report anyone by name, and show hidden players again. */
export function ReportPlayerRow() {
  const n = useReport((s) => s.hidden.length);
  return (
    <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <T style={{ flex: 1 }}>Report a player or clan</T>
      {PHONE_APP || Platform.OS !== 'web' ? null : <PixIcon name="users" size={22} />}
      {n ? <Btn small kind="ghost" label={`Unhide ${n}`} onPress={showEveryone} /> : null}
      <Btn small label="Report" onPress={() => openReport({ place: 'other', name: '' })} />
    </Card>
  );
}
