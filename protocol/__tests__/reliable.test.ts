import { describe, expect, it } from 'vitest';

import { Xorshift32 } from '../../transport/fake/prng';
import { MAX_RELIABLE_DATA } from '../constants';
import { computeRto, MAX_ATTEMPTS, ReliableChannel, RELIABLE_WINDOW } from '../reliable';

function payload(i: number): Uint8Array {
  return Uint8Array.from([i & 0xff, (i >> 8) & 0xff, 0x5a]);
}

function sink() {
  const got: number[][] = [];
  const ch = (rto = 100) => new ReliableChannel((b, off, len) => got.push(Array.from(b.subarray(off, off + len))), () => rto);
  return { got, ch };
}

describe('computeRto', () => {
  it('starts at 250 ms, then p95 + 34 clamped to [60, 1000]', () => {
    const s = (p95: number, samples = 10) => ({ p50: 0, p95, p99: 0, jitter: 0, samples });
    expect(computeRto(s(0, 0))).toBe(250);
    expect(computeRto(s(10))).toBe(60);
    expect(computeRto(s(100))).toBe(134);
    expect(computeRto(s(5000))).toBe(1000);
  });
});

describe('ReliableChannel sender', () => {
  it('refuses oversize data and a 17th outstanding message', () => {
    const { ch } = sink();
    const c = ch();
    expect(c.send(new Uint8Array(MAX_RELIABLE_DATA + 1), 0)).toEqual({ ok: false, error: { kind: 'too_large' } });
    for (let i = 0; i < RELIABLE_WINDOW; i++) expect(c.send(payload(i), 0)).toEqual({ ok: true, value: i });
    expect(c.send(payload(99), 0)).toEqual({ ok: false, error: { kind: 'window_full' } });
    expect(c.outstanding()).toBe(RELIABLE_WINDOW);
  });

  it('backs off exponentially (capped at 2 s) and gives up after 8 attempts', () => {
    const { ch } = sink();
    const c = ch(100);
    c.send(payload(1), 0);
    const sends: number[] = [];
    for (let t = 0; t <= 20_000 && !c.failed(); t++) {
      const s = c.due(t);
      if (s) {
        sends.push(t);
        c.markSent(s.msgId, t);
      }
    }
    expect(sends).toEqual([0, 100, 300, 700, 1500, 3100, 5100, 7100]);
    expect(sends.length).toBe(MAX_ATTEMPTS);
    expect(c.failed()).toBe(true);
    expect(c.due(30_000)).toBeNull();
  });

  it('cumulative + selective ACKs retire the right messages', () => {
    const { ch } = sink();
    const c = ch();
    for (let i = 0; i < 5; i++) {
      c.send(payload(i), 0);
      c.markSent(i, 0);
    }
    // Nothing in order yet (ackId = 0xffff), but 1 and 3 arrived: bits 0 and 2.
    c.onAck(0xffff, 0b101);
    expect(c.outstanding()).toBe(5);
    const due: number[] = [];
    for (let s = c.due(1000); s; s = c.due(1000)) {
      due.push(s.msgId);
      c.markSent(s.msgId, 1000);
    }
    expect(due).toEqual([0, 2, 4]); // oldest first; 1 and 3 skipped as selectively ACKed
    expect(c.due(1000)).toBeNull();
    c.onAck(1, 0b1); // 0,1 in order; bit0 ⇒ id 3
    expect(c.outstanding()).toBe(3); // 2 still owed, 3 acked, 4 owed
    c.onAck(4, 0);
    expect(c.outstanding()).toBe(0);
    c.onAck(4, 0); // stale duplicate ACK is harmless
    expect(c.outstanding()).toBe(0);
    c.send(payload(5), 0);
    c.onAck(9, 0); // ACK for msgIds never sent: ignored, nothing freed
    expect(c.outstanding()).toBe(1);
    c.onAck(5, 0);
    expect(c.outstanding()).toBe(0);
  });
});

