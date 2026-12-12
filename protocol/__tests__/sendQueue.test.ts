import { describe, expect, it } from 'vitest';

import { createFakeLink } from '../../transport/fake/FakeTransport';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import type { Transport } from '../../transport/Transport';
import { MAX_FRAME } from '../constants';
import { CoalescingSendQueue } from '../sendQueue';

/** ~5 ms to write a 99-byte frame: the radio is 5× slower than the producer below. */
const SLOW_LINK = { rttMs: 30, jitterMs: 0, bandwidthBytesPerSec: 19_800 };

function connected(options = SLOW_LINK) {
  const sched = new VirtualScheduler();
  const link = createFakeLink({ scheduler: sched, seed: 7, options });
  link.a.connect();
  sched.advanceBy(100);
  return { sched, link };
}

/** 99-byte frame carrying [id:u32][createdAt:u32]. */
function frame(id: number, createdAt: number): Uint8Array {
  const f = new Uint8Array(MAX_FRAME);
  const v = new DataView(f.buffer);
  v.setUint32(0, id);
  v.setUint32(4, createdAt);
  return f;
}

function readFrame(c: Uint8Array) {
  const v = new DataView(c.buffer, c.byteOffset);
  return { id: v.getUint32(0), createdAt: v.getUint32(4) };
}

/** Delegating transport that records, at each send, the id written and the newest id offered. */
function spy(inner: Transport, latest: () => number) {
  const writes: { id: number; newest: number }[] = [];
  const t: Transport = {
    connect: () => inner.connect(),
    disconnect: () => inner.disconnect(),
    send: (b) => {
      writes.push({ id: readFrame(b).id, newest: latest() });
      return inner.send(b);
    },
    isWritable: () => inner.isWritable(),
    state: () => inner.state(),
    onReceive: (cb) => inner.onReceive(cb),
    onStateChange: (cb) => inner.onStateChange(cb),
    onWritable: (cb) => inner.onWritable(cb),
  };
  return { t, writes };
}

