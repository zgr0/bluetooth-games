import { StyleSheet, Text, View } from 'react-native';

import { Action, INK, MINE, MUTED } from '../controls';
import { useStrings } from '../i18n/useStrings';
import { describeJoinFailure } from '../lobbyMessages';
import { canRetry, useShell } from '../shell/store';

/** Why the player is not where they wanted to be, on whichever screen that is. Nothing if all is well. */
export function ProblemCard() {
  const s = useStrings();
  const problem = useShell((x) => x.view.problem);
  // On these two, dismissing it also goes back a step.
  const goesBack = useShell((x) => x.route === 'host' || x.route === 'join');
  const atHome = useShell((x) => x.route === 'home');
  const { retry, dismiss } = useShell.getState();
  if (problem === null) return null;
  const { title, body } = describeJoinFailure(problem, s);
  // At home the game is over, and the buttons to start another are right there.
  const again = !atHome && canRetry(problem);
  return (
    <View style={styles.card} accessibilityLiveRegion="assertive">
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      <Text style={styles.body}>{body}</Text>
      {again ? <Action label={s.tryAgain} look="solid" color={MINE} onPress={retry} /> : null}
      <Action label={goesBack ? s.back : s.ok} look={again ? 'quiet' : 'solid'} color={again ? INK : MINE} onPress={dismiss} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#fff', borderRadius: 22, padding: 20, gap: 10, borderWidth: 3, borderColor: INK },
  title: { fontSize: 24, fontWeight: '800', color: INK },
  body: { fontSize: 17, lineHeight: 24, color: MUTED, marginBottom: 6 },
});
