import { describe, expect, it } from 'vitest';

import { skewedClock } from '../fake/clocks';
import { deriveSeed, Xorshift32 } from '../fake/prng';
import { linkOptions, PROFILES } from '../fake/profiles';
import { VirtualScheduler } from '../fake/scheduler';
import { err, ok, OK_VOID } from '../result';

describe('Xorshift32', () => {
  it('is reproducible from its seed and differs across seeds', () => {
    const a = new Xorshift32(42);
    const b = new Xorshift32(42);
    const c = new Xorshift32(43);
    const sa = Array.from({ length: 50 }, () => a.nextU32());
    const sb = Array.from({ length: 50 }, () => b.nextU32());
    const sc = Array.from({ length: 50 }, () => c.nextU32());
    expect(sa).toEqual(sb);
    expect(sa).not.toEqual(sc);
    for (const v of sa) expect(v).toBe(v >>> 0);
  });

  it('does not get stuck on a zero seed', () => {
    const r = new Xorshift32(0);
    expect(r.nextU32()).not.toBe(0);
  });

  it('range() stays inclusive and hits both ends', () => {
    const r = new Xorshift32(7);
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const v = r.range(3, 6);
      expect(v).toBeGreaterThanOrEqual(3);
      expect(v).toBeLessThanOrEqual(6);
      seen.add(v);
    }
    expect([...seen].sort((x, y) => x - y)).toEqual([3, 4, 5, 6]);
  });

  it('chance() respects 0, 1 and roughly p', () => {
    const r = new Xorshift32(9);
    let hits = 0;
    for (let i = 0; i < 10_000; i++) {
      expect(r.chance(0)).toBe(false);
      expect(r.chance(1)).toBe(true);
      if (r.chance(0.25)) hits++;
    }
    // ±5 sd of a binomial(10000, 0.25)
    expect(hits).toBeGreaterThan(2500 - 217);
    expect(hits).toBeLessThan(2500 + 217);
  });

  it('deriveSeed gives distinct streams', () => {
    const seeds = [0, 1, 2, 3].map((s) => deriveSeed(123, s));
    expect(new Set(seeds).size).toBe(4);
    expect(deriveSeed(123, 0)).toBe(deriveSeed(123, 0));
  });
});

describe('VirtualScheduler', () => {
  it('runs timers in (time, insertion) order and advances now()', () => {
    const s = new VirtualScheduler();
    const log: string[] = [];
    s.schedule(10, () => log.push(`a@${s.now()}`));
    s.schedule(5, () => log.push(`b@${s.now()}`));
    s.schedule(10, () => log.push(`c@${s.now()}`));
    s.schedule(5, () => log.push(`d@${s.now()}`));
    s.advanceTo(9);
    expect(log).toEqual(['b@5', 'd@5']);
    expect(s.now()).toBe(9);
    s.advanceBy(1);
    expect(log).toEqual(['b@5', 'd@5', 'a@10', 'c@10']);
  });

  it('runs timers scheduled from inside a timer if they fall in the window', () => {
    const s = new VirtualScheduler();
    const log: number[] = [];
    s.after(1, () => s.after(1, () => log.push(s.now())));
    s.advanceTo(5);
    expect(log).toEqual([2]);
  });

  it('clamps past times to now, cancels, and counts pending', () => {
    const s = new VirtualScheduler();
    s.advanceTo(100);
    const log: number[] = [];
    s.schedule(50, () => log.push(s.now()));
    const id = s.after(10, () => log.push(-1));
    expect(s.pending()).toBe(2);
    s.cancel(id);
    s.cancel(9999); // unknown id is a no-op
    expect(s.pending()).toBe(1);
    s.advanceBy(20);
    expect(log).toEqual([100]);
    expect(s.pending()).toBe(0);
    s.advanceTo(50); // never goes backwards
    expect(s.now()).toBe(120);
  });
});

describe('skewedClock', () => {
  it('applies offset and ppm drift with integer output', () => {
    const s = new VirtualScheduler();
    const c = skewedClock(s, 1000, 50);
    expect(c.now()).toBe(1000);
    s.advanceTo(1_000_000);
    expect(c.now()).toBe(1_000_000 + 1000 + 50);
    const plain = skewedClock(s, -5);
    expect(plain.now()).toBe(1_000_000 - 5);
    s.advanceTo(1_000_001);
    expect(Number.isInteger(skewedClock(s, 0, 33).now())).toBe(true);
  });
});

describe('profiles', () => {
  it('matches the spec: good 30ms, typical 40±25ms, bad 150±50ms 2% loss', () => {
    expect(PROFILES.good).toMatchObject({ rttMs: 30, jitterMs: 0, dropRate: 0 });
    expect(PROFILES.typical).toMatchObject({ rttMs: 40, jitterMs: 25, dropRate: 0 });
    expect(PROFILES.bad).toMatchObject({ rttMs: 150, jitterMs: 50, dropRate: 0.02 });
    for (const p of Object.values(PROFILES)) expect(p.reorder).toBe(false);
  });

  it('linkOptions merges profile names, partial objects and overrides', () => {
    expect(linkOptions()).toEqual(PROFILES.good);
    expect(linkOptions('bad', { reorder: true })).toEqual({ ...PROFILES.bad, reorder: true });
    expect(linkOptions({ rttMs: 7 }).rttMs).toBe(7);
    expect(linkOptions({ rttMs: 7 }).bandwidthBytesPerSec).toBe(PROFILES.good.bandwidthBytesPerSec);
  });
});

describe('Result', () => {
  it('builds ok / err values', () => {
    expect(ok(3)).toEqual({ ok: true, value: 3 });
    expect(err('x')).toEqual({ ok: false, error: 'x' });
    expect(OK_VOID.ok).toBe(true);
  });
});
