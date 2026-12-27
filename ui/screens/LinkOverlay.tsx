import { StatusBar as StatusBarStyle } from 'expo-status-bar';
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { Action, INK, MINE, MUTED, THEIRS } from '../controls';
import { useStrings } from '../i18n/useStrings';
import { PairMark } from '../PairMark';
import { isCovered, offersVisible, overlayFor, type OverlayButton } from '../shell/roomShown';
import { useShell } from '../shell/store';
import { BOTTOM_BAR, isRoomy, TOP_BAR } from './Page';

/**
 * Lies over the lobby or the match while nothing is heard from the friend. A
 * short gap only gets a note. If it lasts, the note stays where it is and grows
 * downwards, and the buttons come at the bottom.
 */
export function LinkOverlay() {
  const s = useStrings();
  const room = useShell((x) => x.view.room);
  const roundOver = useShell((x) => x.result !== null);
  const hidden = useShell((x) => offersVisible(x.view));
  const window = useWindowDimensions();
  const { back, send } = useShell.getState();
  const overlay = room && overlayFor(room, s, roundOver);
  if (room === null || overlay === null) return null;

  const covered = isCovered(room.link);
  const roomy = isRoomy(window);
  const button: Record<OverlayButton, () => void> = { retry: () => send({ type: 'retry' }), leave: back };
  const { me, series } = room;
  // In the lobby it would lie on the two phones, which have the space above them.
  const top = roomy && room.stage !== 'lobby' ? window.height * 0.2 : 72;
  return (
    // The note alone must not stop a finger that is on the Pong field, or the way out.
    <View style={[StyleSheet.absoluteFill, covered ? styles.dark : styles.dim]} pointerEvents={covered ? 'auto' : 'none'}>
      {covered ? <StatusBarStyle style="light" /> : null}
      <ScrollView contentContainerStyle={[styles.content, { paddingTop: TOP_BAR + top }]}>
        <View style={[styles.note, covered && styles.noteWide]} accessibilityLiveRegion="polite">
          <Text style={styles.title} accessibilityRole="header">
            {overlay.title}
          </Text>
          <Text style={styles.body}>{overlay.body}</Text>
          {covered && room.stage !== 'lobby' && series.wins[0] + series.wins[1] > 0 ? (
            // The proof that it is safe: the one above is hard to see through the dark.
            // Not before a round is won. 0 – 0 looks as if something was lost.
            <Text style={styles.score} accessibilityLabel={`${s.score}: ${s.scoreSpoken(series.wins[me], series.wins[1 - me]!)}`}>
              <Text style={{ color: MINE }}>{series.wins[me]}</Text> – <Text style={{ color: THEIRS }}>{series.wins[1 - me]}</Text>
            </Text>
          ) : null}
        </View>
        {covered ? (
          <>
            {roomy ? (
              <View style={styles.pair}>
                <PairMark friend="missing" onColor size={1.4} />
              </View>
            ) : null}
            <View style={styles.actions}>
              {overlay.buttons.includes('retry') ? <Action label={s.tryAgain} look="solid" color={MINE} onPress={button.retry} /> : null}
              {hidden ? (
                <>
                  <Text style={styles.hidden}>{s.notVisible}</Text>
                  <Action label={s.makeVisible} look="white" color={MINE} onPress={() => send({ type: 'make_visible' })} />
                </>
              ) : null}
              {overlay.buttons.includes('leave') ? <Action label={s.leave} look="quiet" color="#fff" onPress={button.leave} /> : null}
            </View>
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  dim: { backgroundColor: 'rgba(27, 31, 36, 0.3)' },
  dark: { backgroundColor: 'rgba(27, 31, 36, 0.82)' },
  content: { flexGrow: 1, paddingHorizontal: 24, paddingBottom: BOTTOM_BAR + 8, gap: 20 },
  // Grows to both sides and downwards, so its title does not move.
  noteWide: { width: '100%' },
  note: { alignSelf: 'center', maxWidth: 360, backgroundColor: '#fff', borderRadius: 22, paddingHorizontal: 20, paddingVertical: 16, gap: 4 },
  title: { fontSize: 22, fontWeight: '800', color: INK, textAlign: 'center' },
  body: { fontSize: 17, lineHeight: 24, color: MUTED, textAlign: 'center' },
  score: { fontSize: 48, lineHeight: 58, fontWeight: '900', color: MUTED, textAlign: 'center', fontVariant: ['tabular-nums'] },
  pair: { paddingTop: 16 },
  hidden: { fontSize: 17, lineHeight: 24, fontWeight: '700', color: '#fff', textAlign: 'center' },
  actions: { marginTop: 'auto', paddingTop: 8, gap: 12 },
});
