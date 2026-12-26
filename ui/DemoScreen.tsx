import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { MatchSnapshot } from '../framework/match/matchController';
import type { TttView } from '../games/tictactoe/tictactoe';
import type { ProfileName } from '../transport/fake/profiles';
import { createLocalMatch, type LocalMatch } from './demo/localMatch';
import { describeEnd } from './lobbyMessages';

const PROFILES: { name: ProfileName; label: string }[] = [
  { name: 'good', label: 'Good · 30 ms' },
  { name: 'typical', label: 'Typical · 40±25' },
  { name: 'bad', label: 'Bad · 150 ms, 2% loss' },
];

/** Wall-clock pacing interval for the simulated link. The ticks themselves run at 60 Hz. */
const PACE_MS = 8;

type Rtt = { p50: number; p95: number; p99: number };

/**
 * Tic-tac-toe against a simulated second phone. Temporary: replaced by the
 * real lobby once the native RFCOMM transport exists. The game, protocol and
 * turn loop underneath are the real ones — only the radio is FakeTransport.
 */
export function DemoScreen() {
  const [profile, setProfile] = useState<ProfileName>('typical');
  const [generation, setGeneration] = useState(1);
  const [match, setMatch] = useState<LocalMatch | null>(null);
  const [rtt, setRtt] = useState<Rtt | null>(null);

  useEffect(() => {
    const m = createLocalMatch({ profile, seed: (Date.now() ^ (generation * 0x9e3779b9)) >>> 0 || 1 });
    // The match is an external system owned by this effect (created here,
    // disposed in cleanup, so StrictMode remounts get a fresh one); publishing
    // it costs one extra render per new match.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMatch(m);
    const pacer = setInterval(() => m.pace(performance.now()), PACE_MS);
    // Percentiles only — never an average (CLAUDE.md → Logging).
    const stats = setInterval(() => {
      const s = m.hostSession.stats();
      setRtt(s.rttP99 > 0 ? { p50: s.rttP50, p95: s.rttP95, p99: s.rttP99 } : null);
    }, 500);
    return () => {
      clearInterval(pacer);
      clearInterval(stats);
      m.dispose();
    };
  }, [profile, generation]);

  const restart = useCallback(() => setGeneration((g) => g + 1), []);

  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Tic-tac-toe</Text>
      <Text style={styles.subtitle}>Demo: you host, a simulated phone joins over a fake Bluetooth link.</Text>

      <View style={styles.row}>
        {PROFILES.map((p) => (
          <Pressable
            key={p.name}
            onPress={() => setProfile(p.name)}
            style={[styles.chip, p.name === profile && styles.chipOn]}
            accessibilityRole="button"
            accessibilityState={{ selected: p.name === profile }}>
            <Text style={[styles.chipText, p.name === profile && styles.chipTextOn]}>{p.label}</Text>
          </Pressable>
        ))}
      </View>

      {match ? <Board key={`${profile}:${generation}`} match={match} onRestart={restart} /> : null}

      <Text style={styles.stats}>{rtt ? `RTT p50 ${rtt.p50} · p95 ${rtt.p95} · p99 ${rtt.p99} ms` : 'Measuring link…'}</Text>
    </View>
  );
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
  const winLine = view?.winLine ?? [];

  return (
    <View style={styles.boardWrap}>
      <Text style={styles.status}>{statusText(s)}</Text>
      <Text style={styles.score}>
        You {s.score[0]} – {s.score[1]} Friend{view ? `   ·   you are ${view.myMark.toUpperCase()}` : ''}
      </Text>

      <View style={styles.grid}>
        {(view?.cells ?? ['', '', '', '', '', '', '', '', '']).map((mark, i) => (
          <Pressable
            key={i}
            disabled={!canPlay || mark !== ''}
            onPress={() => match.host.submit({ cell: i })}
            style={[styles.cell, winLine.includes(i) && styles.cellWin]}
            accessibilityRole="button"
            accessibilityLabel={`Cell ${i + 1}${mark ? `, ${mark}` : ', empty'}`}>
            <Text style={[styles.mark, mark === view?.myMark ? styles.markMine : styles.markTheirs]}>{mark.toUpperCase()}</Text>
          </Pressable>
        ))}
      </View>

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
      return p.result.kind === 'draw' ? 'Draw!' : p.result.player === s.me ? 'You won!' : 'You lost';
    case 'ended': {
      const m = describeEnd(p.reason);
      return `${m.title}. ${m.body}`;
    }
  }
}

function Button({ label, onPress, disabled, subtle }: { label: string; onPress: () => void; disabled?: boolean; subtle?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[styles.button, subtle && styles.buttonSubtle, disabled && styles.buttonDisabled]}
      accessibilityRole="button">
      <Text style={[styles.buttonText, subtle && styles.buttonTextSubtle]}>{label}</Text>
    </Pressable>
  );
}

const INK = '#1b1f24';
const MUTED = '#5c6670';
const ACCENT = '#2563eb';
const OTHER = '#db2777';

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f6f7f9', paddingHorizontal: 20, paddingTop: 56, alignItems: 'center' },
  title: { fontSize: 28, fontWeight: '700', color: INK },
  subtitle: { fontSize: 13, color: MUTED, textAlign: 'center', marginTop: 4, marginBottom: 16 },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginVertical: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, borderWidth: 1, borderColor: '#cfd5dc', backgroundColor: '#fff' },
  chipOn: { backgroundColor: INK, borderColor: INK },
  chipText: { fontSize: 12, color: INK },
  chipTextOn: { color: '#fff' },
  boardWrap: { alignItems: 'center', marginTop: 12 },
  status: { fontSize: 18, fontWeight: '600', color: INK, textAlign: 'center', minHeight: 48, maxWidth: 320 },
  score: { fontSize: 14, color: MUTED, marginBottom: 12 },
  grid: { width: 300, height: 300, flexDirection: 'row', flexWrap: 'wrap', backgroundColor: '#cfd5dc', gap: 4, padding: 4, borderRadius: 12 },
  cell: { width: 94, height: 94, backgroundColor: '#fff', borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  cellWin: { backgroundColor: '#fef3c7' },
  mark: { fontSize: 48, fontWeight: '700' },
  markMine: { color: ACCENT },
  markTheirs: { color: OTHER },
  button: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10, backgroundColor: ACCENT, marginTop: 8 },
  buttonSubtle: { backgroundColor: 'transparent', borderWidth: 1, borderColor: '#cfd5dc' },
  buttonDisabled: { opacity: 0.5 },
  buttonText: { color: '#fff', fontWeight: '600' },
  buttonTextSubtle: { color: INK },
  stats: { position: 'absolute', bottom: 28, fontSize: 12, color: MUTED, fontVariant: ['tabular-nums'] },
});
