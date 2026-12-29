import { StatusBar as StatusBarStyle } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';

import { winsNeeded } from '../../framework/room/series';
import type { TttView } from '../../games/tictactoe/tictactoe';
import { INK, MINE, MUTED, SURFACE, THEIRS } from '../controls';
import { boardOf } from '../games/boardOf';
import { ChessGame } from '../games/ChessGame';
import { DartBoard } from '../games/DartBoard';
import { FindFace } from '../games/FindFace';
import { MemoryBoard } from '../games/MemoryBoard';
import { PongField } from '../games/PongField';
import { SeaBattle } from '../games/SeaBattle';
import { TttBoard } from '../games/TttBoard';
import { useStrings } from '../i18n/useStrings';
import { PairMark } from '../PairMark';
import { friendGone, isCovered } from '../shell/roomShown';
import { BACK_AGAIN_MS, shellClient, useShell } from '../shell/store';
import { Tap } from '../Tap';
import { BOTTOM_BAR, CORNER_W, DISPLAY_MAX_SCALE, TOP_BAR } from './Page';
import { SeriesPanel } from './SeriesPanel';

/** About the height of SeriesPanel. The tic-tac-toe board stays above it where the screen is tall enough. */
const PANEL_H = 270;
const TURN_H = 48;
const HEADER_H = 56;

/**
 * The board, as large as it can be, with the score above. Nothing here scrolls,
 * so the texts stop growing where the board would have to shrink.
 */
export function MatchScreen() {
  const s = useStrings();
  const room = useShell((x) => x.view.room);
  const game = useShell((x) => x.view.game);
  const gone = useShell((x) => friendGone(x.view));
  if (room === null) return null;
  const board = boardOf(game);
  const active = game?.phase.kind === 'playing' && room.link === 'ok';
  return (
    <View style={styles.page}>
      <StatusBarStyle style="dark" />
      <Header points={board?.kind === 'pong' ? game!.points : null} />
      <View style={styles.space}>
        {board?.kind === 'pong' ? (
          <PongField
            frame={shellClient.frame}
            me={room.me}
            active={active}
            onFinger={shellClient.setFinger}
            label={s.pongField}
            style={styles.space}
          />
        ) : null}
        {board?.kind === 'ttt' ? <TicTacToe view={board.view} active={active} /> : null}
        {board?.kind === 'sea' ? <SeaBattle view={board.view} secret={game!.secret} /> : null}
        {board?.kind === 'memory' ? <MemoryBoard view={board.view} /> : null}
        {board?.kind === 'darts' ? <DartBoard view={board.view} active={active} /> : null}
        {board?.kind === 'face' ? <FindFace view={board.view} secret={game!.secret} /> : null}
        {board?.kind === 'chess' ? <ChessGame view={board.view} gameId={game!.gameId} clock={game!.clock} active={active} /> : null}
        {/* A decided match that came back after a lost link has no board any more. */}
        {board === null && room.stage === 'series_over' ? (
          // The overlay has its own, and two of them are one too many.
          <View style={[styles.noBoard, isCovered(room.link) && styles.unseen]}>
            <PairMark friend={gone ? 'missing' : 'here'} size={1.6} />
          </View>
        ) : null}
        <SeriesPanel />
      </View>
    </View>
  );
}

/** The way out, the score, and a corner for the simulated phone. The far end of the screen from the thumb. */
function Header({ points }: { points: readonly [number, number] | null }) {
  const s = useStrings();
  const room = useShell((x) => x.view.room)!;
  const { back } = useShell.getState();
  const asked = useAskedToLeave();
  const { me, series, stage, link } = room;
  const [mine, theirs] = [series.wins[me], series.wins[1 - me]!];
  const need = winsNeeded(series.bestOf);
  // Both have a button of their own for it.
  const leaves = stage === 'match' && !isCovered(link);
  const shown = points === null ? [mine, theirs] : [points[me], points[1 - me]!];
  return (
    <View style={styles.header}>
      <View style={styles.corner}>
        {leaves ? (
          <Tap onPress={back} style={styles.leave} accessibilityRole="button">
            <Text style={styles.leaveText} maxFontSizeMultiplier={1.3} numberOfLines={1}>
              {s.leave}
            </Text>
          </Tap>
        ) : null}
      </View>
      {asked ? (
        <View style={styles.asked}>
          <Text style={styles.askedText} maxFontSizeMultiplier={DISPLAY_MAX_SCALE} accessibilityLiveRegion="assertive">
            {s.backAgain}
          </Text>
        </View>
      ) : (
        <View
          style={styles.scores}
          accessible
          accessibilityLabel={
            points === null
              ? `${s.score}: ${s.scoreSpoken(mine, theirs)}`
              : `${s.scoreSpoken(shown[0]!, shown[1]!)}. ${s.score}: ${s.scoreSpoken(mine, theirs)}`
          }>
          <Wins won={mine} need={need} color={MINE} />
          <Text style={styles.score} maxFontSizeMultiplier={1}>
            <Text style={{ color: MINE }}>{shown[0]}</Text> – <Text style={{ color: THEIRS }}>{shown[1]}</Text>
          </Text>
          <Wins won={theirs} need={need} color={THEIRS} />
        </View>
      )}
      <View style={styles.corner} />
    </View>
  );
}

