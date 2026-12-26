import { describe, expect, it } from 'vitest';

import { RoleIntent } from '../../protocol/constants';
import { ProtocolSession } from '../../protocol/session';
import { createFakeLink } from '../../transport/fake/FakeTransport';
import { deriveSeed, Xorshift32 } from '../../transport/fake/prng';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import { TickLoop, tickDeadline, type TickTimer } from '../tickLoop';

/** Two sessions over a FakeTransport link, each driven by its own TickLoop. */
function setup(timerFor: (s: VirtualScheduler) => TickTimer = (s) => s) {
  const sched = new VirtualScheduler();
  const link = createFakeLink({ scheduler: sched, seed: 1, options: 'good' });
  const ra = new Xorshift32(deriveSeed(1, 10));
  const rb = new Xorshift32(deriveSeed(1, 11));
  const a = new ProtocolSession({ transport: link.a, clock: sched, roleIntent: RoleIntent.HOST, entropy: () => ra.nextU32() });
  const b = new ProtocolSession({ transport: link.b, clock: sched, roleIntent: RoleIntent.GUEST, entropy: () => rb.nextU32() });
  const firedAt: number[] = [];
  const ticks: number[] = [];
  const loopA = new TickLoop({
    timer: timerFor(sched),
    onTick: (t) => {
      firedAt.push(sched.now());
      ticks.push(t);
      a.pump(t);
    },
  });
  const loopB = new TickLoop({ timer: sched, onTick: (t) => b.pump(t) });
  a.start();
  b.start();
  link.a.connect();
  loopA.start();
  loopB.start();
  const framesSent = (s: ProtocolSession) => s.sentByType.reduce((x, y) => x + y, 0);
  return { sched, link, a, b, loopA, loopB, firedAt, ticks, framesSent };
}

describe('tick loop', () => {
  it('sends at a fixed 60 Hz and keeps sending when idle (keepalive)', () => {
    const { sched, a, b, firedAt, framesSent } = setup();
    sched.advanceBy(2000);
    expect(a.state()).toBe('established');
    expect(b.state()).toBe('established');

    const framesBefore = framesSent(a);
    const firedBefore = firedAt.length;
    sched.advanceBy(10_000); // nothing to say: no game, no reliable traffic
    const fired = firedAt.slice(firedBefore);
    expect(fired.length).toBe(600);
    // One frame per tick, every tick, idle or not.
    expect(framesSent(a) - framesBefore).toBe(600);
    expect(a.stats().pumps).toBe(firedAt.length);
    // Cadence is 16 or 17 ms, never drifting off the 1000/60 grid.
    for (let i = 1; i < fired.length; i++) expect([16, 17]).toContain(fired[i]! - fired[i - 1]!);
    for (let i = 0; i < firedAt.length; i++) expect(firedAt[i]).toBe(tickDeadline(0, i + 1));
  });

  it('a late wake jumps to the current tick once instead of bursting the missed ticks', () => {
    let jankAt = -1;
    const { sched, ticks, firedAt, loopA, a } = setup((s) => ({
      now: () => s.now(),
      cancel: (id) => s.cancel(id),
      // Delay one wake-up by 100 ms, as a blocked JS thread would.
      after: (ms, fn) => s.after(s.now() >= 1000 && jankAt < 0 ? ((jankAt = s.now()), ms + 100) : ms, fn),
    }));
    sched.advanceBy(3000);
    const i = firedAt.findIndex((t) => t > jankAt);
    const late = firedAt[i]!;
    expect(late - firedAt[i - 1]!).toBeGreaterThanOrEqual(116);
    // One call for the late wake, numbered for "now"; the skipped ticks are counted, not replayed.
    expect(ticks[i]).toBe(Math.floor((late * 60) / 1000));
    expect(ticks[i]! - ticks[i - 1]!).toBe(loopA.skipped + 1);
    expect(loopA.skipped).toBeGreaterThanOrEqual(5);
    // Ticks stay strictly increasing and the grid resumes immediately.
    for (let k = 1; k < ticks.length; k++) expect(ticks[k]).toBeGreaterThan(ticks[k - 1]!);
    expect(firedAt[i + 1]).toBe(tickDeadline(0, ticks[i]! + 1));
    expect(a.stats().pumps).toBe(ticks.length);
  });

  it('keeps ticking after the session fails, and survives a throwing tick', () => {
    const { sched, link, a, firedAt, loopB } = setup();
    sched.advanceBy(1000);
    link.cut();
    sched.advanceBy(10);
    expect(a.state()).toBe('failed');
    const n = firedAt.length;
    sched.advanceBy(1000);
    expect(firedAt.length - n).toBe(60);

    let calls = 0;
    const loop = new TickLoop({
      timer: sched,
      onTick: () => {
        calls++;
        throw new Error('boom');
      },
    });
    loop.start();
    for (let k = 0; k < 3; k++) expect(() => sched.advanceBy(17)).toThrow('boom');
    expect(calls).toBe(3);
    loop.stop();
    loopB.stop();
  });

  it('start is idempotent; stop cancels the pending tick', () => {
    const sched = new VirtualScheduler();
    let calls = 0;
    const loop = new TickLoop({ timer: sched, onTick: () => calls++ });
    expect(loop.running()).toBe(false);
    loop.start();
    loop.start();
    sched.advanceBy(1000);
    expect(calls).toBe(60);
    expect(loop.tick()).toBe(60);
    loop.stop();
    loop.stop();
    expect(loop.running()).toBe(false);
    expect(sched.pending()).toBe(0);
    sched.advanceBy(1000);
    expect(calls).toBe(60);
  });
});
