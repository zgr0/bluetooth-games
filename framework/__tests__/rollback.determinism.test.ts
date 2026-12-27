import { describe, expect, it } from 'vitest';

import type { LinkOptions, ProfileName } from '../../transport/fake/profiles';
import { realtimePair } from './realtimeHarness';

// Part of `npm run test:determinism`, which the edit hook runs on every save:
// 500 ticks per profile here, long matches over many seeds in `:full`.

const FULL = import.meta.env.MODE === 'full';
const BAD: Partial<LinkOptions> = { rttMs: 150, jitterMs: 50, dropRate: 0.02, reorder: true };
const LINKS: [string, ProfileName | Partial<LinkOptions>][] = [
  ['good', 'good'],
  ['typical', 'typical'],
  ['bad + reorder', BAD],
];

describe('rollback determinism', () => {
  it.each(LINKS)('%s: host, guest and a plain replay agree on every tick', (_, options) => {
    const ticks = FULL ? 10_000 : 500;
    for (let seed = 1; seed <= (FULL ? 20 : 1); seed++) {
      const m = realtimePair({ options, seed, driftPpm: (seed % 5) * 100 - 200 });
      expect(m.runTicks(ticks), `seed ${seed}`).toBe(true);
      expect(m.verdict(ticks), `seed ${seed}`).toMatchObject({ hostDiff: -1, guestDiff: -1, ticks });
      for (const p of m.phones) expect(p.ctl.stats().maxRollback).toBeLessThanOrEqual(8);
    }
  });
});
