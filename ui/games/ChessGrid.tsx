import { Canvas, Group, Path } from '@shopify/react-native-skia';
import { memo, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { colorOf, EMPTY, kindOf, WHITE, type Color } from '../../games/chess/board';
import { squareName } from '../../games/chess/notation';
import { Tap } from '../Tap';
import { PIECE_ART } from './chessArt';

const LIGHT = '#edf0f4';
const DARK = '#8ba3c2';
const LAST = '#f5d565';
const LAST_DARK = '#dbb63e';
const PICKED = '#6fbf73';
const CHECK = '#ef6a61';
const BLACK_PIECE = '#23272e';

/** The board, with the viewer's own pieces at the bottom. */
export function ChessGrid({ side, board, myColor, last, check, picked, targets, label, onPress }: {
  /** Of one square. */
  side: number;
  board: readonly number[];
  myColor: Color;
  /** From and to of the latest move, or nothing. */
  last: readonly number[];
  /** Square of a king in check, or -1. */
  check: number;
  picked: number;
  targets: readonly number[];
  /** For screen readers. */
  label: (square: number) => string;
  /** Must stay the same function, or every tap draws all squares again. */
  onPress: (square: number) => void;
}) {
  return (
    <View style={[styles.grid, { width: side * 8, height: side * 8 }]}>
      <View style={styles.squares}>
        {Array.from({ length: 64 }, (_, i) => {
          const square = onScreen(i, myColor);
          const dark = ((square ^ (square >> 3)) & 1) === 0;
          const moved = last.includes(square);
          const color = square === picked ? PICKED : square === check ? CHECK : moved ? (dark ? LAST_DARK : LAST) : dark ? DARK : LIGHT;
          const name = squareName(square);
          return (
            <Square
              key={square}
              square={square}
              side={side}
              taken={board[square] !== EMPTY}
              color={color}
              target={targets.includes(square)}
              file={i >= 56 ? name[0]! : ''}
              rank={i % 8 === 0 ? name[1]! : ''}
              ink={dark ? LIGHT : '#5f7899'}
              label={label(square)}
              onPress={onPress}
            />
          );
        })}
      </View>
      <Pieces side={side} board={board} myColor={myColor} />
    </View>
  );
}

/** The square at place `i` of the screen, and the other way round. White looks from rank 1, so its first one is a8, and Black's is h1. */
function onScreen(i: number, myColor: Color): number {
  return myColor === WHITE ? i ^ 56 : i ^ 7;
}

const Square = memo(function Square({ square, side, taken, color, target, file, rank, ink, label, onPress }: {
  square: number;
  side: number;
  /** There is a piece on it. */
  taken: boolean;
  color: string;
  /** The picked piece can go here. */
  target: boolean;
  file: string;
  rank: string;
  /** Of the two above. */
  ink: string;
  label: string;
  onPress: (square: number) => void;
}) {
  const dot = side * 0.3;
  return (
    <Tap onPress={() => onPress(square)} style={{ width: side, height: side, backgroundColor: color }} accessibilityRole="button" accessibilityLabel={label}>
      <Text allowFontScaling={false} style={[styles.rank, { color: ink, fontSize: side * 0.24 }]}>
        {rank}
      </Text>
      <Text allowFontScaling={false} style={[styles.file, { color: ink, fontSize: side * 0.24 }]}>
        {file}
      </Text>
      {!target ? null : !taken ? (
        <View style={[styles.dot, { left: (side - dot) / 2, top: (side - dot) / 2, width: dot, height: dot, borderRadius: dot / 2 }]} />
      ) : (
        <View style={[styles.ring, { borderWidth: side * 0.09, borderRadius: side / 2 }]} />
      )}
    </Tap>
  );
});

/** One canvas for all of them: each is a surface of its own to Android, and 32 would be a lot. */
function Pieces({ side, board, myColor }: { side: number; board: readonly number[]; myColor: Color }) {
  // Every view from the shell is a copy, once a second with a clock. Only a move changes this.
  const pieces = board.join();
  const drawn = useMemo(
    () =>
      pieces.split(',').map((text, square) => {
        const piece = Number(text);
        const i = onScreen(square, myColor);
        return piece === EMPTY ? null : <PieceShape key={square} piece={piece} x={(i & 7) * side} y={(i >> 3) * side} size={side} />;
      }),
    [pieces, side, myColor]
  );
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Canvas style={StyleSheet.absoluteFill}>{drawn}</Canvas>
    </View>
  );
}

function PieceShape({ piece, x, y, size }: { piece: number; x: number; y: number; size: number }) {
  const { body, detail } = PIECE_ART[kindOf(piece)]!;
  const [fill, line] = colorOf(piece) === WHITE ? ['#ffffff', BLACK_PIECE] : [BLACK_PIECE, '#ffffff'];
  return (
    <Group transform={[{ translateX: x }, { translateY: y }, { scale: size / 100 }]}>
      {/* The line first, so that none runs through the piece where two of its shapes meet. */}
      <Path path={body} style="stroke" strokeWidth={7} strokeJoin="round" color={line} />
      <Path path={body} color={fill} />
      <Path path={detail} style="stroke" strokeWidth={3.5} strokeCap="round" color={line} />
    </Group>
  );
}

/** A single one, for the picker. */
export function Piece({ piece, size }: { piece: number; size: number }) {
  return (
    <View style={{ width: size, height: size }} pointerEvents="none">
      <Canvas style={StyleSheet.absoluteFill}>
        <PieceShape piece={piece} x={0} y={0} size={size} />
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { borderRadius: 6, overflow: 'hidden' },
  squares: { flexDirection: 'row', flexWrap: 'wrap' },
  rank: { position: 'absolute', left: 2, top: 0, fontWeight: '800', includeFontPadding: false },
  file: { position: 'absolute', right: 2, bottom: 0, fontWeight: '800', includeFontPadding: false },
  dot: { position: 'absolute', backgroundColor: '#1f7a3fb0' },
  ring: { ...StyleSheet.absoluteFill, borderColor: '#1f7a3fb0' },
});
