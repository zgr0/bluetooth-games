import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { CELLS, SHIPS, SIDE, type Fleet } from '../../games/seabattle/fleet';
import type { SeaMark } from '../../games/seabattle/seabattle';
import { INK, MUTED } from '../controls';
import { Tap } from '../Tap';

const SEA = '#dbeafe';
const GRID = '#94b4e4';
const HIT = '#ea580c';
const BAD = '#dc2626';

/** "B4": the column's letter and the row's number. */
export function squareName(cell: number): string {
  return `${'ABCDEFGHIJ'[cell % SIDE]}${Math.floor(cell / SIDE) + 1}`;
}

/** Side of one square in a grid that may be `size` wide. */
export function squareSide(size: number): number {
  return Math.max(0, Math.floor(size / SIDE));
}

/** One player's waters: ships, if we know them, and what the shots have found. */
export function SeaGrid({ size, marks, fleet, color, bad, picked = -1, around = -1, dim = false, label, onPress }: {
  size: number;
  marks: readonly SeaMark[] | null;
  fleet: Fleet | null;
  /** Of the ships. */
  color: string;
  /** Which ships may not be where they are. */
  bad?: readonly boolean[];
  picked?: number;
  /** The square to look at: the last shot, or the one on its way. */
  around?: number;
  dim?: boolean;
  /** For screen readers: of one square, or without `onPress` of the whole grid. */
  label: ((cell: number) => string) | string;
  /** Must stay the same function, or every tap draws all squares again. */
  onPress?: (cell: number) => void;
}) {
  const side = squareSide(size);
  const whole = typeof label === 'string';
  return (
    <View style={[styles.sea, { width: side * SIDE, height: side * SIDE }, dim && styles.dim]} accessible={whole} accessibilityLabel={whole ? label : undefined}>
      {fleet?.map(({ cell, down }, i) => {
        const length = SHIPS[i]! * side;
        return (
          <View
            key={i}
            style={[
              styles.ship,
              {
                left: (cell % SIDE) * side + 2,
                top: Math.floor(cell / SIDE) * side + 2,
                width: (down ? side : length) - 4,
                height: (down ? length : side) - 4,
                borderRadius: side * 0.4,
                backgroundColor: bad?.[i] ? BAD : color,
              },
              i === picked && styles.picked,
            ]}
          />
        );
      })}
      <View style={styles.squares}>
        {Array.from({ length: CELLS }, (_, cell) => (
          <Square key={cell} cell={cell} side={side} mark={marks?.[cell] ?? ''} around={cell === around} label={whole ? null : label(cell)} onPress={onPress} />
        ))}
      </View>
    </View>
  );
}

const Square = memo(function Square({ cell, side, mark, around, label, onPress }: {
  cell: number;
  side: number;
  mark: SeaMark;
  around: boolean;
  label: string | null;
  onPress?: (cell: number) => void;
}) {
  const style = [styles.square, { width: side, height: side }];
  const inside = (
    <>
      <Mark mark={mark} side={side} />
      {around ? <View style={styles.around} /> : null}
    </>
  );
  if (onPress === undefined) {
    return (
      <View style={style} accessible={label !== null} accessibilityLabel={label ?? undefined}>
        {inside}
      </View>
    );
  }
  const free = mark === '';
  return (
    <Tap
      onPress={() => {
        if (free) onPress(cell);
      }}
      style={({ pressed }) => [style, pressed && free && styles.pressed]}
      accessibilityRole="button"
      accessibilityState={{ disabled: !free }}
      accessibilityLabel={label ?? undefined}>
      {inside}
    </Tap>
  );
});

/** Each has a shape of its own, for whoever cannot tell the colours apart. */
function Mark({ mark, side }: { mark: SeaMark; side: number }) {
  const dot = (part: number, backgroundColor: string) => {
    const d = Math.max(2, Math.round(side * part));
    return <View style={{ width: d, height: d, borderRadius: d / 2, backgroundColor }} />;
  };
  switch (mark) {
    case '':
      return null;
    case 'water':
      return dot(0.14, '#8fb0de');
    case 'miss':
      return dot(0.34, MUTED);
    case 'hit':
      return <View style={[styles.hit, { width: side * 0.66, height: side * 0.66, borderRadius: side * 0.33, borderWidth: side * 0.17 }]} />;
    case 'sunk':
      return (
        <View style={styles.sunk}>
          <Text allowFontScaling={false} style={[styles.cross, { fontSize: Math.round(side * 0.62), lineHeight: side }]}>
            ✕
          </Text>
        </View>
      );
  }
}

const styles = StyleSheet.create({
  sea: { backgroundColor: SEA, borderRadius: 6, overflow: 'hidden' },
  dim: { opacity: 0.55 },
  ship: { position: 'absolute' },
  picked: { borderWidth: 3, borderColor: INK },
  squares: { ...StyleSheet.absoluteFill, flexDirection: 'row', flexWrap: 'wrap' },
  square: { alignItems: 'center', justifyContent: 'center', borderRightWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: GRID },
  pressed: { backgroundColor: '#93c5fd' },
  around: { ...StyleSheet.absoluteFill, borderWidth: 2, borderColor: INK, borderRadius: 4 },
  hit: { borderColor: HIT, backgroundColor: '#fff' },
  sunk: { ...StyleSheet.absoluteFill, backgroundColor: INK, alignItems: 'center', justifyContent: 'center' },
  cross: { color: '#fff', fontWeight: '900', textAlign: 'center' },
});
