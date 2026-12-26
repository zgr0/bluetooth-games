import { describe, expect, it } from 'vitest';

import type { ProfileName } from '../../transport/fake/profiles';
import { createLocalMatch, MAX_CATCH_UP_MS, type LocalMatch } from '../demo/localMatch';

/** Pace the match like the screen does: a wall-clock timer every 16 ms. */
function runFor(m: LocalMatch, startMs: number, ms: number, each?: () => void): number {
  let t = startMs;
  for (const end = startMs + ms; t < end; t += 16) {
    m.pace(t);
    each?.();
  }
  return t;
}

/** The human: taps the first free cell whenever it is their turn. */
function human(m: LocalMatch) {
  return () => {
    const s = m.host.snapshot();
    if (s.phase.kind !== 'playing' || !s.view?.isMyTurn) return;
    m.host.submit({ cell: s.view.cells.indexOf('') });
  };
}

describe('on-device demo: player vs simulated phone', () => {
  it.each<ProfileName>(['good', 'typical', 'bad'])('%s: rounds finish, the bot plays and accepts rematches', (profile) => {
    const m = createLocalMatch({ profile, seed: 3, botThinkMs: 300 });
    let t = runFor(m, 1_000_000, 3000);
    expect(m.host.snapshot().phase.kind).toBe('playing');

    for (let round = 0; round < 3; round++) {
      t = runFor(m, t, 20_000, human(m));
      const hp = m.host.snapshot().phase;
      expect(hp).toMatchObject({ kind: 'round_over', round });
      expect(m.guest.stateHash()).toBe(m.host.stateHash());
      // The bot already asked for a rematch; the player's request starts it.
      expect(hp.kind === 'round_over' && hp.peerRematch).toBe(true);
      expect(m.host.requestRematch()).toBe(true);
      t = runFor(m, t, 1000);
      expect(m.host.snapshot().phase).toEqual({ kind: 'playing', round: round + 1 });
    }
    expect(m.hostSession.failure()).toBeNull();
    m.dispose();
    m.dispose();
    expect(m.hostSession.state()).toBe('closed');
  });

  it('a long pause (app backgrounded) is skipped, not replayed', () => {
    const m = createLocalMatch({ profile: 'good', seed: 1 });
    runFor(m, 0, 2000);
    const before = m.now();
    m.pace(10 * 60_000); // ten minutes later
    expect(m.now() - before).toBeLessThanOrEqual(MAX_CATCH_UP_MS);
    // Both simulated phones paused together: the link is still up.
    expect(m.hostSession.state()).toBe('established');
    runFor(m, 10 * 60_000 + 16, 1000);
    expect(m.hostSession.failure()).toBeNull();
    m.dispose();
    m.pace(20 * 60_000);
  });

  it('leaving ends the demo for both sides', () => {
    const m = createLocalMatch({ profile: 'typical', seed: 2 });
    const t = runFor(m, 0, 3000);
    m.host.leave();
    runFor(m, t, 1000);
    expect(m.host.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'left' } });
    expect(m.guest.snapshot().phase).toEqual({ kind: 'ended', reason: { kind: 'peer_left' } });
  });
});
