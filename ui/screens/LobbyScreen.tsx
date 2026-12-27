import type { ReactNode } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import type { BestOf } from '../../framework/room/series';
import { GAMES } from '../../games/registry';
import { Action, Chip, INK, MINE, MUTED, THEIRS } from '../controls';
import { useStrings } from '../i18n/useStrings';
import { PairMark } from '../PairMark';
import { friendGone, isCovered } from '../shell/roomShown';
import { useShell } from '../shell/store';
import { isRoomy, Page } from './Page';

const ROUNDS: readonly BestOf[] = [1, 3, 5];

/** The two together, and what they will play. Only the host chooses. */
export function LobbyScreen() {
  const s = useStrings();
  const room = useShell((x) => x.view.room);
  const gone = useShell((x) => friendGone(x.view));
  const nickname = useShell((x) => x.settings.nickname);
  const powerSave = useShell((x) => x.powerSave);
  const roomy = isRoomy(useWindowDimensions());
  const { back, send } = useShell.getState();
  if (room === null) return null;
  const { peer, pick, notice, link } = room;
  const host = room.me === 0;
  const friend = peer?.nickname || s.noName;
  // The friend would not hear of a choice or of Start, and the overlay says so only
  // 2 s after a drop. A guest chooses nothing, and does not count as reachable for a
  // moment at the very start: that must not look like trouble.
  const here = host ? !gone : link === 'ok';
  const state = here ? s.connected : { ok: s.holdOn, hold_on: s.holdOn, reconnecting: s.reconnecting, gave_up: s.gaveUp }[link];
  return (
    <Page
      actions={
        <>
          {host ? <Action label={s.start} look="solid" color={MINE} disabled={!here} onPress={() => send({ type: 'start' })} /> : null}
          <Action label={s.leave} look="quiet" color={INK} onPress={back} />
        </>
      }>
      <View style={styles.pair}>
        {/* The overlay has its own, and two of them are one too many. */}
        <View style={isCovered(link) && styles.unseen}>
          <PairMark friend={here ? 'here' : 'missing'} size={roomy ? 1.9 : 1} />
        </View>
        <View style={styles.names}>
          <Text style={[styles.name, { color: MINE }]} numberOfLines={2}>
            {nickname.trim() || s.you}
          </Text>
          <Text style={[styles.name, { color: THEIRS }]} numberOfLines={2}>
            {friend}
          </Text>
        </View>
        <Text style={styles.state}>{state}</Text>
      </View>

      {notice === null ? null : <Note>{s.notices[notice.kind]}</Note>}
      {powerSave ? <Note>{s.powerSaveMine}</Note> : null}
      {peer?.powerSave ? <Note>{s.powerSavePeer(friend)}</Note> : null}

      {host ? (
        <View style={[styles.picker, !here && styles.off]} pointerEvents={here ? 'auto' : 'none'}>
          <Text style={styles.question} accessibilityRole="header">
            {s.whichGame}
          </Text>
          <View style={styles.chips}>
            {GAMES.map((g) => (
              <Chip
                key={g.id}
                big
                label={s.gameNames[g.id] ?? g.name}
                selected={g.id === pick.gameId}
                onPress={() => send({ type: 'pick', gameId: g.id, bestOf: pick.bestOf })}
              />
            ))}
          </View>
          <Text style={styles.question} accessibilityRole="header">
            {s.howManyRounds}
          </Text>
          <View style={styles.chips}>
            {ROUNDS.map((n) => (
              <Chip
                key={n}
                big
                label={s.bestOf[n]}
                selected={n === pick.bestOf}
                onPress={() => send({ type: 'pick', gameId: pick.gameId, bestOf: n })}
              />
            ))}
          </View>
        </View>
      ) : (
        <View style={styles.watching} accessibilityLiveRegion="polite">
          <Text style={styles.choosing}>{s.isChoosing(friend)}</Text>
          <Text style={styles.game}>{s.gameNames[pick.gameId] ?? ''}</Text>
          <Text style={styles.rounds}>{s.bestOf[pick.bestOf]}</Text>
        </View>
      )}
    </Page>
  );
}

/** News, not an error: nobody has done anything wrong. */
function Note({ children }: { children: ReactNode }) {
  return (
    <Text style={styles.note} accessibilityLiveRegion="polite">
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  // Takes the space there is, so that the choices are near the thumb.
  pair: { flexGrow: 1, justifyContent: 'center' },
  unseen: { opacity: 0 },
  names: { flexDirection: 'row', gap: 16, marginTop: 8 },
  name: { flex: 1, fontSize: 26, lineHeight: 32, fontWeight: '900', textAlign: 'center' },
  state: { fontSize: 17, color: MUTED, textAlign: 'center', marginTop: 4 },
  note: { fontSize: 17, lineHeight: 24, color: INK, backgroundColor: '#e8ecf1', borderRadius: 16, paddingHorizontal: 16, paddingVertical: 12 },
  picker: { gap: 12 },
  off: { opacity: 0.4 },
  question: { fontSize: 20, fontWeight: '800', color: INK, marginTop: 4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  watching: { alignItems: 'center', gap: 6, paddingVertical: 12 },
  choosing: { fontSize: 19, color: MUTED, textAlign: 'center' },
  game: { fontSize: 38, lineHeight: 46, fontWeight: '900', color: INK, textAlign: 'center' },
  rounds: { fontSize: 20, fontWeight: '600', color: INK, textAlign: 'center' },
});
