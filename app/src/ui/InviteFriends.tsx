/**
 * Profile > INVITE FRIENDS: the player's invite link, what inviting pays, their friends and what each brought in,
 * and a box for a friend's code while they are still new (game/referrals.ts).
 */
import { useEffect, useState } from 'react';
import { Linking, Platform, Share, StyleSheet, TextInput, View } from 'react-native';
import { COLORS } from '../game/constants';
import { INVITE_BONUS, INVITE_CUT, INVITE_NUGS, inviteLink, useRefs } from '../game/referrals';
import { useGame } from '../game/store';
import { useName } from '../game/username';
import { INPUT, T } from './kit';
import { LANDSCAPE_APP, PHONE_APP } from './layout';
import { Pager } from './phone';
import { PixIcon } from './PixIcon';
import { TECH, TechBtn, TechPanel } from './tech';

/** local preview only (localhost): window.__refsPreview() fills the panel with sample friends */
if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)) {
  (window as unknown as { __inviteGif: (name: string, code: string) => Promise<string> }).__inviteGif = async (name, code) => {
    const { makeInviteGif } = await import('../game/inviteCard');
    const b = await makeInviteGif(name, code);
    const u = URL.createObjectURL(b);
    const i = document.createElement('img');
    i.src = u;
    i.style.cssText = 'position:fixed;left:20px;top:20px;z-index:99999;border:2px solid #fff;width:600px';
    i.id = 'invitePreview';
    document.getElementById('invitePreview')?.remove();
    document.body.appendChild(i);
    return `${Math.round(b.size / 1024)} KB`;
  };
  (window as unknown as { __refsPreview: () => void }).__refsPreview = () =>
    useRefs.setState({ code: 'HDa2MTDd', loaded: true, canEnter: true, invitedBy: null, friends: [{ name: 'Myth', mining: true, pts: 1840 }, { name: 'Ramower', mining: true, pts: 1120 }, { name: 'Xenonx', mining: false, pts: 0 }] });
}

