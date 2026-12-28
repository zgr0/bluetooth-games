import { memo, useCallback, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';

import type { MemoryView } from '../../games/memory/memory';
import { INK, LINE, MINE, THEIRS } from '../controls';
import { useStrings } from '../i18n/useStrings';
import { useShell } from '../shell/store';
import { Tap } from '../Tap';

/** One per pair. All of them are old enough for Android 7, and no two look alike in colour and shape. */
const PICTURES = ['🍎', '🍌', '🍇', '🍩', '🐱', '🐸', '🐝', '🐙', '🐧', '🌵', '🌻', '🌈', '⚽', '🎈', '🚗', '🚀', '🔑', '👑'];

const TITLE_H = 48;
const PAIRS_H = 32;
/** About the height of SeriesPanel. The cards stay above it where the screen is tall enough. */
const PANEL_H = 270;

/** Card Match, in either size. */
export function MemoryBoard({ view }: { view: MemoryView | null }) {
  const s = useStrings();
  const over = useShell((x) => x.result !== null);
  const { send } = useShell.getState();
  const { width } = useWindowDimensions();
  const [height, setHeight] = useState(0);
  const onLayout = useCallback((e: LayoutChangeEvent) => setHeight(e.nativeEvent.layout.height), []);
  // Whether it counts, the rules decide when it gets there: a quick tap often
  // begins just before the friend's cards are turned back.
  const flip = useCallback((cell: number) => send({ type: 'move', intent: { cell } }), [send]);
  // Not before onLayout has told how large it can be, and before the first round there are no cards.
  if (view === null || height === 0) return <View style={styles.page} onLayout={onLayout} />;

  const { side, faces, owners, isMyTurn, showing, pairs, friendPairs } = view;
  const card = Math.max(0, Math.floor(Math.min(width - 12, height - TITLE_H - PAIRS_H) / side));
  const below = Math.max(0, Math.min(PANEL_H, height - TITLE_H - PAIRS_H - card * side));
  const title = over ? '' : showing ? s.memory.noMatch : isMyTurn ? s.yourTurn : s.friendsTurn;
  const label = (cell: number) => {
    const owner = owners[cell]!;
    if (faces[cell] === -1) return s.memory.faceDown(cell + 1);
    const seen = s.memory.faceUp(cell + 1, PICTURES[faces[cell]!]!);
    return owner === '' ? seen : `${seen}, ${s.memory.taken[owner]}`;
  };
  return (
    <View style={[styles.page, { paddingBottom: below }]} onLayout={onLayout}>
      <Text
        style={[styles.title, { color: showing ? INK : isMyTurn ? MINE : THEIRS }]}
        maxFontSizeMultiplier={1.3}
        numberOfLines={1}
        adjustsFontSizeToFit
        accessibilityLiveRegion="polite">
        {title}
      </Text>
      <Text style={styles.pairs} maxFontSizeMultiplier={1.2} numberOfLines={1} accessibilityLabel={`${s.memory.pairs}: ${s.scoreSpoken(pairs, friendPairs)}`}>
        {s.memory.pairs}: <Text style={{ color: MINE }}>{pairs}</Text> – <Text style={{ color: THEIRS }}>{friendPairs}</Text>
      </Text>
      <View style={[styles.cards, { width: card * side }, !over && !isMyTurn && !showing && styles.dim]}>
        {faces.map((face, cell) => (
          <Card key={cell} cell={cell} size={card} face={face} owner={owners[cell]!} label={label(cell)} onPress={flip} />
        ))}
      </View>
    </View>
  );
}

const Card = memo(function Card({ cell, size, face, owner, label, onPress }: {
  cell: number;
  size: number;
  face: number;
  owner: '' | 'mine' | 'theirs';
  label: string;
  /** Must stay the same function, or every tap draws all cards again. */
  onPress: (cell: number) => void;
}) {
  const down = face === -1;
  return (
    <Tap
      onPress={() => {
        if (down) onPress(cell);
      }}
      style={{ width: size, height: size, padding: 3 }}
      accessibilityRole="button"
      accessibilityState={{ disabled: !down }}
      accessibilityLabel={label}>
      <View style={[styles.card, down ? styles.down : styles.up, owner !== '' && { borderColor: owner === 'mine' ? MINE : THEIRS }]}>
        {/* Fills its card already, whatever the player's text size. */}
        {down ? (
          <View style={styles.back} />
        ) : (
          <Text allowFontScaling={false} style={[{ fontSize: Math.round(size * 0.5) }, owner !== '' && styles.taken]}>
            {PICTURES[face]}
          </Text>
        )}
      </View>
    </Tap>
  );
});

// No lineHeight where maxFontSizeMultiplier is used: it grows with the text size all the same.
const styles = StyleSheet.create({
  page: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  title: { height: TITLE_H, fontSize: 28, fontWeight: '900', textAlign: 'center', textAlignVertical: 'center', paddingHorizontal: 16 },
  pairs: { height: PAIRS_H, fontSize: 18, fontWeight: '800', color: INK, textAlign: 'center', fontVariant: ['tabular-nums'] },
  cards: { flexDirection: 'row', flexWrap: 'wrap' },
  dim: { opacity: 0.55 },
  card: { flex: 1, borderRadius: 10, borderWidth: 3, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  down: { backgroundColor: '#475569', borderColor: '#475569' },
  up: { backgroundColor: '#fff', borderColor: LINE },
  back: { width: '45%', height: '45%', borderRadius: 6, borderWidth: 2, borderColor: '#94a3b8', transform: [{ rotate: '45deg' }] },
  taken: { opacity: 0.45 },
});
