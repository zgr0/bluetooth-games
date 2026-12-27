import { StyleSheet, Text } from 'react-native';

import { Action, INK, MUTED } from '../controls';
import { useStrings } from '../i18n/useStrings';
import { PairMark } from '../PairMark';
import { useShell } from '../shell/store';
import { Page } from './Page';

/** Stands in for the lobby and the match until they have screens of their own. */
export function RoomPlaceholder() {
  const s = useStrings();
  const name = useShell((x) => x.view.room?.peer?.nickname);
  const link = useShell((x) => x.view.room?.link);
  const state = { ok: s.connected, hold_on: s.holdOn, reconnecting: s.reconnecting, gave_up: s.gaveUp }[link ?? 'ok'];
  return (
    <Page actions={<Action label={s.leave} look="quiet" color={INK} onPress={useShell.getState().back} />}>
      <PairMark friend="here" />
      <Text style={styles.name} accessibilityRole="header">
        {name || s.noName}
      </Text>
      <Text style={styles.state} accessibilityLiveRegion="polite">
        {state}
      </Text>
    </Page>
  );
}

const styles = StyleSheet.create({
  name: { fontSize: 32, fontWeight: '900', color: INK, textAlign: 'center' },
  state: { fontSize: 19, color: MUTED, textAlign: 'center' },
});
