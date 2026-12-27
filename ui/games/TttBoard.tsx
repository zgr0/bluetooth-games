import { StyleSheet, Text, View } from 'react-native';

import type { Mark, TttView } from '../../games/tictactoe/tictactoe';
import { LINE, MINE, THEIRS } from '../controls';
import { Tap } from '../Tap';

/** Between the squares, and around them. */
const GAP = 4;
const EMPTY: readonly Mark[] = ['', '', '', '', '', '', '', '', ''];

/** The tic-tac-toe board, `size` wide and high. Empty before the first round (`view` null). */
export function TttBoard({ view, size, canMove, onMove, label }: {
  view: TttView | null;
  size: number;
  canMove: boolean;
  onMove: (cell: number) => void;
  /** For screen readers. `cell` counts from 1; `mark` is empty for a free square. */
  label: (cell: number, mark: string) => string;
}) {
  const side = Math.floor((size - 4 * GAP) / 3);
  return (
    <View style={[styles.grid, { width: size, height: size }]}>
      {(view?.cells ?? EMPTY).map((mark, i) => {
        const free = canMove && mark === '';
        return (
          <Tap
            key={i}
            // Asked when the finger lifts, and not by `disabled`, which counts when it
            // comes down: a quick answer often starts just before the friend's move is there.
            onPress={() => {
              if (free) onMove(i);
            }}
            style={[styles.cell, { width: side, height: side }, view?.winLine?.includes(i) && styles.cellWin]}
            accessibilityRole="button"
            accessibilityState={{ disabled: !free }}
            accessibilityLabel={label(i + 1, mark.toUpperCase())}>
            {/* Fills its square already, whatever the player's text size. */}
            <Text allowFontScaling={false} style={[styles.mark, { fontSize: Math.round(side * 0.51) }, mark === view?.myMark ? styles.markMine : styles.markTheirs]}>
              {mark.toUpperCase()}
            </Text>
          </Tap>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', backgroundColor: LINE, gap: GAP, padding: GAP, borderRadius: 12 },
  cell: { backgroundColor: '#fff', borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  cellWin: { backgroundColor: '#fef3c7' },
  mark: { fontWeight: '700' },
  markMine: { color: MINE },
  markTheirs: { color: THEIRS },
});
