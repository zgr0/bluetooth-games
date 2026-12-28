import { useLayoutEffect, useRef, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { Action, INK, THEIRS } from '../controls';
import { useStrings } from '../i18n/useStrings';
import { nameShown } from '../nameShown';
import { PairMark } from '../PairMark';
import { rowsAfter, rowTapCounts, type Row } from '../rowMoves';
import type { ShellView } from '../shell/shellTypes';
import { useShell } from '../shell/store';
import { Tap } from '../Tap';
import { Page } from './Page';

/** Pink all over: it is the friend's game. First the list, then the search for the phone behind it. */
export function JoinScreen() {
  const s = useStrings();
  const { problem, hosts } = useShell((x) => x.view);
  const searching = useShell((x) => x.attempt !== null);
  const { back, scanQr } = useShell.getState();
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
      // However many games there are, the QR code is the way past them.
      pinned
      actions={
        <>
          <Action label={s.scanQr} look="white" color={THEIRS} onPress={scanQr} />
          <Action label={s.back} look="quiet" color="#fff" onPress={back} />
        </>
      }>
      {hosts.length === 0 ? <Looking title={s.noGamesYet} body={s.noGamesYetBody} /> : <Games hosts={hosts} />}
    </Page>
  );
}

type Hosts = ShellView['hosts'];

/** Large text may still grow a bit, but the code must leave room for the name. */
const MAX_SCALE = 1.3;
const GAP = 16;

const keyOf = ({ ticket }: Hosts[number]) => `${ticket.code}${ticket.nameHash}`;

/**
 * From the top down, so that a new game moves none of those above it. All rows are
 * equally high, whatever name a stranger sends, and the list keeps the height it
 * once had: if it shrank, the page would scroll by itself, and all rows with it.
 */
function Games({ hosts }: { hosts: Hosts }) {
  const s = useStrings();
  const { joinGame } = useShell.getState();
  const height = 32 + 64 * Math.min(useWindowDimensions().fontScale, MAX_SCALE);
  const [most, setMost] = useState(hosts.length);
  if (hosts.length > most) setMost(hosts.length);
  const rows = useRef<readonly Row[]>([]);
  // Once they are there, as in App.
  useLayoutEffect(() => {
    rows.current = rowsAfter(rows.current, hosts.map(keyOf), performance.now());
  }, [hosts]);
  return (
    <>
      <Text style={styles.title} accessibilityRole="header">
        {s.gamesNearby}
      </Text>
      <View style={[styles.games, { minHeight: most * (height + GAP) - GAP }]}>
        {hosts.map((h) => {
          const { code } = h.ticket;
          const name = nameShown(h.nickname) || s.noName;
          return (
            <Tap
              key={keyOf(h)}
              style={({ pressed }) => [styles.game, { height }, pressed && styles.pressed]}
              onPress={() => joinGame(h.ticket)}
              counts={(down) => rowTapCounts(rows.current, keyOf(h), down)}
              accessibilityRole="button"
              accessibilityLabel={`${name}, ${s.gameCode}: ${code.split('').join(' ')}`}>
              <Text style={styles.name} maxFontSizeMultiplier={MAX_SCALE} numberOfLines={2}>
                {name}
              </Text>
              <Text style={styles.code} maxFontSizeMultiplier={MAX_SCALE} numberOfLines={1}>
                {code}
              </Text>
            </Tap>
          );
        })}
      </View>
      {/* The search goes on. */}
      <View style={styles.middle}>
        <PairMark friend="missing" onColor />
      </View>
    </>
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
  games: { gap: GAP },
  game: {
    borderRadius: 22, backgroundColor: '#fff', paddingHorizontal: 20, overflow: 'hidden',
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', columnGap: 16,
  },
  name: { flexShrink: 1, fontSize: 24, fontWeight: '800', color: INK },
  code: { fontSize: 28, fontWeight: '900', letterSpacing: 2, color: THEIRS },
  pressed: { opacity: 0.75, transform: [{ scale: 0.98 }] },
});
