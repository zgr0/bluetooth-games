import { StyleSheet, Text, View } from 'react-native';

import { INK, LINE } from '../controls';
import { useStrings } from '../i18n/useStrings';
import { isCovered } from '../shell/roomShown';
import { useShell } from '../shell/store';
import { Tap } from '../Tap';
import { ChooseGameScreen } from './ChooseGameScreen';
import { LinkOverlay } from './LinkOverlay';
import { MatchScreen } from './MatchScreen';
import { CORNER_W, TOP_BAR } from './Page';

/** Everything with the friend: the lobby or the match, and over either what the link has to say. */
export function RoomScreen({ screen }: { screen: 'lobby' | 'match' }) {
  const covered = useShell((x) => isCovered(x.view.room?.link ?? 'ok'));
  const simulated = useShell((x) => x.view.simulated);
  return (
    <View style={styles.all}>
      {/* It stays mounted under the overlay, but a screen reader must not wander into it.
          Not collapsable, or there is a real view for it only while that is so: each
          change would move the Pong field, which then goes blank for a moment. */}
      <View style={styles.all} collapsable={false} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>
        {screen === 'lobby' ? <ChooseGameScreen /> : <MatchScreen />}
      </View>
      <LinkOverlay />
      {simulated ? <SimulatedPhone /> : null}
    </View>
  );
}

/** Says that the friend is not real, and takes the link away or gives it back. Over the overlay, or there would be no way to end that. */
function SimulatedPhone() {
  const s = useStrings();
  const cut = useShell((x) => x.linkCut);
  return (
    <Tap
      onPress={useShell.getState().cutLink}
      style={[styles.simulated, cut && styles.cut]}
      accessibilityRole="button"
      accessibilityLabel={`${s.simulatedPhone}. ${s.cutLink}`}
      accessibilityState={{ selected: cut }}>
      <Text style={[styles.badge, cut && styles.onCut]} maxFontSizeMultiplier={1} numberOfLines={1}>
        {s.simulatedPhone}
      </Text>
      <Text style={[styles.cutText, cut && styles.onCut]} maxFontSizeMultiplier={1} numberOfLines={1}>
        {s.cutLink}
      </Text>
    </Tap>
  );
}

const styles = StyleSheet.create({
  all: { flex: 1 },
  simulated: {
    position: 'absolute', top: TOP_BAR + 4, right: 6, width: CORNER_W, height: 48, borderRadius: 12, borderWidth: 1, borderColor: LINE,
    backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center',
  },
  cut: { backgroundColor: INK, borderColor: '#fff' },
  badge: { fontSize: 10.5, color: INK },
  cutText: { fontSize: 12.5, fontWeight: '700', color: INK },
  onCut: { color: '#fff' },
});
