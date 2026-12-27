import { describe, expect, it } from 'vitest';

import { createFakeLink, FAKE_MAX_WRITE, type FakeLink } from '../fake/FakeTransport';
import type { LinkOptions, ProfileName } from '../fake/profiles';
import { VirtualScheduler } from '../fake/scheduler';
import type { TransportError, TransportState } from '../Transport';

function setup(options: ProfileName | Partial<LinkOptions>, seed = 1) {
  const sched = new VirtualScheduler();
  const link = createFakeLink({ scheduler: sched, seed, options });
  expect(link.a.connect().ok).toBe(true);
  sched.advanceBy(link.options().connectDelayMs);
  expect(link.a.state()).toBe('connected');
  expect(link.b.state()).toBe('connected');
  return { sched, link };
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n);
  return b;
}

/** Sends `count` 4-byte ids from a→b every `gapMs`, returns one-way delays and arrival order. */
function measureOneWay(link: FakeLink, sched: VirtualScheduler, count: number, gapMs: number) {
  const sentAt: number[] = [];
  const delays: number[] = [];
  const order: number[] = [];
  link.b.onReceive((chunk) => {
    const id = new DataView(chunk.buffer, chunk.byteOffset).getUint32(0);
    order.push(id);
    delays.push(sched.now() - sentAt[id]!);
  });
  for (let i = 0; i < count; i++) {
    sentAt.push(sched.now());
    expect(link.a.send(u32(i)).ok).toBe(true);
    sched.advanceBy(gapMs);
  }
  sched.advanceBy(1000);
  return { delays, order };
}

