import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { formatQr } from '../../protocol/joinTicket';
import { Action, MINE } from '../controls';
import { useStrings } from '../i18n/useStrings';
import { PairMark } from '../PairMark';
import { QrCode } from '../QrCode';
import { useShell } from '../shell/store';
import { DISPLAY_MAX_SCALE, Page } from './Page';

/** Blue all over: it is this player's game. */
export function HostScreen() {
  const s = useStrings();
  const { ticket, visible, problem } = useShell((x) => x.view);
  const { send, back } = useShell.getState();
  const { width, height } = useWindowDimensions();
  const hidden = ticket !== null && visible === 'no';
  // A problem brings its own buttons, and there is no game to show any more.
  if (problem !== null) return <Page color={MINE} actions={null} />;
  return (
    <Page
      color={MINE}
      actions={
        <>
          {hidden ? (
            <>
              <Text style={styles.warning} accessibilityLiveRegion="polite">
                {s.notVisible}
              </Text>
              <Action label={s.makeVisible} look="white" color={MINE} onPress={() => send({ type: 'make_visible' })} />
            </>
          ) : null}
          <Action label={s.cancel} look="quiet" color="#fff" onPress={back} />
        </>
      }>
      {ticket === null ? null : (
        <>
          {/* Spelled out, or a screen reader tries to say it as a word. */}
          <View accessible accessibilityLabel={`${s.gameCode}: ${ticket.code.split('').join(' ')}`}>
            <Text style={styles.label}>{s.gameCode}</Text>
            <Text style={styles.code} maxFontSizeMultiplier={DISPLAY_MAX_SCALE} numberOfLines={1} adjustsFontSizeToFit>
              {ticket.code}
            </Text>
          </View>
          <QrCode text={formatQr(ticket)} width={Math.min(width - 48, Math.max(240, height * 0.36))} label={s.qrHint} />
          <Text style={styles.hint}>{s.qrHint}</Text>
          {hidden ? null : (
            <View style={styles.waiting}>
              <PairMark friend="missing" onColor />
              <Text style={styles.waitingText}>{s.waitingForFriend}</Text>
            </View>
          )}
        </>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 18, fontWeight: '600', color: '#fff', textAlign: 'center' },
  code: { fontSize: 84, lineHeight: 96, fontWeight: '900', letterSpacing: 6, color: '#fff', textAlign: 'center' },
  hint: { fontSize: 17, lineHeight: 24, color: '#fff', textAlign: 'center' },
  waiting: { alignItems: 'center', gap: 4 },
  waitingText: { fontSize: 18, fontWeight: '700', color: '#fff', textAlign: 'center' },
  warning: { fontSize: 17, lineHeight: 24, fontWeight: '700', color: '#fff', textAlign: 'center' },
});
