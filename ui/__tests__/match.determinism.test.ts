import { describe, expect, it } from 'vitest';

import { matchPair } from '../../framework/__tests__/matchHarness';
import { replay } from '../../framework/sim/replay';
import { xorshift32 } from '../../framework/sim/xorshift32';
import { tictactoe } from '../../games/tictactoe/tictactoe';
import type { ProfileName } from '../../transport/fake/profiles';

// End to end: tic-tac-toe host + guest MatchControllers over FakeTransport,
// driven by 60 Hz TickLoops, under each latency profile. Lives in ui/ because
// ui/ is the composition root — games/ may not touch transport/, framework/
// may not touch games/. Part of `npm run test:determinism`: keep it fast.

const PROFILES: ProfileName[] = ['good', 'typical', 'bad'];

describe('tic-tac-toe over FakeTransport', () => {
  it.each(PROFILES)('%s: both phones hold identical state after every commit, across rematches', (profile) => {
    const m = matchPair({ host: tictactoe, options: profile, seed: 11 });
    let r = 0xc0ffee;
    let compared = 0;
    // Random legal-or-not taps from whoever's turn it is; compare hashes
    // whenever both sides have applied the same number of commits.
    const each = () => {
      for (const c of [m.host, m.guest]) {
        const s = c.snapshot();
        if (s.phase.kind !== 'playing' || !s.view?.isMyTurn || s.awaitingHost) continue;
        r = xorshift32(r);
        c.submit({ cell: r % 9 }); // occupied cells are refused locally, that's fine
      }
      if (m.host.commitLog().length === m.guest.commitLog().length && m.host.snapshot().phase.kind === m.guest.snapshot().phase.kind) {
        expect(m.guest.stateHash()).toBe(m.host.stateHash());
        compared++;
      }
    };

    const outcomes: string[] = [];
    for (let round = 0; round < 3; round++) {
      const over = () => m.host.snapshot().phase.kind === 'round_over' && m.guest.snapshot().phase.kind === 'round_over';
      expect(m.runUntil(over, 30_000, each), `round ${round}`).toBe(true);
      expect(m.guest.commitLog()).toEqual(m.host.commitLog());
      // The host's commit log is a replay log: two fresh sims land on the same hash.
      const log = m.host.commitLog();
      expect(replay(tictactoe, m.host.roundSeed(), log, log.at(-1)!.tick + 1)).toBe(m.host.stateHash());
      outcomes.push(m.host.snapshot().view!.outcome);

      m.host.requestRematch();
      m.guest.requestRematch();
      expect(m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 5000)).toBe(true);
    }
    expect(compared).toBeGreaterThan(20);
    expect(outcomes).toHaveLength(3);
    expect(m.hostSession.failure()).toBeNull();
    expect(m.guestSession.failure()).toBeNull();
    expect(m.hostSession.stats().maxQueueDepth).toBeLessThanOrEqual(1);
  });
});
