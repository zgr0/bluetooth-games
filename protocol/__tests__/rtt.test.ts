import { describe, expect, it } from 'vitest';

import { RttEstimator } from '../rtt';

describe('RttEstimator', () => {
  it('reports zeros before any sample', () => {
    expect(new RttEstimator().stats()).toEqual({ p50: 0, p95: 0, p99: 0, jitter: 0, samples: 0 });
  });

  it('nearest-rank percentiles on 1..100', () => {
    const e = new RttEstimator();
    // Insert shuffled so sorting is actually exercised.
    for (let i = 0; i < 100; i++) e.add(((i * 37) % 100) + 1);
    expect(e.stats()).toMatchObject({ p50: 50, p95: 95, p99: 99, samples: 100 });
  });

  it('two spikes in 100 samples move p99, not p50/p95 — the case a mean would hide', () => {
    const e = new RttEstimator();
    for (let i = 0; i < 98; i++) e.add(30);
    e.add(500);
    e.add(480);
    expect(e.stats()).toMatchObject({ p50: 30, p95: 30, p99: 480 });
  });

  it('window evicts old samples', () => {
    const e = new RttEstimator(4);
    for (let i = 0; i < 4; i++) e.add(100);
    expect(e.stats().p99).toBe(100);
    for (let i = 0; i < 4; i++) e.add(1);
    expect(e.stats()).toMatchObject({ p50: 1, p99: 1, samples: 4 });
  });

  it('jitter: zero for constant RTT, converges to |Δ| for alternating RTT', () => {
    const flat = new RttEstimator();
    for (let i = 0; i < 200; i++) flat.add(40);
    expect(flat.stats().jitter).toBe(0);
    const alt = new RttEstimator();
    for (let i = 0; i < 400; i++) alt.add(i % 2 ? 20 : 40);
    expect(alt.stats().jitter).toBe(20);
  });

  it('clamps out-of-range samples and reuses its stats object', () => {
    const e = new RttEstimator();
    e.add(-5);
    e.add(1e9);
    const s = e.stats();
    expect(s.p50).toBe(0);
    expect(s.p99).toBe(65534);
    expect(e.stats()).toBe(s);
  });
});
