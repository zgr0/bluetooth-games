/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

import { realtimePairOf } from '../../framework/__tests__/realtimeHarness';
import { pongBot } from '../../games/pong/bot';
import { pong } from '../../games/pong/pong';
import type { LinkOptions, ProfileName } from '../../transport/fake/profiles';

// End to end: two phones play Pong through the whole stack over FakeTransport,
// each with its own clock and 60 Hz TickLoop. Lives in ui/ because games/ may
// not touch transport/. Part of `npm run test:determinism`: keep it fast.

const FULL = import.meta.env.MODE === 'full';
const LINKS: [string, ProfileName | Partial<LinkOptions>][] = [
  ['good', 'good'],
  ['typical', 'typical'],
  ['bad + reorder', { rttMs: 150, jitterMs: 50, dropRate: 0.02, reorder: true }],
];

describe('pong over FakeTransport', () => {
  it.each(LINKS)('%s: host, guest and a plain replay agree on every tick, with real rollbacks', (_, options) => {
    const ticks = FULL ? 1500 : 500;
    for (let seed = 1; seed <= (FULL ? 50 : 1); seed++) {
      const m = realtimePairOf({ game: pong, bot: pongBot, options, seed, driftPpm: (seed % 5) * 100 - 200 });
      expect(m.runTicks(ticks), `seed ${seed}`).toBe(true);
      expect(m.verdict(ticks), `seed ${seed}`).toMatchObject({ hostDiff: -1, guestDiff: -1, ticks });
      for (const p of m.phones) {
        const s = p.ctl.stats();
        // Proves the guesses were wrong at times and got corrected.
        expect(s.rollbacks).toBeGreaterThan(20);
        expect(s.maxRollback).toBeLessThanOrEqual(8);
      }
    }
  });
});