describe('CoalescingSendQueue', () => {
  it('keeps depth ≤ 1 and latency flat when the producer outruns the link', () => {
    const { sched, link } = connected();
    let newest = -1;
    const { t, writes } = spy(link.a, () => newest);
    const q = new CoalescingSendQueue(t);
    const ages: { at: number; age: number }[] = [];
    link.b.onReceive((c) => {
      const { createdAt } = readFrame(c);
      ages.push({ at: sched.now(), age: sched.now() - createdAt });
    });

    // Producer: 1000 frames/s for 10 s into a link that drains ~200/s.
    for (let i = 0; i < 10_000; i++) {
      newest = i;
      expect(q.offer(frame(i, sched.now())).ok).toBe(true);
      expect(q.depth()).toBeLessThanOrEqual(1);
      sched.advanceBy(1);
      expect(q.depth()).toBeLessThanOrEqual(1);
    }
    sched.advanceBy(200);

    expect(q.maxDepth).toBe(1);
    expect(q.replaced).toBeGreaterThan(7000);
    // Whatever went out was the newest frame at the moment it was written.
    for (const w of writes) expect(w.id).toBe(w.newest);

    // No latency growth: one write (5 ms) + ≤1 ms wait + 15 ms one-way.
    const firstSecond = ages.filter((a) => a.at < 1100).map((a) => a.age);
    const lastSecond = ages.filter((a) => a.at >= 9100).map((a) => a.age);
    expect(firstSecond.length).toBeGreaterThan(100);
    expect(lastSecond.length).toBeGreaterThan(100);
    expect(Math.max(...lastSecond)).toBeLessThanOrEqual(Math.max(...firstSecond));
    expect(Math.max(...ages.map((a) => a.age))).toBeLessThanOrEqual(21);
  });

  it('control: an appending queue on the same link grows latency without bound', () => {
    // Proves the test above can fail: this is the bug the coalescer prevents.
    const { sched, link } = connected();
    const backlog: Uint8Array[] = [];
    link.a.onWritable(() => {
      const next = backlog.shift();
      if (next) link.a.send(next);
    });
    const ages: number[] = [];
    link.b.onReceive((c) => ages.push(sched.now() - readFrame(c).createdAt));
    for (let i = 0; i < 2000; i++) {
      const f = frame(i, sched.now());
      if (backlog.length === 0 && link.a.isWritable()) link.a.send(f);
      else backlog.push(f);
      sched.advanceBy(1);
    }
    expect(backlog.length).toBeGreaterThan(1000);
    expect(Math.max(...ages)).toBeGreaterThan(1000);
  });

  it('sends immediately when the link is idle', () => {
    const { sched, link } = connected({ ...SLOW_LINK, bandwidthBytesPerSec: 1_000_000 });
    const q = new CoalescingSendQueue(link.a);
    const got: number[] = [];
    link.b.onReceive((c) => got.push(readFrame(c).id));
    for (let i = 0; i < 10; i++) {
      q.offer(frame(i, 0));
      expect(q.depth()).toBe(0);
      sched.advanceBy(16);
    }
    sched.advanceBy(100);
    expect(got).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(q.sent).toBe(10);
    expect(q.replaced).toBe(0);
    expect(q.maxDepth).toBe(0);
  });

  it('a waiting control frame is never overwritten by a non-control one', () => {
    const { sched, link } = connected();
    const got: number[] = [];
    link.b.onReceive((c) => got.push(readFrame(c).id));
    const q = new CoalescingSendQueue(link.a);
    q.offer(frame(1, 0)); // in flight
    q.offer(frame(2, 0), true); // waiting: control
    q.offer(frame(3, 0)); // GAME/KEEPALIVE: dropped, not replacing 2
    expect(q.dropped).toBe(1);
    q.offer(frame(4, 0), true); // control replaces control
    expect(q.replaced).toBe(1);
    sched.advanceBy(6); // 1 done at 5 ms, 4 now in flight, slot empty
    q.offer(frame(5, 0));
    q.offer(frame(6, 0)); // non-control replaces non-control
    sched.advanceBy(100);
    expect(got).toEqual([1, 4, 6]);
    expect(q.maxDepth).toBe(1);
  });

  it('counts a waiting frame the transport refuses at drain time', () => {
    const { sched, link } = connected();
    let refuse = false;
    const t: Transport = { ...spy(link.a, () => 0).t, send: (b) => (refuse ? { ok: false, error: { kind: 'link_lost' } } : link.a.send(b)) };
    const q = new CoalescingSendQueue(t);
    q.offer(frame(1, 0));
    q.offer(frame(2, 0));
    refuse = true;
    sched.advanceBy(10);
    expect(q.writeErrors).toBe(1);
    expect(q.depth()).toBe(0);
  });

  it('passes through a transport refusal and does not count it as sent', () => {
    const { link } = connected();
    const refusing: Transport = { ...spy(link.a, () => 0).t, send: () => ({ ok: false, error: { kind: 'too_large' } }) };
    const q = new CoalescingSendQueue(refusing);
    expect(q.offer(frame(1, 0))).toEqual({ ok: false, error: { kind: 'too_large' } });
    expect(q.sent).toBe(0);
  });

  it('refuses oversize frames and offers while disconnected', () => {
    const sched = new VirtualScheduler();
    const link = createFakeLink({ scheduler: sched, seed: 1 });
    const q = new CoalescingSendQueue(link.a);
    expect(q.offer(new Uint8Array(MAX_FRAME + 1))).toEqual({ ok: false, error: { kind: 'too_large' } });
    expect(q.offer(new Uint8Array(10))).toEqual({ ok: false, error: { kind: 'not_connected' } });
    expect(q.depth()).toBe(0);
  });

  it('clear() drops the waiting frame; dispose() stops draining', () => {
    const { sched, link } = connected();
    const got: number[] = [];
    link.b.onReceive((c) => got.push(readFrame(c).id));
    const q = new CoalescingSendQueue(link.a);
    q.offer(frame(1, 0));
    q.offer(frame(2, 0));
    expect(q.depth()).toBe(1);
    q.clear();
    expect(q.depth()).toBe(0);
    sched.advanceBy(100);
    expect(got).toEqual([1]);

    q.offer(frame(3, 0));
    q.offer(frame(4, 0));
    q.dispose();
    sched.advanceBy(100);
    expect(got).toEqual([1, 3]);
  });
});
