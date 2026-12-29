import { useCallback, useLayoutEffect, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, Share, StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';

import { colorOf, EMPTY, fromOf, kindOf, pieceOf, toOf } from '../../games/chess/board';
import type { ChessIntent, ChessView } from '../../games/chess/chess';
import { movePairs, squareName } from '../../games/chess/notation';
import { Action, INK, LINE, MINE, MUTED, THEIRS } from '../controls';
import { useStrings } from '../i18n/useStrings';
import { nameShown } from '../nameShown';
import { useShell } from '../shell/store';
import { Tap } from '../Tap';
import { ChessGrid, Piece } from './ChessGrid';
import { clockText, endText, pgnFor } from './chessText';
import { NOTHING, pickOn, promote, PROMOTIONS, targetsOf, touch, type Pick } from './chessTouch';

const TITLE_H = 48;
const MOVES_H = 48;
const BUTTONS_H = 84;

/** Seconds from which a clock is shown as urgent. */
const URGENT = 30;

/** Chess, with or without a clock. Touch a piece, then where it goes. */
export function ChessGame({ view, gameId, clock, active }: {
  view: ChessView | null;
  gameId: number;
  /** Whole seconds left, by PlayerIndex. */
  clock: readonly [number, number] | null;
  active: boolean;
}) {
  const s = useStrings();
  const over = useShell((x) => x.result !== null);
  const me = useShell((x) => x.view.room?.me ?? 0);
  const { send } = useShell.getState();
  const { width } = useWindowDimensions();
  const [height, setHeight] = useState(0);
  const onLayout = useCallback((e: LayoutChangeEvent) => setHeight(e.nativeEvent.layout.height), []);
  const [picked, setPicked] = useState<Pick>(NOTHING);
  /** Asked whether they really mean to resign. */
  const [resigning, setResigning] = useState(false);

  // Nothing of a round is left for the next one. While rendering, so that it is never on screen.
  const [wasOver, setWasOver] = useState(over);
  if (over !== wasOver) {
    setWasOver(over);
    setPicked(NOTHING);
    setResigning(false);
  }

  // For a function that stays the same: see ChessGrid.
  const now = useRef({ view, picked, canMove: false });
  const canMove = active && !over && view?.isMyTurn === true;
  useLayoutEffect(() => {
    now.current = { view, picked, canMove };
  });
  const onSquare = useCallback(
    (square: number) => {
      const { view: v, picked: p, canMove: can } = now.current;
      if (v === null || !can) return;
      const { pick, move } = touch(v, p, square);
      setPicked(pick);
      if (move !== 0) send({ type: 'move', intent: { kind: 'move', move } satisfies ChessIntent });
    },
    [send]
  );

  // Not before onLayout has told how large it can be, and before the first round there is no board.
  if (view === null || height === 0) return <View style={styles.page} onLayout={onLayout} />;

  const say = (intent: ChessIntent) => {
    setResigning(false);
    setPicked(NOTHING);
    send({ type: 'move', intent });
  };
  const pick = canMove ? pickOn(view, picked) : NOTHING;
  const targets = targetsOf(view, pick);
  const side = Math.max(0, Math.floor(Math.min(width - 8, height - TITLE_H - MOVES_H - BUTTONS_H) / 8));
  const live = active && !over;
  const asks = !live ? null : pick.to >= 0 ? 'promotion' : resigning ? 'resign' : view.offer === 'theirs' ? 'offer' : null;

  const turn = view.isMyTurn ? s.yourTurn : s.friendsTurn;
  const title =
    view.end !== null
      ? endText(view.end, s)
      : asks === 'promotion'
        ? s.chess.promoteTo
        : asks === 'resign'
          ? s.chess.resignSure
          : asks === 'offer'
            ? s.chess.friendOffers
            : view.offer === 'mine'
              ? s.chess.offered
              : view.check >= 0
                ? `${s.chess.check} ${turn}`
                : turn;
  const color = view.end !== null ? INK : asks === 'offer' ? THEIRS : asks !== null || view.isMyTurn ? MINE : THEIRS;

  const label = (square: number) => {
    const piece = view.board[square]!;
    const name = squareName(square);
    const what =
      piece === EMPTY ? s.chess.square.empty(name) : s.chess.square[colorOf(piece) === view.myColor ? 'mine' : 'theirs'](name, s.chess.pieces[kindOf(piece)]!);
    return targets.includes(square) ? `${what}, ${s.chess.canGo}` : what;
  };
  return (
    <View style={styles.page} onLayout={onLayout}>
      <View style={styles.top}>
        {clock === null ? null : <Clock seconds={clock[me]} color={MINE} runs={view.end === null && view.isMyTurn} label={s.chess.myTime} />}
        <Text style={[styles.title, { color }]} maxFontSizeMultiplier={1.3} numberOfLines={2} adjustsFontSizeToFit accessibilityLiveRegion="polite">
          {title}
        </Text>
        {clock === null ? null : <Clock seconds={clock[me === 0 ? 1 : 0]} color={THEIRS} runs={view.end === null && !view.isMyTurn} label={s.chess.friendsTime} />}
      </View>
      <Moves view={view} gameId={gameId} />
      <ChessGrid
        side={side}
        board={view.board}
        myColor={view.myColor}
        last={view.last < 0 ? [] : [fromOf(view.last), toOf(view.last)]}
        check={view.check}
        picked={pick.from}
        targets={targets}
        label={label}
        onPress={onSquare}
      />
      <View style={styles.buttons}>
        {asks === 'promotion' ? (
          PROMOTIONS.map((kind) => (
            <Tap
              key={kind}
              onPress={() => say({ kind: 'move', move: promote(view, pick, kind) })}
              style={({ pressed }) => [styles.choice, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel={s.chess.pieces[kind]}>
              <Piece piece={pieceOf(kind, view.myColor)} size={52} />
            </Tap>
          ))
        ) : asks === 'resign' ? (
          // Cancel is where the button was that asked: a double tap on it must not resign.
          <>
            <Choice label={s.chess.resign} look="solid" color={THEIRS} onPress={() => say({ kind: 'resign' })} />
            <Choice label={s.cancel} look="soft" color={MUTED} onPress={() => setResigning(false)} />
          </>
        ) : asks === 'offer' ? (
          // It may come just as the player taps here. Accept is where they would offer a draw themselves, and Decline does no harm.
          <>
            <Choice label={s.chess.accept} look="solid" color={MINE} onPress={() => say({ kind: 'draw' })} />
            <Choice label={s.chess.decline} look="soft" color={INK} onPress={() => say({ kind: 'decline' })} />
          </>
        ) : (
          <>
            <Choice label={s.chess.offerDraw} look="soft" color={MINE} disabled={!live || !view.mayOffer} onPress={() => say({ kind: 'draw' })} />
            <Choice label={s.chess.resign} look="soft" color={INK} disabled={!live} onPress={() => setResigning(true)} />
          </>
        )}
      </View>
    </View>
  );
}

function Choice(props: Omit<Parameters<typeof Action>[0], 'tight'>) {
  return (
    <View style={styles.button}>
      <Action tight {...props} />
    </View>
  );
}

function Clock({ seconds, color, runs, label }: { seconds: number; color: string; runs: boolean; label: string }) {
  const text = clockText(seconds);
  return (
    <View style={[styles.clock, { borderColor: color }, runs && { backgroundColor: color }]} accessible accessibilityLabel={`${label}: ${text}`}>
      <Text style={[styles.time, { color: runs ? '#fff' : color }, seconds <= URGENT && styles.urgent]} maxFontSizeMultiplier={1} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

/** Every move so far, the latest in sight, and the way to take them out of the app. */
function Moves({ view, gameId }: { view: ChessView; gameId: number }) {
  const s = useStrings();
  const me = useShell((x) => x.settings.nickname);
  const friend = useShell((x) => x.view.room?.peer?.nickname ?? '');
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const share = () => {
    const message = pgnFor(view, gameId, nameShown(me) || s.noName, nameShown(friend) || s.noName, new Date());
    Share.share({ message }).catch(() => {}); // nothing to tell: Android has shown its own message, if any
  };
  const none = view.sans.length === 0;
  return (
    <View style={styles.moves}>
      <ScrollView
        ref={list}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.list}
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}>
        <Text style={[styles.sans, none && styles.none]} maxFontSizeMultiplier={1.2}>
          {none ? s.chess.noMoves : movePairs(view.sans).join('   ')}
        </Text>
      </ScrollView>
      {none ? null : (
        <Tap onPress={share} style={({ pressed }) => [styles.share, pressed && styles.pressed]} accessibilityRole="button" accessibilityLabel={s.chess.shareLabel}>
          <Text style={styles.shareText} maxFontSizeMultiplier={1.2}>
            {s.chess.share}
          </Text>
        </Tap>
      )}
    </View>
  );
}

// No lineHeight where maxFontSizeMultiplier is used: it grows with the text size all the same.
const styles = StyleSheet.create({
  page: { flex: 1, alignItems: 'center' },
  top: { height: TITLE_H, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10 },
  title: { flex: 1, fontSize: 24, fontWeight: '900', textAlign: 'center', textAlignVertical: 'center' },
  clock: { minWidth: 76, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 12, borderWidth: 2, alignItems: 'center' },
  time: { fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] },
  urgent: { textDecorationLine: 'underline' },
  moves: { height: MOVES_H, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', paddingLeft: 12, paddingRight: 4 },
  list: { alignItems: 'center', paddingRight: 8 },
  sans: { fontSize: 17, fontWeight: '700', color: INK },
  none: { fontWeight: '400', color: MUTED },
  share: { minHeight: 48, minWidth: 48, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center' },
  shareText: { fontSize: 16, fontWeight: '800', color: MINE },
  // Near the thumb, as on every page.
  buttons: { marginTop: 'auto', height: BUTTONS_H, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
  button: { flex: 1 },
  choice: { flex: 1, height: 68, borderRadius: 18, borderWidth: 3, borderColor: LINE, backgroundColor: '#dfe6ef', alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },
});
