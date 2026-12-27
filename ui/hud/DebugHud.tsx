import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import { HudSampler, type HudLink, type HudMatch, type HudSample } from './hudSampler';
import type { TickGapSample } from './tickGaps';

/** Same cadence as the BTGAME_METRIC line, so screen and logcat can be compared. */
const REFRESH_MS = 1000;

/** Samples a match on this thread. Remount (`key`) for a new match. */
export function DebugHud({ session, match }: { session: { stats(): Readonly<HudLink> }; match: { stats(): HudMatch } }) {
  const [s, setS] = useState<HudSample | null>(null);
  useEffect(() => {
    const sampler = new HudSampler(session, match);
    const id = setInterval(() => setS(sampler.sample(performance.now())), REFRESH_MS);
    return () => clearInterval(id);
  }, [session, match]);
  return <HudView sample={s} />;
}

/** Live link numbers over the game. Tap to collapse; the screen can then settle (`npm run tap` needs that to read it). */
export function HudView({ sample: s, pace }: { sample: HudSample | null; pace?: TickGapSample & { label: string } }) {
  const [open, setOpen] = useState(true);
  return (
    <Pressable
      onPress={() => setOpen((o) => !o)}
      style={styles.hud}
      accessibilityRole="button"
      accessibilityLabel={open ? 'Hide debug HUD' : 'Show debug HUD'}>
      {!open || s === null ? (
        <Text style={styles.line}>{open ? 'HUD: measuring…' : 'HUD'}</Text>
      ) : (
        <>
          {/* Percentiles only, never an average (CLAUDE.md → Logging). */}
          <Text style={styles.line}>
            rtt p50/p95/p99 {s.rttP50}/{s.rttP95}/{s.rttP99} ms · jitter {s.jitter} ms
          </Text>
          <Text style={styles.line}>
            {/* The coalescer must hold at most one frame: a peak above 1 is a bug, not a slow link. */}
            <Text style={s.maxQueueDepth > 1 && styles.bad}>
              queue {s.queueDepth} (peak {s.maxQueueDepth})
            </Text>{' '}
            · rollbacks {s.rollbacks} · tick {s.tick}
          </Text>
          <Text style={styles.line}>
            sent {s.sent} ({s.sentPerSec ?? '–'}/s) · received {s.received} ({s.receivedPerSec ?? '–'}/s, {s.lost} lost)
          </Text>
          {pace ? (
            <Text style={styles.line}>
              {pace.label}: ms between ticks p50/p99/max {pace.gapP50}/{pace.gapP99}/{pace.gapMax}
            </Text>
          ) : null}
        </>
      )}
    </Pressable>
  );
}

// Few short lines on purpose: on a 360 dp wide phone a taller HUD covers the buttons.
const styles = StyleSheet.create({
  hud: { position: 'absolute', bottom: 24, left: 8, right: 8, padding: 8, borderRadius: 8, backgroundColor: '#1b1f24' },
  line: { fontSize: 11, lineHeight: 16, color: '#e6edf3', fontVariant: ['tabular-nums'] },
  bad: { color: '#ff7b72', fontWeight: '700' },
});
