import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { Action, INK, MINE, MUTED, THEIRS } from '../controls';
import { useStrings } from '../i18n/useStrings';
import type { Strings } from '../i18n/strings';
import { PairMark } from '../PairMark';
import { useShell, type Primer } from '../shell/store';
import { isRoomy, Page } from './Page';

function textOf({ primer, step }: Primer, s: Strings) {
  // Android's own answer to being visible is not final, so there is only one step.
  return primer === 'visible' ? s.primers.visible.explain : s.primers[primer][step];
}

/** Why Android is about to ask, before it does. */
export function PrimerScreen({ primer }: { primer: Primer }) {
  const s = useStrings();
  const roomy = isRoomy(useWindowDimensions());
  const { primerButton, back } = useShell.getState();
  const { title, body, button } = textOf(primer, s);
  return (
    <Page
      actions={
        <>
          <Action label={button} look="solid" color={primer.goal === 'host' ? MINE : THEIRS} onPress={primerButton} />
          <Action label={s.back} look="quiet" color={INK} onPress={back} />
        </>
      }>
      <View style={styles.middle}>{roomy ? <PairMark friend="missing" size={2} /> : null}</View>
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      <Text style={styles.body}>{body}</Text>
    </Page>
  );
}

const styles = StyleSheet.create({
  middle: { flexGrow: 1, justifyContent: 'center' },
  title: { fontSize: 32, lineHeight: 38, fontWeight: '900', color: INK },
  body: { fontSize: 19, lineHeight: 28, color: MUTED },
});