function pct(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

describe('FakeTransport profiles', () => {
  // One-way = 1 ms write time (4 B at 200 KB/s rounds up) + rtt/2 ± jitter/2.
  const cases: [ProfileName, number, number][] = [
    ['good', 16, 16],
    ['typical', 8, 34],
    ['bad', 51, 101],
  ];

  it.each(cases)('%s: one-way delay spans exactly its band over 10k packets', (profile, lo, hi) => {
    const { sched, link } = setup(profile, 11);
    // Gap > max delay so FIFO bunching never stretches a delay.
    const { delays } = measureOneWay(link, sched, 10_000, 120);
    const sorted = [...delays].sort((x, y) => x - y);
    expect(sorted[0]).toBe(lo);
    expect(sorted[sorted.length - 1]).toBe(hi);
    // Uniform band: the median sits in the middle, not at either edge.
    expect(Math.abs(pct(sorted, 50) - (lo + hi) / 2)).toBeLessThanOrEqual(1);
  });

  it('good and typical never drop; bad drops ~2% (binomial ±4.5 sd)', () => {
    for (const profile of ['good', 'typical'] as const) {
      const { sched, link } = setup(profile, 3);
      const { delays } = measureOneWay(link, sched, 5000, 50);
      expect(delays.length).toBe(5000);
      expect(link.stats().aToB).toEqual({ sent: 5000, dropped: 0, delivered: 5000 });
    }
    const { sched, link } = setup('bad', 3);
    const { delays } = measureOneWay(link, sched, 10_000, 120);
    const dropped = 10_000 - delays.length;
    expect(link.stats().aToB.dropped).toBe(dropped);
    expect(dropped).toBeGreaterThan(200 - 63);
    expect(dropped).toBeLessThan(200 + 63);
  });
});

describe('FakeTransport ordering', () => {
  it('reorder:false keeps send order under jitter (head-of-line bunching)', () => {
    const { sched, link } = setup({ rttMs: 40, jitterMs: 25, reorder: false }, 5);
    const { order, delays } = measureOneWay(link, sched, 1000, 1);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    // Bunching stretches some delays past the jitter band.
    expect(Math.max(...delays)).toBeGreaterThanOrEqual(34);
  });

  it('reorder:true lets jitter reorder deliveries', () => {
    const { sched, link } = setup({ rttMs: 40, jitterMs: 25, reorder: true }, 5);
    const { order } = measureOneWay(link, sched, 1000, 1);
    expect(order.length).toBe(1000);
    let inversions = 0;
    for (let i = 1; i < order.length; i++) if (order[i]! < order[i - 1]!) inversions++;
    expect(inversions).toBeGreaterThan(50);
  });

  it('directions are independent: traffic b→a does not change a→b delays', () => {
    const run = (withReverse: boolean) => {
      const { sched, link } = setup('bad', 21);
      if (withReverse) {
        for (let i = 0; i < 50; i++) {
          link.b.send(u32(i));
          sched.advanceBy(2);
        }
      }
      return measureOneWay(link, sched, 300, 120).delays;
    };
    expect(run(true)).toEqual(run(false));
  });
});

describe('FakeTransport determinism', () => {
  function trace(seed: number) {
    const { sched, link } = setup({ rttMs: 60, jitterMs: 40, dropRate: 0.05, reorder: true, fragment: true }, seed);
    const out: string[] = [];
    link.b.onReceive((c) => out.push(`b${sched.now()}:${Array.from(c).join(',')}`));
    link.a.onReceive((c) => out.push(`a${sched.now()}:${Array.from(c).join(',')}`));
    for (let i = 0; i < 400; i++) {
      link.a.send(u32(i * 3));
      if (i % 3 === 0) link.b.send(u32(i));
      sched.advanceBy(3);
    }
    sched.advanceBy(500);
    return out;
  }

  it('same seed → identical delivery trace (times, bytes, chunking, drops)', () => {
    expect(trace(1234)).toEqual(trace(1234));
  });

  it('different seed → different trace', () => {
    expect(trace(1234)).not.toEqual(trace(4321));
  });
});

describe('FakeTransport fragmentation', () => {
  it('preserves the byte stream while splitting and merging sends', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { sched, link } = setup({ rttMs: 10, jitterMs: 0, fragment: true }, seed);
      const sent: number[] = [];
      const boundaries = new Set<number>();
      const chunkEnds: number[] = [];
      const got: number[] = [];
      link.b.onReceive((c) => {
        got.push(...c);
        chunkEnds.push(got.length);
      });
      for (let i = 0; i < 500; i++) {
        const len = 1 + (i % 40);
        const bytes = new Uint8Array(len).map((_, j) => (i + j) & 0xff);
        link.a.send(bytes);
        sent.push(...bytes);
        boundaries.add(sent.length);
        sched.advanceBy(1);
      }
      sched.advanceBy(100);
      expect(got).toEqual(sent);
      const gluedToNext = [...boundaries].filter((b) => !chunkEnds.includes(b)).length;
      const splitMidway = chunkEnds.filter((e) => !boundaries.has(e)).length;
      expect(gluedToNext).toBeGreaterThan(0);
      expect(splitMidway).toBeGreaterThan(0);
    }
  });

  it('stops delivering pieces once the receiver disconnects mid-delivery', () => {
    let covered = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const { sched, link } = setup({ fragment: true }, seed);
      const chunks: number[] = [];
      link.b.onReceive((c) => {
        chunks.push(c.length);
        link.b.disconnect();
      });
      link.a.send(new Uint8Array(90));
      sched.advanceBy(100);
      expect(chunks.length).toBe(1);
      if (chunks[0]! < 90) covered++;
      expect(sched.pending()).toBe(0);
    }
    expect(covered).toBeGreaterThan(0);
  });

  it('graceful close flushes held-back bytes before the peer sees the close', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const { sched, link } = setup({ rttMs: 2, jitterMs: 0, fragment: true }, seed);
      let got = 0;
      const events: string[] = [];
      link.b.onReceive((c) => {
        got += c.length;
      });
      link.b.onStateChange((s, e) => events.push(`${s}:${e?.kind}:${got}`));
      link.a.send(new Uint8Array(80));
      link.a.disconnect();
      sched.advanceBy(50);
      expect(events).toEqual(['disconnected:link_lost:80']);
      expect(sched.pending()).toBe(0);
    }
  });
});

