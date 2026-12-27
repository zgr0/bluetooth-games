import { describe, expect, it } from 'vitest';

import { PONG } from '../../games/pong/pong';
import type { ProfileName } from '../../transport/fake/profiles';
import { createLocalPong, type LocalPong } from '../demo/localPong';

/** Pace the match like the screen does: once per frame of a 60 Hz display. */
function runUntil(m: LocalPong, startMs: number, maxMs: number, done: () => boolean, each?: () => void): number {
  let t = startMs;
  for (const end = startMs + maxMs; t < end && !done(); t += 1000 / 60) {
    m.pace(t);
    each?.();
  }
  return t;
}

/** The human: chases the ball and never misses. */
const chase = (m: LocalPong) => () => {
  const s = m.player.view();
  if (s !== null) m.player.setInput({ x: s[PONG.BALL_X]! / 65536 });
};

describe('on-device demo: pong against the bot', () => {
  it.each<ProfileName>(['good', 'typical', 'bad'])('%s: rounds finish, the bot returns balls and accepts rematches', (profile) => {
    const lines: string[] = [];
    const m = createLocalPong({ profile, seed: 3, onMetric: (l) => lines.push(l) });
    let t = 1_000_000;
    let returns = 0;
    let vy = 0;
    const watch = () => {
      chase(m)();
      const s = m.player.confirmedView();
      if (s === null) return;
      // Away from the player, then back toward them, in play: the bot hit it.
      if (vy < 0 && s[PONG.VY]! > 0 && s[PONG.SERVE_IN] === 0) returns++;
      vy = s[PONG.VY]!;
    };
    for (let round = 0; round < 2; round++) {
      t = runUntil(m, t, 400_000, () => m.player.snapshot().phase.kind === 'round_over', watch);
      const p = m.player.snapshot().phase;
      expect(p).toMatchObject({ kind: 'round_over', round, result: { kind: 'win', player: 0 } });
      expect(m.player.requestRematch()).toBe(true);
      t = runUntil(m, t, 5000, () => m.player.snapshot().phase.kind === 'playing');
      expect(m.player.snapshot().phase).toEqual({ kind: 'playing', round: round + 1 });
    }
    expect(returns).toBeGreaterThan(3);
    expect(m.session.failure()).toBeNull();
    // The metric line carries the round's tick and the running rollback count.
    expect(lines.length).toBeGreaterThan(20);
    expect(Number(/ rollbacks=(\d+) /.exec(lines.at(-1)!)![1])).toBeGreaterThan(0);
    m.dispose();
    m.dispose();
    expect(m.session.state()).toBe('closed');
  });

  it('a player who does nothing loses, and leaving ends the demo', () => {
    const m = createLocalPong({ profile: 'good', seed: 1 });
    const t = runUntil(m, 0, 400_000, () => m.player.snapshot().phase.kind === 'round_over');
    expect(m.player.snapshot().phase).toMatchObject({ result: { kind: 'win', player: 1 } });
    m.player.leave();
    runUntil(m, t, 1000, () => false);
    expect(m.player.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'left' } });
    m.dispose();
  });
});
