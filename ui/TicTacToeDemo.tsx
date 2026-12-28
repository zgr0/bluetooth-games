import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { roundWinner } from '../framework/gameModule';
import type { MatchSnapshot } from '../framework/match/matchController';
import type { TttView } from '../games/tictactoe/tictactoe';
import type { ProfileName } from '../transport/fake/profiles';
import { Button, INK, MUTED } from './controls';
import { createLocalMatch, type LocalMatch } from './demo/localMatch';
import { TttBoard } from './games/TttBoard';
import { DebugHud } from './hud/DebugHud';
import { logMetric } from './hud/logMetric';
import { strings } from './i18n/strings';
import { describeEnd } from './lobbyMessages';

/** Wall-clock pacing interval for the simulated link. The ticks themselves run at 60 Hz. */
const PACE_MS = 8;

/** Tic-tac-toe against the bot. Remount (`key`) for another link profile. */
export function TicTacToeDemo({ profile }: { profile: ProfileName }) {
  const [generation, setGeneration] = useState(1);
  const [match, setMatch] = useState<LocalMatch | null>(null);

  useEffect(() => {
    const m = createLocalMatch({ profile, seed: (Date.now() ^ (generation * 0x9e3779b9)) >>> 0 || 1, onMetric: logMetric });
    // The match is an external system owned by this effect (created here,
    // disposed in cleanup, so StrictMode remounts get a fresh one); publishing
    // it costs one extra render per new match.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMatch(m);
    const pacer = setInterval(() => m.pace(performance.now()), PACE_MS);
    return () => {
      clearInterval(pacer);
      m.dispose();
    };
  }, [profile, generation]);

  const restart = useCallback(() => setGeneration((g) => g + 1), []);

  if (match === null) return null;
  return (
    <>
      <Board key={generation} match={match} onRestart={restart} />
      <Hud key={`hud:${generation}`} match={match} />
    </>
  );
}

function Hud({ match }: { match: LocalMatch }) {
  const source = useMemo(() => ({ stats: match.matchStats }), [match]);
  return <DebugHud session={match.hostSession} match={source} />;
}

function useSnapshot(match: LocalMatch): MatchSnapshot<TttView> {
  const subscribe = useCallback((cb: () => void) => match.host.onChange(cb), [match]);
  const get = useCallback(() => match.host.snapshot(), [match]);
  return useSyncExternalStore(subscribe, get, get);
}

function Board({ match, onRestart }: { match: LocalMatch; onRestart: () => void }) {
  const s = useSnapshot(match);
  const view = s.view;
  const phase = s.phase;
  const canPlay = phase.kind === 'playing' && view !== null && view.isMyTurn && !s.awaitingHost;

  return (
    <View style={styles.boardWrap}>
      <Text style={styles.status}>{statusText(s)}</Text>
      <Text style={styles.score}>
        You {s.score[0]} – {s.score[1]} Friend{view ? `   ·   you are ${view.myMark.toUpperCase()}` : ''}
      </Text>

      <TttBoard
        view={view}
        size={300}
        canMove={canPlay}
        onMove={(cell) => match.host.submit({ cell })}
        label={(cell, mark) => `Cell ${cell}, ${mark || 'empty'}`}
      />

      <View style={styles.row}>
        {phase.kind === 'round_over' ? (
          <Button
            label={phase.localRematch ? 'Waiting for friend…' : phase.peerRematch ? 'Rematch (friend is ready)' : 'Rematch'}
            disabled={phase.localRematch}
            onPress={() => match.host.requestRematch()}
          />
        ) : null}
        {phase.kind === 'ended' ? (
          <Button label="New match" onPress={onRestart} />
        ) : (
          <Button label="Leave" onPress={() => match.host.leave()} subtle />
        )}
      </View>
    </View>
  );
}

function statusText(s: MatchSnapshot<TttView>): string {
  const p = s.phase;
  switch (p.kind) {
    case 'connecting':
      return 'Connecting…';
    case 'lobby':
      return 'Connected. Starting…';
    case 'playing':
      if (s.awaitingHost) return 'Sending your move…';
      return s.view?.isMyTurn ? 'Your turn' : "Friend's turn";
    case 'round_over':
      return roundWinner(p.result) === null ? 'Draw!' : roundWinner(p.result) === s.me ? 'You won!' : 'You lost';
    case 'ended': {
      const m = describeEnd(p.reason, strings('en'));
      return `${m.title}. ${m.body}`;
    }
  }
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginVertical: 8 },
  boardWrap: { alignItems: 'center', marginTop: 12 },
  status: { fontSize: 18, fontWeight: '600', color: INK, textAlign: 'center', minHeight: 48, maxWidth: 320 },
  score: { fontSize: 14, color: MUTED, marginBottom: 12 },
});