/** A dot for every round it takes to win the match, filled when won. */
function Wins({ won, need, color }: { won: number; need: number; color: string }) {
  return (
    <View style={styles.wins}>
      {Array.from({ length: need }, (_, i) => (
        <View key={i} style={[styles.win, { borderColor: color }, i < won && { backgroundColor: color }]} />
      ))}
    </View>
  );
}

/** True for as long as a second press of Android's back would leave. */
function useAskedToLeave(): boolean {
  const at = useShell((x) => x.leaveAskedAt);
  const [over, setOver] = useState<number | null>(null);
  useEffect(() => {
    if (at === null) return;
    const id = setTimeout(() => setOver(at), BACK_AGAIN_MS);
    return () => clearTimeout(id);
  }, [at]);
  return at !== null && at !== over;
}

function TicTacToe({ view, active }: { view: TttView | null; active: boolean }) {
  const s = useStrings();
  const over = useShell((x) => x.result !== null);
  const { send } = useShell.getState();
  const window = useWindowDimensions();
  const [height, setHeight] = useState(0);
  const onLayout = useCallback((e: LayoutChangeEvent) => setHeight(e.nativeEvent.layout.height), []);
  const size = Math.max(0, Math.min(window.width - 32, height - TURN_H));
  // Not when the panel comes: the board must not move under the finger.
  const below = Math.max(0, Math.min(PANEL_H, height - TURN_H - size));
  const mine = view?.isMyTurn === true;
  return (
    <View style={[styles.ttt, { paddingBottom: below }]} onLayout={onLayout}>
      <Text style={[styles.turn, { color: mine ? MINE : THEIRS }]} maxFontSizeMultiplier={1.3} numberOfLines={1} adjustsFontSizeToFit accessibilityLiveRegion="polite">
        {view === null || over ? '' : mine ? s.yourTurn : s.friendsTurn}
      </Text>
      {/* Not before onLayout has told how large it can be. */}
      {size > 0 ? (
        <TttBoard
          view={view}
          size={size}
          canMove={active && mine}
          onMove={(cell) => send({ type: 'move', intent: { cell } })}
          label={(cell, mark) => (mark === '' ? s.cellEmpty(cell) : s.cellTaken(cell, mark))}
        />
      ) : null}
    </View>
  );
}

// No lineHeight where maxFontSizeMultiplier is used: it grows with the text size all the same.
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: SURFACE, paddingTop: TOP_BAR, paddingBottom: BOTTOM_BAR },
  header: { height: HEADER_H, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 },
  corner: { width: CORNER_W },
  leave: { minHeight: 48, minWidth: 48, alignSelf: 'flex-start', justifyContent: 'center', paddingHorizontal: 12 },
  leaveText: { fontSize: 17, fontWeight: '700', color: INK },
  scores: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  score: { fontSize: 38, fontWeight: '900', color: MUTED, fontVariant: ['tabular-nums'] },
  wins: { gap: 3 },
  win: { width: 13, height: 13, borderRadius: 7, borderWidth: 2.5 },
  asked: { flex: 1, marginHorizontal: 4, backgroundColor: INK, borderRadius: 14, paddingHorizontal: 8, paddingVertical: 5 },
  askedText: { fontSize: 15, fontWeight: '700', color: '#fff', textAlign: 'center' },
  space: { flex: 1, alignSelf: 'stretch' },
  noBoard: { flex: 1, justifyContent: 'center', paddingBottom: PANEL_H },
  unseen: { opacity: 0 },
  ttt: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  turn: { height: TURN_H, fontSize: 28, fontWeight: '900', textAlign: 'center', textAlignVertical: 'center', paddingHorizontal: 16 },
});
