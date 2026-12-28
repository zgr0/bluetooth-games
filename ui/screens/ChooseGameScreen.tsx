import type { ReactNode } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import type { BestOf } from '../../framework/room/series';
import { GAMES } from '../../games/registry';
import { Action, Chip, INK, LINE, MINE, MUTED, THEIRS } from '../controls';
import { GameMark } from '../games/GameMark';
import type { Strings } from '../i18n/strings';
import { useStrings } from '../i18n/useStrings';
import { nameShown } from '../nameShown';
import { friendHere } from '../shell/roomShown';
import { useShell } from '../shell/store';
import { Tap } from '../Tap';
import { CORNER_W, Page } from './Page';

const ROUNDS: readonly BestOf[] = [1, 3, 5];

/** Between matches: each player chooses a game, and once it is the same one its match starts. Only the host sets the rounds. */
export function ChooseGameScreen() {
  const s = useStrings();
  const room = useShell((x) => x.view.room);
  // The friend would not hear of a choice, and the overlay says so only 2 s after a drop.
  const here = useShell((x) => friendHere(x.view, x.met));
  const powerSave = useShell((x) => x.powerSave);
  const { fontScale } = useWindowDimensions();
  const { back, send } = useShell.getState();
  if (room === null) return null;
  const { peer, pick, notice, link } = room;
  const host = room.me === 0;
  const friend = nameShown(peer?.nickname ?? '') || s.noName;
  const state = here ? s.connectedTo(friend) : { ok: s.holdOn, hold_on: s.holdOn, reconnecting: s.reconnecting, gave_up: s.gaveUp }[link];
  return (
    <Page pinned actions={<Action label={s.leave} look="quiet" color={INK} onPress={back} />}>
      <View style={styles.head}>
        <Text style={[styles.state, { color: here ? THEIRS : MUTED }]} numberOfLines={1}>
          {state}
        </Text>
        <Text style={styles.title} accessibilityRole="header">
          {s.chooseGame}
        </Text>
        {/* Always room for two lines, so that the friend's choice cannot move a card away from under a finger. */}
        <Text style={[styles.hint, { minHeight: 2 * HINT_LINE * fontScale }]} numberOfLines={2} accessibilityLiveRegion="polite">
          {hintFor(pick, friend, s)}
        </Text>
      </View>

      {notice === null ? null : <Note>{s.notices[notice.kind]}</Note>}
      {powerSave ? <Note>{s.powerSaveMine}</Note> : null}
      {peer?.powerSave ? <Note>{s.powerSavePeer(friend)}</Note> : null}

      <View style={[styles.cards, !here && styles.off]} pointerEvents={here ? 'auto' : 'none'}>
        {GAMES.map((g) => (
          <GameCard
            key={g.id}
            id={g.id}
            name={s.gameNames[g.id] ?? g.name}
            about={s.gameLines[g.id] ?? ''}
            mine={pick.mine === g.id ? s.you : null}
            theirs={pick.theirs === g.id ? friend : null}
            onPress={() => send({ type: 'choose', gameId: g.id })}
          />
        ))}
      </View>

      {host ? (
        <View style={[styles.rounds, !here && styles.off]} pointerEvents={here ? 'auto' : 'none'}>
          <Text style={styles.question}>{s.howManyRounds}</Text>
          <View style={styles.chips}>
            {ROUNDS.map((n) => (
              <Chip key={n} big label={s.bestOf[n]} selected={n === pick.bestOf} onPress={() => send({ type: 'rounds', bestOf: n })} />
            ))}
          </View>
        </View>
      ) : (
        <Text style={styles.roundsSet}>{s.roundsByFriend(friend, s.bestOf[pick.bestOf])}</Text>
      )}
    </Page>
  );
}

function hintFor({ mine, theirs }: { mine: number | null; theirs: number | null }, friend: string, s: Strings): string {
  if (mine === null) return theirs === null ? s.bothChoose : s.friendWants(friend, s.gameNames[theirs] ?? '');
  if (theirs === null) return s.friendChooses(friend);
  return mine === theirs ? s.starting : s.choseDifferent;
}

/** The names of whoever wants this game are on its card, so that colour is not all there is to tell them apart. */
function GameCard({ id, name, about, mine, theirs, onPress }: {
  id: number;
  name: string;
  about: string;
  mine: string | null;
  theirs: string | null;
  onPress: () => void;
}) {
  return (
    <Tap
      onPress={onPress}
      style={({ pressed }) => [
        styles.card,
        theirs !== null && { borderColor: THEIRS },
        mine !== null && { borderColor: MINE, backgroundColor: '#eef3fe' },
        pressed && styles.pressed,
      ]}
      accessibilityRole="button"
      accessibilityState={{ selected: mine !== null }}
      accessibilityLabel={[name, about, mine, theirs].filter(Boolean).join(', ')}>
      <GameMark id={id} />
      <View style={styles.words}>
        <Text style={styles.name}>{name}</Text>
        <Text style={styles.about}>{about}</Text>
      </View>
      <View style={styles.tags}>
        {mine === null ? null : <Tag color={MINE}>{mine}</Tag>}
        {theirs === null ? null : <Tag color={THEIRS}>{theirs}</Tag>}
      </View>
    </Tap>
  );
}

function Tag({ color, children }: { color: string; children: string }) {
  return (
    <Text style={[styles.tag, { backgroundColor: color }]} numberOfLines={1} maxFontSizeMultiplier={1.3}>
      {children}
    </Text>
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

const HINT_LINE = 22;
/** Two tags and the gap between them, so that a card is as high with them as without. */
const TAGS_H = 52;

const styles = StyleSheet.create({
  head: { gap: 2 },
  // Beside the badge of a simulated friend.
  state: { fontSize: 16, fontWeight: '700', marginRight: CORNER_W - 12 },
  title: { fontSize: 32, lineHeight: 38, fontWeight: '900', letterSpacing: -0.5, color: INK, marginRight: CORNER_W - 12 },
  hint: { fontSize: 16, lineHeight: HINT_LINE, color: MUTED, marginTop: 4 },
  note: { fontSize: 17, lineHeight: 24, color: INK, backgroundColor: '#e8ecf1', borderRadius: 16, paddingHorizontal: 16, paddingVertical: 12 },
  cards: { gap: 12 },
  off: { opacity: 0.4 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 80, padding: 11, borderRadius: 20, borderWidth: 3, borderColor: LINE, backgroundColor: '#fff' },
  pressed: { opacity: 0.75, transform: [{ scale: 0.98 }] },
  words: { flex: 1, gap: 1 },
  name: { fontSize: 20, lineHeight: 26, fontWeight: '800', color: INK },
  about: { fontSize: 14, lineHeight: 19, color: MUTED },
  tags: { width: 72, minHeight: TAGS_H, justifyContent: 'center', gap: 4 },
  tag: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: '#fff', textAlign: 'center', borderRadius: 12, overflow: 'hidden', paddingHorizontal: 8, paddingVertical: 3 },
  rounds: { gap: 10 },
  question: { fontSize: 17, fontWeight: '700', color: INK },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  roundsSet: { fontSize: 17, color: INK },
});
