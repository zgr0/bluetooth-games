import { useEffect, useRef, useState, type RefObject } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import type { GameResult, PlayerIndex } from '../../framework/gameModule';
import { Action, INK, MINE, MUTED, THEIRS } from '../controls';
import type { Strings } from '../i18n/strings';
import { useStrings } from '../i18n/useStrings';
import { friendGone, panelFor, secondsLeft } from '../shell/roomShown';
import { useShell } from '../shell/store';
import { isRoomy } from './Page';

/** Largest text would push the card over the whole board. */
const MAX_SCALE = 1.4;

/**
 * Between two rounds, and after the last one. It hangs from the bottom of the
 * board, so whatever its texts do, its buttons stay under the thumb.
 */
export function SeriesPanel() {
  const s = useStrings();
  const view = useShell((x) => x.view);
  const result = useShell((x) => x.result);
  const roomy = isRoomy(useWindowDimensions());
  const { back, send } = useShell.getState();
  // Kept here, because the overlay takes the panel away for a while and Countdown with it.
  const since = useRef(0);
  useEffect(() => {
    since.current = performance.now();
  }, [result]);
  const kind = panelFor(view, result);
  const { room, game } = view;
  if (kind === null || room === null) return null;

  const { me, series, rematch } = room;
  const gone = friendGone(view);
  const won = winner(kind === 'decided' ? series.winner : null, result) === me;
  const title = kind === 'decided' ? (won ? s.matchWon : s.matchLost) : roundTitle(result, me, s);
  const color = kind === 'next' && result?.kind === 'draw' ? INK : won ? MINE : THEIRS;
  const phase = game?.phase;
  const ready = phase?.kind === 'round_over' && phase.localRematch;
  // Until the friend is back, or a new match has taken this one's place.
  const waits = gone || phase?.kind === 'ended';
  return (
    <View style={styles.place} pointerEvents="box-none">
      <View style={[styles.card, { borderColor: color }]}>
        <Text style={[styles.title, { color }]} maxFontSizeMultiplier={MAX_SCALE} accessibilityRole="header" accessibilityLiveRegion="polite">
          {title}
        </Text>
        {/* The header has it too. On a small screen the winning line is worth more. */}
        {roomy ? (
          <Text
            style={styles.score}
            maxFontSizeMultiplier={1.2}
            accessibilityLabel={`${s.score}: ${s.scoreSpoken(series.wins[me], series.wins[1 - me]!)}`}>
            <Text style={{ color: MINE }}>{series.wins[me]}</Text> – <Text style={{ color: THEIRS }}>{series.wins[1 - me]}</Text>
          </Text>
        ) : null}
        {kind === 'next' ? (
          <>
            {ready || waits ? <Line text={s.waitingForFriend} /> : <Countdown since={since} />}
            <Action label={s.nextRound} look="solid" color={MINE} disabled={ready || waits} onPress={() => send({ type: 'next_round' })} />
          </>
        ) : (
          <>
            <Line text={rematch.local || gone ? s.waitingForFriend : rematch.peer ? s.friendWantsRematch : ''} />
            <Action label={s.rematch} look="solid" color={MINE} disabled={rematch.local || waits} onPress={() => send({ type: 'rematch' })} />
            {/* It says what back() does. PressGuard does not hear of the change: both are the
                way out, and the friend is lost either way. */}
            <Action label={gone ? s.leave : s.backToLobby} look="quiet" color={INK} onPress={back} />
          </>
        )}
      </View>
    </View>
  );
}

/** Who has won what the panel is about, if anybody has. */
function winner(match: PlayerIndex | null, round: GameResult | null): PlayerIndex | null {
  if (match !== null) return match;
  return round?.kind === 'win' ? round.player : null;
}

function roundTitle(r: GameResult | null, me: PlayerIndex, s: Strings): string {
  if (r?.kind !== 'win') return s.roundDraw;
  return r.player === me ? s.roundWon : s.roundLost;
}

function Line({ text }: { text: string }) {
  return (
    <Text style={styles.line} maxFontSizeMultiplier={MAX_SCALE} accessibilityLiveRegion="polite">
      {text}
    </Text>
  );
}

/**
 * Counts from when the round's end came on screen. Only for show: the room starts
 * the round. No live region, or a screen reader would read out every second.
 */
function Countdown({ since }: { since: RefObject<number> }) {
  const s = useStrings();
  const [left, setLeft] = useState(() => secondsLeft(0));
  useEffect(() => {
    const id = setInterval(() => setLeft(secondsLeft(performance.now() - since.current)), 100);
    return () => clearInterval(id);
  }, [since]);
  return (
    <Text style={styles.line} maxFontSizeMultiplier={MAX_SCALE}>
      {s.nextRoundIn(left)}
    </Text>
  );
}

// No lineHeight where maxFontSizeMultiplier is used: it grows with the text size all the same.
const styles = StyleSheet.create({
  place: { ...StyleSheet.absoluteFill, justifyContent: 'flex-end', paddingHorizontal: 16, paddingBottom: 8 },
  card: { backgroundColor: '#fff', borderRadius: 22, borderWidth: 3, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 14 },
  title: { fontSize: 24, fontWeight: '900', textAlign: 'center' },
  score: { fontSize: 52, fontWeight: '900', color: MUTED, textAlign: 'center', fontVariant: ['tabular-nums'] },
  line: { fontSize: 17, minHeight: 24, color: MUTED, textAlign: 'center', marginBottom: 8, fontVariant: ['tabular-nums'] },
});