describe('FakeTransport writes and bandwidth', () => {
  it('one write in flight: write_pending until it completes, then onWritable', () => {
    const { sched, link } = setup({ bandwidthBytesPerSec: 1000 });
    let writable = 0;
    link.a.onWritable(() => writable++);
    expect(link.a.isWritable()).toBe(true);
    expect(link.a.send(new Uint8Array(10)).ok).toBe(true);
    expect(link.a.isWritable()).toBe(false);
    const r = link.a.send(new Uint8Array(1));
    expect(r).toEqual({ ok: false, error: { kind: 'write_pending' } });
    sched.advanceBy(9);
    expect(writable).toBe(0);
    sched.advanceBy(1);
    expect(writable).toBe(1);
    expect(link.a.isWritable()).toBe(true);
  });

  it('copies the caller buffer (callers reuse one buffer every tick)', () => {
    const { sched, link } = setup('good');
    const got: number[][] = [];
    link.b.onReceive((c) => got.push(Array.from(c)));
    const buf = new Uint8Array([1, 2, 3]);
    link.a.send(buf);
    buf.fill(9);
    sched.advanceBy(50);
    expect(got).toEqual([[1, 2, 3]]);
  });

  it('rejects oversize writes and sends while not connected', () => {
    const sched = new VirtualScheduler();
    const link = createFakeLink({ scheduler: sched, seed: 1 });
    expect(link.a.send(new Uint8Array(1))).toEqual({ ok: false, error: { kind: 'not_connected' } });
    expect(link.a.isWritable()).toBe(false);
    link.a.connect();
    sched.advanceBy(100);
    expect(link.a.send(new Uint8Array(FAKE_MAX_WRITE + 1))).toEqual({ ok: false, error: { kind: 'too_large' } });
    expect(link.a.send(new Uint8Array(FAKE_MAX_WRITE)).ok).toBe(true);
  });

  it('setOptions applies to later sends', () => {
    const { sched, link } = setup('good');
    link.setOptions({ rttMs: 200 });
    expect(link.options().rttMs).toBe(200);
    const { delays } = measureOneWay(link, sched, 3, 300);
    expect(delays).toEqual([101, 101, 101]);
  });
});