describe('ReliableChannel receiver', () => {
  it('delivers in order, buffers gaps, drops duplicates, still owes an ACK for them', () => {
    const { got, ch } = sink();
    const c = ch();
    const b = new Uint8Array(10);
    b.set([9, 8, 7], 4);
    c.receive(2, b, 4, 3);
    c.receive(1, payload(1), 0, 3);
    expect(got).toEqual([]);
    expect(c.takeAck()).toEqual({ ackId: 0xffff, ackBits: 0b11 }); // 1 and 2 buffered
    expect(c.ackOwedNow()).toBe(false);
    c.receive(0, payload(0), 0, 3);
    expect(got).toEqual([Array.from(payload(0)), Array.from(payload(1)), [9, 8, 7]]);
    expect(c.takeAck()).toEqual({ ackId: 2, ackBits: 0 });
    c.receive(1, payload(1), 0, 3); // duplicate
    expect(got.length).toBe(3);
    expect(c.ackOwedNow()).toBe(true);
    c.receive(3 + RELIABLE_WINDOW, payload(0), 0, 3); // absurdly far ahead
    c.takeAck();
    c.receive(3 + RELIABLE_WINDOW, payload(0), 0, 3);
    expect(c.ackOwedNow()).toBe(false);
    // Buffered twice before the gap fills: kept once.
    c.receive(5, payload(5), 0, 3);
    c.receive(5, payload(5), 0, 3);
    c.receive(4, payload(4), 0, 3);
    c.receive(3, payload(3), 0, 3);
    expect(got.length).toBe(6);
  });
});

/** Two channels over a seeded lossy, reordering pipe; 16 ms steps. */
function runLossy(seed: number, count: number, opts: { drop: number; minDelay: number; maxDelay: number }) {
  const r = new Xorshift32(seed);
  const got: number[] = [];
  const a = new ReliableChannel(() => undefined, () => 200);
  const b = new ReliableChannel((buf, off) => got.push(buf[off]! | (buf[off + 1]! << 8)), () => 200);
  type Ev = { at: number; run: () => void };
  let inFlight: Ev[] = [];
  const pipe = (t: number, run: () => void) => {
    if (r.chance(opts.drop)) return;
    inFlight.push({ at: t + r.range(opts.minDelay, opts.maxDelay), run });
  };
  let next = 0;
  let t = 0;
  for (; t < 600_000 + count * 64 && got.length < count && !a.failed(); t += 16) {
    const ready = inFlight.filter((e) => e.at <= t);
    inFlight = inFlight.filter((e) => e.at > t);
    for (const e of ready) e.run();
    while (next < count && a.send(payload(next), t).ok) next++;
    const s = a.due(t);
    if (s) {
      const copy = s.data.slice(0, s.len);
      const id = s.msgId;
      a.markSent(id, t);
      pipe(t, () => b.receive(id, copy, 0, copy.length));
    }
    if (b.ackOwedNow()) {
      const { ackId, ackBits } = b.takeAck();
      pipe(t, () => a.onAck(ackId, ackBits));
    }
  }
  return { got, failed: a.failed(), t };
}

describe('ReliableChannel over a lossy, reordering link', () => {
  it('delivers every message exactly once, in order (seed sweep, 5% loss, 50–100 ms)', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const { got, failed } = runLossy(seed, 300, { drop: 0.05, minDelay: 50, maxDelay: 100 });
      expect(failed, `seed ${seed}`).toBe(false);
      expect(got, `seed ${seed}`).toEqual(Array.from({ length: 300 }, (_, i) => i));
    }
  });

  it('survives msgId wraparound past 65535', () => {
    const { got } = runLossy(3, 70_000, { drop: 0, minDelay: 1, maxDelay: 1 });
    expect(got.length).toBe(70_000);
    for (let i = 0; i < got.length; i++) if (got[i] !== (i & 0xffff)) throw new Error(`order broke at ${i}`);
  });

  it('gives up (peer_unresponsive) when the peer goes silent', () => {
    const { failed, got } = runLossy(1, 10, { drop: 1, minDelay: 1, maxDelay: 1 });
    expect(failed).toBe(true);
    expect(got).toEqual([]);
  });
});