export function InviteFriends() {
  const owner = useGame((s) => s.wallet.owner);
  const toast = useGame((s) => s.toast);
  const { code, friends, invitedBy, canEnter, loaded } = useRefs();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [making, setMaking] = useState(false);
  const card = async () => {
    if (making || !code) return;
    setMaking(true);
    try {
      const { saveInviteGif } = await import('../game/inviteCard');
      await saveInviteGif(useName.getState().name, code);
      toast('Invite card saved. Attach it to your post', 'good');
    } catch {
      toast("Couldn't make the card. Try again", 'bad');
    } finally {
      setMaking(false);
    }
  };
  useEffect(() => {
    if (owner) void useRefs.getState().refresh();
  }, [owner]);

  if (!owner) return null;
  const mining = friends.filter((f) => f.mining).length;
  const earned = friends.reduce((a, f) => a + f.pts, 0);
  const link = code ? inviteLink(code) : '';
  const text = `Mine ORE with me on Gali. Use my link and we both get ${INVITE_BONUS.toLocaleString()} points and ${INVITE_NUGS.toLocaleString()} NUGS when you mine your first round. @Gali_Game`;
  const copy = () => {
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(link).then(() => toast('Invite link copied', 'good'), () => toast(link, 'info'));
    } else void Share.share({ message: `${text}\n${link}` });
  };
  const post = () => void Linking.openURL(`https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(link)}`);
  const use = async () => {
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      const e = await useRefs.getState().enter(typed);
      if (e) setErr(e);
      else {
        setTyped('');
        toast(`Linked. Mine your first round for +${INVITE_BONUS.toLocaleString()} points and +${INVITE_NUGS.toLocaleString()} NUGS`, 'good');
      }
    } finally {
      setBusy(false);
    }
  };

  const friendRow = (f: (typeof friends)[number], i: number) => (
                <View key={`${f.name}-${i}`} style={styles.friend}>
                  <PixIcon name={f.mining ? 'pick' : 'clock'} size={14} />
                  <T style={{ flex: 1, fontSize: 13 }} numberOfLines={1}>{f.name}</T>
                  <T v="tiny" style={{ color: f.mining ? COLORS.green : TECH.dim }}>{f.mining ? `+${f.pts.toLocaleString()} PTS` : 'NOT MINING YET'}</T>
                </View>
  );
  return (
    <TechPanel title="INVITE FRIENDS" color={COLORS.green}>
      <T style={{ fontSize: 13, lineHeight: 18 }}>
        When a friend you invite mines their first round, you both get <T style={{ color: COLORS.gold, fontSize: 13 }}>{INVITE_BONUS.toLocaleString()} points + {INVITE_NUGS.toLocaleString()} NUGS</T>. After that you get {INVITE_CUT}% of the points from every round they mine. Top inviters get rewards later.
      </T>
      {!loaded ? (
        <T v="muted">Sign in to get your invite link.</T>
      ) : (
        <View style={LANDSCAPE_APP ? { flexDirection: 'row', gap: 12 } : { gap: 10 }}>
          <View style={[{ gap: 10 }, LANDSCAPE_APP && { flex: 1 }]}>
          <View style={styles.linkRow}>
            <T v="tiny" style={{ color: TECH.dim, letterSpacing: 1 }}>YOUR CODE</T>
            <T v="display" selectable style={{ fontSize: 24, lineHeight: 26, color: COLORS.green, letterSpacing: 2 }}>{code}</T>
            <T selectable numberOfLines={1} style={{ fontSize: 12, color: TECH.dim }}>{link}</T>
          </View>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <TechBtn label="COPY LINK" onPress={copy} style={{ flex: 1 }} color={COLORS.green} />
            {Platform.OS === 'web' ? <TechBtn label={making ? 'MAKING…' : 'SAVE CARD'} disabled={making} onPress={() => void card()} style={{ flex: 1 }} color={COLORS.gold} /> : null}
            <TechBtn label="POST ON X" primary onPress={post} style={{ flex: 1 }} color={COLORS.green} />
          </View>
          </View>
          <View style={[{ gap: 10 }, LANDSCAPE_APP && { flex: 1 }]}>
          <View style={styles.stats}>
            {[
              ['INVITED', String(friends.length)],
              ['MINING', String(mining)],
              ['POINTS EARNED', earned.toLocaleString()],
            ].map(([k, v]) => (
              <View key={k} style={styles.stat}>
                <T v="display" style={{ fontSize: 24, lineHeight: 26, color: COLORS.gold }}>{v}</T>
                <T v="tiny" style={{ color: TECH.dim, letterSpacing: 1 }}>{k}</T>
              </View>
            ))}
          </View>
          {friends.length ? (
            PHONE_APP ? (
              <Pager items={friends} per={canEnter ? 1 : 3} cols={1} gap={4} render={(f, i) => friendRow(f, i)} />
            ) : (
              <View style={{ gap: 4 }}>{friends.slice(0, 10).map(friendRow)}</View>
            )
          ) : null}
          {invitedBy ? <T v="tiny" style={{ color: TECH.dim }}>Invited by {invitedBy}.</T> : null}
          {canEnter ? (
            <View style={{ gap: 6 }}>
              <T v="tiny" style={{ color: TECH.dim, letterSpacing: 1 }}>GOT A FRIEND&apos;S CODE? (BEFORE YOUR FIRST ROUND)</T>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput value={typed} onChangeText={(v) => { setTyped(v); setErr(''); }} placeholder="8-letter code" placeholderTextColor={COLORS.muted} autoCapitalize="none" autoCorrect={false} maxLength={60} style={[INPUT, { flex: 1 }]} onSubmitEditing={() => void use()} />
                <TechBtn label={busy ? '…' : 'USE'} disabled={busy || !typed.trim()} onPress={() => void use()} color={COLORS.green} />
              </View>
              {err ? <T style={{ color: COLORS.red, fontSize: 12 }}>{err}</T> : null}
            </View>
          ) : null}
          </View>
        </View>
      )}
    </TechPanel>
  );
}

const styles = StyleSheet.create({
  linkRow: { gap: 4, padding: 10, borderWidth: 2, borderColor: TECH.rule, backgroundColor: 'rgba(20,241,149,0.06)' },
  stats: { flexDirection: 'row', gap: 8 },
  stat: { flex: 1, alignItems: 'center', gap: 2, paddingVertical: 8, borderWidth: 2, borderColor: TECH.rule, backgroundColor: TECH.panel },
  friend: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, paddingHorizontal: 6, backgroundColor: 'rgba(255,255,255,0.03)' },
});