describe('FakeTransport connection lifecycle', () => {
  function watch(link: FakeLink) {
    const log: string[] = [];
    const rec = (who: string) => (s: TransportState, e?: TransportError) => log.push(`${who}:${s}${e ? `:${e.kind}` : ''}`);
    link.a.onStateChange(rec('a'));
    link.b.onStateChange(rec('b'));
    return log;
  }

  it('connect brings both ends through connecting → connected', () => {
    const sched = new VirtualScheduler();
    const link = createFakeLink({ scheduler: sched, seed: 1 });
    const log = watch(link);
    expect(link.a.state()).toBe('idle');
    expect(link.a.connect().ok).toBe(true);
    expect(link.b.connect()).toEqual({ ok: false, error: { kind: 'already_connected' } });
    sched.advanceBy(50);
    expect(log).toEqual(['a:connecting', 'b:connecting', 'a:connected', 'b:connected']);
    expect(link.a.connect()).toEqual({ ok: false, error: { kind: 'already_connected' } });
  });

  it('a send in the same ms the link comes up still reaches the peer', () => {
    const sched = new VirtualScheduler();
    const link = createFakeLink({ scheduler: sched, seed: 1 });
    const got: number[] = [];
    link.b.onReceive((c) => got.push(...c));
    link.a.onStateChange((s) => {
      if (s === 'connected') link.a.send(new Uint8Array([7]));
    });
    link.a.connect();
    sched.advanceBy(100);
    expect(got).toEqual([7]);
  });

  it('disconnect is graceful, idempotent and leaves no timers', () => {
    const { sched, link } = setup('typical');
    const log = watch(link);
    const got: number[] = [];
    link.b.onReceive((c) => got.push(...c));
    link.a.send(new Uint8Array([1, 2]));
    link.a.disconnect();
    link.a.disconnect();
    expect(link.a.send(new Uint8Array([3])).ok).toBe(false);
    sched.advanceBy(200);
    expect(got).toEqual([1, 2]);
    expect(log).toEqual(['a:disconnected', 'b:disconnected:link_lost']);
    expect(sched.pending()).toBe(0);
    link.b.disconnect(); // already down: no event
    expect(log.length).toBe(2);
  });

  it('peer sends into a closed socket before it learns of the close: bytes vanish', () => {
    const { sched, link } = setup('bad');
    link.a.disconnect();
    expect(link.b.state()).toBe('connected');
    expect(link.b.send(new Uint8Array([1])).ok).toBe(true);
    sched.advanceBy(500);
    expect(link.stats().bToA).toMatchObject({ sent: 1, dropped: 1, delivered: 0 });
    expect(link.b.state()).toBe('disconnected');
  });

  it('disconnect while connecting tears down the peer too', () => {
    const sched = new VirtualScheduler();
    const link = createFakeLink({ scheduler: sched, seed: 1 });
    const log = watch(link);
    link.a.connect();
    link.b.disconnect();
    sched.advanceBy(100);
    expect(log).toEqual(['a:connecting', 'b:connecting', 'b:disconnected', 'a:disconnected:link_lost']);
    expect(sched.pending()).toBe(0);
  });

  it('cut drops in-flight data, fails connect until restore, then reconnects cleanly', () => {
    const { sched, link } = setup('bad');
    const log = watch(link);
    const got: number[] = [];
    link.b.onReceive((c) => got.push(...c));
    link.a.send(new Uint8Array([1]));
    link.cut();
    expect(log).toEqual(['a:disconnected:link_lost', 'b:disconnected:link_lost']);
    expect(sched.pending()).toBe(0);
    link.cut(); // idempotent
    expect(log.length).toBe(2);

    expect(link.a.connect().ok).toBe(true);
    sched.advanceBy(100);
    expect(log.slice(2)).toEqual(['a:connecting', 'a:disconnected:connect_failed']);

    link.restore();
    expect(link.a.connect().ok).toBe(true);
    sched.advanceBy(100);
    expect(link.b.state()).toBe('connected');
    link.a.send(new Uint8Array([2]));
    sched.advanceBy(300);
    expect(got).toEqual([2]);
  });

  it('reconnect after a close is refused until the peer has heard about it', () => {
    const { sched, link } = setup('bad');
    link.a.disconnect();
    expect(link.a.connect()).toEqual({ ok: false, error: { kind: 'already_connected' } });
    sched.advanceBy(200);
    expect(link.a.connect().ok).toBe(true);
  });

  it('unsubscribe stops callbacks', () => {
    const { sched, link } = setup('good');
    let n = 0;
    const offR = link.b.onReceive(() => n++);
    const offW = link.a.onWritable(() => n++);
    const offS = link.a.onStateChange(() => n++);
    offR();
    offW();
    offS();
    offS(); // double unsubscribe is harmless
    link.a.send(new Uint8Array([1]));
    sched.advanceBy(100);
    link.a.disconnect();
    expect(n).toBe(0);
  });
});

describe('FakeTransport abort', () => {
  it('closes one end without telling the peer, and does nothing when already down', () => {
    const { sched, link } = setup('good');
    link.a.abort();
    link.a.abort();
    sched.advanceBy(1000);
    expect(link.a.state()).toBe('disconnected');
    expect(link.b.state()).toBe('connected');
    expect(sched.pending()).toBe(0);
  });
});
