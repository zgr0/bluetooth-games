import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { roundWinner } from '../framework/gameModule';
import type { ProfileName } from '../transport/fake/profiles';
import { Button, Chip, INK, MINE, MUTED, THEIRS } from './controls';
import type { PongHud, PongStatus, PongThread } from './demo/pongHost';
import { PongField } from './games/PongField';
import { HudView } from './hud/DebugHud';
import { strings } from './i18n/strings';
import { describeEnd } from './lobbyMessages';
import { startPong, type PongClient } from './worker/pongClient';

/** "JS load": the JS thread is blocked this long, this often, as a heavy screen would. */
const LOAD_MS = 120;
const LOAD_EVERY_MS = 400;

/** Pong against the bot. Remount (`key`) for another link profile. */
export function PongDemo({ profile }: { profile: ProfileName }) {
  const [thread, setThread] = useState<PongThread>('worker');
  const [load, setLoad] = useState(false);
  useJsLoad(load);
  return (
    <>
      <View style={styles.debugRow}>
        <Chip label="Worker" selected={thread === 'worker'} onPress={() => setThread('worker')} />
        <Chip label="JS thread" selected={thread === 'js'} onPress={() => setThread('js')} />
        <Chip label="JS load" selected={load} onPress={() => setLoad((l) => !l)} />
      </View>
      <Match key={thread} profile={profile} thread={thread} />
    </>
  );
}

/** Keep the JS thread busy, to see what that does to the game on either thread. */
function useJsLoad(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => {
      const end = performance.now() + LOAD_MS;
      while (performance.now() < end);
    }, LOAD_EVERY_MS);
    return () => clearInterval(id);
  }, [on]);
}

const CONNECTING: PongStatus = { phase: { kind: 'connecting' }, me: null, score: [0, 0], points: [0, 0] };

function Match({ profile, thread }: { profile: ProfileName; thread: PongThread }) {
  const [generation, setGeneration] = useState(1);
  const [client, setClient] = useState<PongClient | null>(null);
  const [status, setStatus] = useState(CONNECTING);
  const [hud, setHud] = useState<PongHud | null>(null);

  useEffect(() => {
    const seed = (Date.now() ^ (generation * 0x9e3779b9)) >>> 0 || 1;
    const c = startPong({ profile, seed, thread }, { onStatus: setStatus, onHud: setHud });
    // Owned by this effect: created here, disposed in cleanup.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setClient(c);
    return () => c.dispose();
  }, [profile, thread, generation]);

  const restart = useCallback(() => {
    setStatus(CONNECTING);
    setGeneration((g) => g + 1);
  }, []);

  return (
    <>
      {client ? <Game client={client} s={status} onRestart={restart} /> : null}
      <HudView sample={hud} pace={hud ? { ...hud, label: hud.thread === 'worker' ? 'worker' : 'JS thread' } : undefined} />
    </>
  );
}

function Game({ client, s, onRestart }: { client: PongClient; s: PongStatus; onRestart: () => void }) {
  const me = s.me ?? 0;
  const { points, phase } = s;

  return (
    <>
      <View style={styles.scoreRow}>
        <Text style={styles.score} accessibilityLabel={`Points ${points[me]} to ${points[1 - me]}`}>
          <Text style={{ color: MINE }}>{points[me]}</Text> – <Text style={{ color: THEIRS }}>{points[1 - me]}</Text>
        </Text>
        <Text style={styles.rounds}>
          rounds {s.score[me]} – {s.score[1 - me]}
        </Text>
      </View>

      <PongField
        frame={client.frame}
        me={me}
        active={phase.kind === 'playing'}
        onFinger={client.setFinger}
        label="Pong field"
        style={styles.room}>
        {phase.kind === 'playing' ? null : (
          <View style={styles.overlay} pointerEvents="box-none">
            <View style={styles.card}>
              <Text style={styles.status}>{statusText(s)}</Text>
              {phase.kind === 'round_over' ? (
                <Button
                  label={phase.localRematch ? 'Waiting for friend…' : 'Rematch'}
                  disabled={phase.localRematch}
                  onPress={() => client.rematch()}
                />
              ) : null}
              {phase.kind === 'ended' ? <Button label="New match" onPress={onRestart} /> : null}
            </View>
          </View>
        )}
      </PongField>
    </>
  );
}

function statusText(s: PongStatus): string {
  const p = s.phase;
  switch (p.kind) {
    case 'connecting':
      return 'Connecting…';
    case 'lobby':
      return 'Connected. Starting…';
    case 'playing':
      return '';
    case 'round_over':
      return roundWinner(p.result) === null ? 'Draw!' : roundWinner(p.result) === s.me ? 'You won!' : 'You lost';
    case 'ended': {
      const m = describeEnd(p.reason, strings('en'));
      return `${m.title}. ${m.body}`;
    }
  }
}

const styles = StyleSheet.create({
  debugRow: { flexDirection: 'row', gap: 8, marginVertical: 6 },
  scoreRow: { alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 },
  score: { fontSize: 26, fontWeight: '700', color: MUTED, fontVariant: ['tabular-nums'] },
  rounds: { fontSize: 13, color: MUTED },
  // The bottom margin keeps the field clear of the debug HUD.
  room: { flex: 1, alignSelf: 'stretch', marginBottom: 114 },
  overlay: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  card: { backgroundColor: '#fff', borderRadius: 14, paddingHorizontal: 22, paddingVertical: 16, alignItems: 'center', maxWidth: 280 },
  status: { fontSize: 18, fontWeight: '600', color: INK, textAlign: 'center' },
});
