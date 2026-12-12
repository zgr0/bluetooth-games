import { describe, expect, it } from 'vitest';

import { Xorshift32 } from '../../transport/fake/prng';
import { ClockSync, SYNC_MIN_SAMPLES, SYNC_WINDOW } from '../clockSync';
import { u32 } from '../wrap';

/**
 * Pure exchange model matching FakeTransport's `bad` profile: each leg is
 * 1 ms write + U[50, 100] ms, 2% loss per leg, the peer answers on its next
 * 16 ms pump. Clocks: peer = local + offset, plus ppm drift on the peer.
 */
function exchange(
  r: Xorshift32,
  sync: ClockSync,
  localNow: number,
  peerClock: (trueMs: number) => number,
  legs: { lo: number; hi: number; back?: number }
): number {
  const out = 1 + r.range(legs.lo, legs.hi);
  const back = 1 + r.range(legs.lo, legs.hi) + (legs.back ?? 0);
  if (r.chance(0.02) || r.chance(0.02)) return localNow;
  const pumpWait = r.range(0, 16);
  const t0 = u32(localNow);
  const t1 = u32(peerClock(localNow + out));
  const t2 = u32(peerClock(localNow + out + pumpWait));
  const t3 = u32(localNow + out + pumpWait + back);
  sync.addSample(t0, t1, t2, t3);
  return localNow;
}

describe('ClockSync math', () => {
  it('recovers an exact offset from a symmetric exchange', () => {
    const s = new ClockSync();
    // peer = local + 5000; 20 ms each way; peer holds it 3 ms.
    expect(s.addSample(1000, 6020, 6023, 1043)).toBe(40);
    expect(s.offsetMs()).toBe(5000);
    expect(s.toPeerTime(2000)).toBe(7000);
  });

  it('rejects impossible samples (negative RTT)', () => {
    const s = new ClockSync();
    expect(s.addSample(1000, 5000, 5100, 1010)).toBe(-1);
    expect(s.samples()).toBe(0);
    expect(s.offsetMs()).toBe(0);
  });

  it('is synced after SYNC_MIN_SAMPLES and keeps only the last SYNC_WINDOW', () => {
    const s = new ClockSync();
    for (let i = 0; i < SYNC_MIN_SAMPLES - 1; i++) s.addSample(0, 10, 10, 20);
    expect(s.synced()).toBe(false);
    s.addSample(0, 10, 10, 20);
    expect(s.synced()).toBe(true);
    // Fill the window with offset 0, then replace it all with offset +100.
    for (let i = 0; i < SYNC_WINDOW; i++) s.addSample(0, 110, 110, 20);
    expect(s.samples()).toBe(SYNC_WINDOW);
    expect(s.offsetMs()).toBe(100);
    s.reset();
    expect(s.samples()).toBe(0);
    expect(s.offsetMs()).toBe(0);
  });

  it('prefers low-RTT samples: a jittery majority cannot drag the estimate', () => {
    const s = new ClockSync();
    // 28 samples with 60 ms of asymmetric queueing on the way out (offset error +30)…
    for (let i = 0; i < 28; i++) s.addSample(0, 80, 80, 100);
    // …and 4 clean ones at the floor.
    for (let i = 0; i < 4; i++) s.addSample(0, 20, 20, 40);
    expect(s.offsetMs()).toBe(0);
  });

  it('combines the fastest outbound and fastest return legs from different exchanges', () => {
    const s = new ClockSync();
    const theta = 777;
    // Fast out / slow back: alone, classic NTP would say θ − 20.
    s.addSample(0, 10 + theta, 10 + theta, 60);
    // Slow out / fast back: alone, θ + 20.
    s.addSample(0, 50 + theta, 50 + theta, 60);
    expect(s.offsetMs()).toBe(theta);
  });

  it('stays exact when the clocks are ~2^31 ms apart and samples straddle the sign flip', () => {
    const s = new ClockSync();
    const theta = 2 ** 31 - 40;
    for (const out of [20, 60, 35, 80]) {
      const t0 = 5000;
      s.addSample(t0, u32(t0 + out + theta), u32(t0 + out + theta), t0 + 2 * out);
    }
    // min outbound 20 and fastest return 20 → exact.
    expect(s.toPeerTime(9000)).toBe(u32(9000 + theta));
  });

  it('wraps cleanly when the local u32 clock rolls over mid-exchange', () => {
    const s = new ClockSync();
    const t0 = 0xffffffff - 10;
    expect(s.addSample(t0, u32(t0 + 20 + 777), u32(t0 + 22 + 777), u32(t0 + 42))).toBe(40);
    expect(s.offsetMs()).toBe(777);
  });

  it('works modulo 2^32 when the clocks are more than 2^31 ms apart', () => {
    const s = new ClockSync();
    const offset = 3_500_000_000; // ~40 days of uptime difference
    const t0 = 1000;
    s.addSample(t0, u32(t0 + 20 + offset), u32(t0 + 20 + offset), t0 + 40);
    expect(s.toPeerTime(5000)).toBe(u32(5000 + offset));
  });

  it('tickAt maps peer time to 60 Hz ticks, negative before the epoch', () => {
    const s = new ClockSync();
    s.addSample(0, 1010, 1010, 20); // offset +1000
    expect(s.tickAt(0, 1000)).toBe(0);
    expect(s.tickAt(16, 1000)).toBe(0);
    expect(s.tickAt(17, 1000)).toBe(1);
    expect(s.tickAt(1000, 1000)).toBe(60);
    expect(s.tickAt(-17, 1000)).toBe(-2);
  });

  it('documents the NTP limit: a fixed 40 ms asymmetry biases the estimate by 20 ms', () => {
    const r = new Xorshift32(5);
    const s = new ClockSync();
    for (let i = 0; i < SYNC_WINDOW; i++) exchange(r, s, i * 250, (t) => t + 123, { lo: 50, hi: 50, back: 40 });
    expect(s.offsetMs()).toBe(123 - 20);
  });
});

