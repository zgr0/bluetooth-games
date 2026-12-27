import { StyleSheet, Text, View } from 'react-native';

import { Action, INK, THEIRS } from '../controls';
import { useStrings } from '../i18n/useStrings';
import { PairMark } from '../PairMark';
import { useShell } from '../shell/store';
import { Tap } from '../Tap';
import { Page } from './Page';

/** Pink all over: it is the friend's game. First the list, then the search for the phone behind it. */
export function JoinScreen() {
  const s = useStrings();
  const { problem, hosts } = useShell((x) => x.view);
  const searching = useShell((x) => x.attempt !== null);
  const { back, joinGame, scanQr } = useShell.getState();
  // A problem brings its own buttons.
  if (problem !== null) return <Page color={THEIRS} actions={null} />;
  if (searching) {
    return (
      <Page color={THEIRS} actions={<Action label={s.cancel} look="white" color={THEIRS} onPress={back} />}>
        <Looking title={s.searching} body={s.searchingBody} />
      </Page>
    );
  }
  return (
    <Page
      color={THEIRS}
      actions={
        <>
          <Action label={s.scanQr} look="white" color={THEIRS} onPress={scanQr} />
          <Action label={s.back} look="quiet" color="#fff" onPress={back} />
        </>
      }>
      {hosts.length === 0 ? (
        <Looking title={s.noGamesYet} body={s.noGamesYetBody} />
      ) : (
        <>
          {/* The search goes on. This also moves the games down to the thumb. */}
          <View style={styles.middle}>
            <PairMark friend="missing" onColor />
          </View>
          <Text style={styles.title} accessibilityRole="header">
            {s.gamesNearby}
          </Text>
          {hosts.map(({ ticket, nickname }) => (
            <Tap
              key={`${ticket.code}${ticket.nameHash}`}
              style={({ pressed }) => [styles.game, pressed && styles.pressed]}
              onPress={() => joinGame(ticket)}
              accessibilityRole="button"
              accessibilityLabel={`${nickname || s.noName}, ${s.gameCode}: ${ticket.code.split('').join(' ')}`}>
              <Text style={styles.name}>{nickname || s.noName}</Text>
              <Text style={styles.code}>{ticket.code}</Text>
            </Tap>
          ))}
        </>
      )}
    </Page>
  );
}

function Looking({ title, body }: { title: string; body: string }) {
  return (
    <View style={styles.looking} accessibilityLiveRegion="polite">
      <PairMark friend="missing" onColor />
      <Text style={[styles.title, styles.centred]} accessibilityRole="header">
        {title}
      </Text>
      <Text style={styles.body}>{body}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 30, lineHeight: 36, fontWeight: '900', color: '#fff' },
  centred: { textAlign: 'center' },
  body: { fontSize: 19, lineHeight: 28, color: '#fff', textAlign: 'center' },
  middle: { flexGrow: 1, justifyContent: 'center' },
  looking: { flexGrow: 1, justifyContent: 'center', gap: 16 },
  game: {
    minHeight: 84, borderRadius: 22, backgroundColor: '#fff', paddingHorizontal: 20, paddingVertical: 14,
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', justifyContent: 'space-between', columnGap: 16,
  },
  name: { flexShrink: 1, fontSize: 24, fontWeight: '800', color: INK },
  code: { fontSize: 28, fontWeight: '900', letterSpacing: 2, color: THEIRS },
  pressed: { opacity: 0.75, transform: [{ scale: 0.98 }] },
});
