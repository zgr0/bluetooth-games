import { StyleSheet, View } from 'react-native';

import { CHESS_10_ID, CHESS_ID } from '../../games/chess/chess';
import { DARTS_ID } from '../../games/darts/darts';
import { FINDFACE_ID } from '../../games/findface/findface';
import { MEMORY_4X4_ID, MEMORY_6X6_ID } from '../../games/memory/memory';
import { PONG_ID } from '../../games/pong/pong';
import { SEABATTLE_ID } from '../../games/seabattle/seabattle';
import { TICTACTOE_ID } from '../../games/tictactoe/tictactoe';
import { INK, LINE, MINE, THEIRS } from '../controls';

const SIZE = 56;

/** A small picture of a game, by its id. Decoration: the name stands beside it. A game without one gets an empty board. */
export function GameMark({ id }: { id: number }) {
  return (
    <View style={styles.board} importantForAccessibility="no-hide-descendants">
      {id === TICTACTOE_ID ? <TicTacToe /> : id === PONG_ID ? <Pong /> : id === SEABATTLE_ID ? <SeaBattle /> : null}
      {id === MEMORY_4X4_ID ? <Cards side={2} /> : id === MEMORY_6X6_ID ? <Cards side={3} /> : id === DARTS_ID ? <Darts /> : id === FINDFACE_ID ? <Faces /> : null}
      {id === CHESS_ID ? <Chess /> : id === CHESS_10_ID ? <Chess timed /> : null}
    </View>
  );
}

function TicTacToe() {
  return (
    <>
      <View style={[styles.line, { left: 18, top: 6, bottom: 6, width: 2 }]} />
      <View style={[styles.line, { left: 34, top: 6, bottom: 6, width: 2 }]} />
      <View style={[styles.line, { top: 18, left: 6, right: 6, height: 2 }]} />
      <View style={[styles.line, { top: 34, left: 6, right: 6, height: 2 }]} />
      <View style={[styles.stroke, { left: 5, top: 10.5, transform: [{ rotate: '45deg' }] }]} />
      <View style={[styles.stroke, { left: 5, top: 10.5, transform: [{ rotate: '-45deg' }] }]} />
      <View style={[styles.ring, { left: 22, top: 22 }]} />
      <View style={[styles.stroke, { left: 37, top: 42.5, transform: [{ rotate: '45deg' }] }]} />
      <View style={[styles.stroke, { left: 37, top: 42.5, transform: [{ rotate: '-45deg' }] }]} />
    </>
  );
}

function Pong() {
  return (
    <>
      <View style={[styles.paddle, { top: 7, left: 8, backgroundColor: THEIRS }]} />
      <View style={[styles.line, { top: 26, left: 6, right: 6, height: 2 }]} />
      <View style={[styles.ball, { left: 30, top: 31 }]} />
      <View style={[styles.paddle, { bottom: 7, right: 8, backgroundColor: MINE }]} />
    </>
  );
}

function SeaBattle() {
  return (
    <>
      <View style={[styles.ship, { left: 8, top: 9, width: 36 }]} />
      <View style={[styles.ship, { left: 8, top: 23, width: 10, height: 24 }]} />
      <View style={[styles.ship, { left: 28, top: 37, width: 18, backgroundColor: THEIRS }]} />
      <View style={[styles.splash, { left: 32, top: 24 }]} />
    </>
  );
}

/** A pair of the player's, among cards that lie face down. More of them for the larger size. */
function Cards({ side }: { side: number }) {
  const step = 42 / side;
  return Array.from({ length: side * side }, (_, i) => (
    <View
      key={i}
      style={[
        styles.card,
        { left: 7 + (i % side) * step, top: 7 + Math.floor(i / side) * step, width: step - 3, height: step - 3 },
        (i === 0 || i === side * side - 1) && { backgroundColor: MINE },
      ]}
    />
  ));
}

/** Treble ring, bull and one dart. */
function Darts() {
  return (
    <>
      <View style={[styles.target, { left: 6, top: 6, width: 42, height: 42, borderRadius: 21, borderColor: INK }]} />
      <View style={[styles.target, { left: 15, top: 15, width: 24, height: 24, borderRadius: 12, borderColor: LINE }]} />
      <View style={[styles.ball, { left: 23, top: 23, backgroundColor: THEIRS }]} />
      <View style={[styles.ball, { left: 30, top: 13, backgroundColor: MINE }]} />
    </>
  );
}

/** Four people, one of them found and one ruled out. */
function Faces() {
  return [LINE, MINE, INK, LINE].map((color, i) => (
    <View key={i} style={[styles.person, { left: 7 + (i % 2) * 22, top: 7 + Math.floor(i / 2) * 22 }]}>
      <View style={[styles.head, { backgroundColor: color }]} />
      <View style={[styles.shoulders, { backgroundColor: color }]} />
    </View>
  ));
}

/** A pawn on a chessboard, and a clock where there is one. */
function Chess({ timed = false }: { timed?: boolean }) {
  return (
    <>
      {Array.from({ length: 8 }, (_, i) => (
        <View key={i} style={[styles.chessSquare, { left: (i % 2) * 28 + (i % 4 < 2 ? 0 : 14), top: (i >> 1) * 14 }]} />
      ))}
      <View style={[styles.pawnHead, { left: timed ? 11 : 20 }]} />
      <View style={[styles.pawnBody, { left: timed ? 10 : 19 }]} />
      <View style={[styles.pawnFoot, { left: timed ? 5 : 14 }]} />
      {timed ? (
        <View style={styles.dial}>
          <View style={styles.hand} />
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  chessSquare: { position: 'absolute', width: 14, height: 14, backgroundColor: LINE },
  pawnHead: { position: 'absolute', top: 11, width: 14, height: 14, borderRadius: 7, backgroundColor: MINE },
  pawnBody: { position: 'absolute', top: 22, width: 16, height: 18, borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: MINE },
  pawnFoot: { position: 'absolute', top: 37, width: 26, height: 8, borderRadius: 3, backgroundColor: MINE },
  dial: { position: 'absolute', left: 30, top: 8, width: 20, height: 20, borderRadius: 10, borderWidth: 3, borderColor: THEIRS, backgroundColor: '#fff' },
  hand: { position: 'absolute', left: 6, top: 2, width: 2, height: 6, backgroundColor: THEIRS },
  board: { width: SIZE, height: SIZE, borderRadius: 12, borderWidth: 1, borderColor: LINE, backgroundColor: '#f6f7f9', overflow: 'hidden' },
  line: { position: 'absolute', backgroundColor: LINE },
  stroke: { position: 'absolute', width: 12, height: 3, borderRadius: 1.5, backgroundColor: MINE },
  ring: { position: 'absolute', width: 10, height: 10, borderRadius: 5, borderWidth: 3, borderColor: THEIRS },
  paddle: { position: 'absolute', width: 22, height: 5, borderRadius: 2.5 },
  ball: { position: 'absolute', width: 8, height: 8, borderRadius: 4, backgroundColor: INK },
  ship: { position: 'absolute', height: 10, borderRadius: 5, backgroundColor: MINE },
  card: { position: 'absolute', borderRadius: 3, backgroundColor: LINE },
  target: { position: 'absolute', borderWidth: 4 },
  person: { position: 'absolute', width: 18, height: 18, alignItems: 'center' },
  head: { width: 9, height: 9, borderRadius: 4.5 },
  shoulders: { width: 16, height: 8, marginTop: 1, borderTopLeftRadius: 8, borderTopRightRadius: 8 },
  splash: { position: 'absolute', width: 7, height: 7, borderRadius: 3.5, backgroundColor: LINE },
});