describe('ClockSync under the bad profile (150±50 ms, 2% loss)', () => {
  const HALF_TICK = 8;

  it('200-seed sweep: offset error ≤ half a tick after a 32-ping burst', () => {
    // Measured with this model over 2000 seeds: p50 1 ms, p99 4 ms, worst 5 ms.
    const errors: number[] = [];
    for (let seed = 1; seed <= 200; seed++) {
      const r = new Xorshift32(seed);
      const offset = r.range(-1_000_000, 1_000_000);
      const s = new ClockSync();
      let t = r.range(0, 0x7fffffff);
      for (let i = 0; i < 40 && s.samples() < SYNC_WINDOW; i++) {
        exchange(r, s, t, (x) => x + offset, { lo: 50, hi: 100 });
        t += 16;
      }
      errors.push(Math.abs(s.offsetMs() - offset));
    }
    const sorted = [...errors].sort((a, b) => a - b);
    const worst = sorted[sorted.length - 1]!;
    expect(worst, `errors p50=${sorted[100]} p99=${sorted[197]} worst=${worst}`).toBeLessThanOrEqual(HALF_TICK);
  });

  it('tracks 50 ppm drift over 60 s with a ping every 250 ms', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const r = new Xorshift32(seed);
      const offset = r.range(-1_000_000, 1_000_000);
      const peer = (x: number) => x + offset + Math.trunc((x * 50) / 1_000_000);
      const s = new ClockSync();
      let worst = 0;
      for (let t = 0; t <= 60_000; t += 250) {
        exchange(r, s, t, peer, { lo: 50, hi: 100 });
        if (s.samples() >= SYNC_WINDOW) worst = Math.max(worst, Math.abs(s.toPeerTime(t) - u32(peer(t))));
      }
      expect(worst, `seed ${seed}`).toBeLessThanOrEqual(HALF_TICK);
    }
  });

  it('host and guest tick numbers agree, or differ by one only right at a tick boundary', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const r = new Xorshift32(seed);
      const offset = r.range(-1_000_000, 1_000_000);
      const host = (guestMs: number) => guestMs + offset;
      const s = new ClockSync();
      for (let t = 0; s.samples() < SYNC_WINDOW; t += 16) exchange(r, s, t, host, { lo: 50, hi: 100 });
      const epochHost = u32(host(10_000));
      for (let g = 10_000; g < 20_000; g += 7) {
        const hostTick = Math.floor(((host(g) - (10_000 + offset)) * 60) / 1000);
        const guestTick = s.tickAt(g, epochHost);
        const diff = Math.abs(hostTick - guestTick);
        expect(diff, `seed ${seed} t=${g}`).toBeLessThanOrEqual(1);
        if (diff === 1) {
          // Only within half a tick of a boundary.
          const phase = ((host(g) - (10_000 + offset)) * 60) % 1000;
          expect(Math.min(phase, 1000 - phase)).toBeLessThanOrEqual(HALF_TICK * 60);
        }
      }
    }
  });
});
