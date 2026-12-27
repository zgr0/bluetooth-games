import { describe, expect, it } from 'vitest';

import { realtimePair } from './realtimeHarness';

// The acceptance test for rollback. Named so that it runs in `npm test` but
// not in `npm run test:determinism`, which the edit hook runs on every save.

const TICKS = 10_000;

describe('rollback acceptance: 10,000 ticks, 150 ms, 2% loss, reorder', () => {
  it('both phones end on the hash a plain replay gives, within every bound', () => {
    // 200 ppm is several times a real crystal: 2 ticks over this match.
    const m = realtimePair({ options: { rttMs: 150, jitterMs: 50, dropRate: 0.02, reorder: true }, seed: 2026, driftPpm: 200 });
    expect(m.runTicks(TICKS)).toBe(true);
    const elapsedTicks = Math.floor(((m.sched.now() - m.host.startedAt) * 60) / 1000);

    expect(m.verdict(TICKS)).toMatchObject({ hostDiff: -1, guestDiff: -1, ticks: TICKS });
    expect(m.host.rec.hashes[TICKS - 1]).toBe(m.guest.rec.hashes[TICKS - 1]);

    for (const p of m.phones) {
      const s = p.ctl.stats();
      expect(p.ctl.snapshot().phase.kind).toBe('playing');
      expect(s.maxRollback).toBeLessThanOrEqual(8);
      expect(p.maxUnacked).toBeLessThanOrEqual(24);
      expect(p.session.stats().maxQueueDepth).toBeLessThanOrEqual(1);
      // Not passing by idling (nothing ever mispredicted) ...
      expect(s.rollbacks).toBeGreaterThan(100);
      // ... nor by stalling (waiting for every input is trivially in sync).
      expect(s.confirmed / elapsedTicks).toBeGreaterThan(0.99);
    }
    for (const p of m.phones) {
      // One line per second, the last at most a second old, carrying the real count.
      expect(p.metrics.length).toBeGreaterThan(TICKS / 60 - 1);
      const logged = (i: number) => Number(/ rollbacks=(\d+) /.exec(p.metrics.at(i)!)![1]);
      expect(logged(-1)).toBeGreaterThan(p.ctl.stats().rollbacks - 60);
      expect(logged(-1)).toBeLessThanOrEqual(p.ctl.stats().rollbacks);
      expect(logged(-1)).toBeGreaterThan(logged(60));
    }
    // The link really was bad.
    expect(m.link.stats().aToB.dropped).toBeGreaterThan(100);
    expect(m.host.session.stats().stale).toBeGreaterThan(100);
  });

  it('stays in sync across the u16 tick wrap (65,536 ticks, about 18 minutes)', () => {
    const m = realtimePair({ options: 'typical', seed: 3, driftPpm: 100 });
    expect(m.runTicks(66_500)).toBe(true);
    expect(m.verdict(66_500)).toMatchObject({ hostDiff: -1, guestDiff: -1 });
  });
});
