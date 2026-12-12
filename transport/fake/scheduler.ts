import type { Clock } from '../Transport';

export type TimerId = number;

type Timer = { at: number; id: TimerId; fn: () => void };

/**
 * Virtual time for headless tests. Events run in (time, insertion) order, so
 * two events scheduled for the same millisecond always run in the order they
 * were scheduled — a run is a pure function of its inputs and seed.
 */
export class VirtualScheduler implements Clock {
  private t = 0;
  private nextId = 1;
  private queue: Timer[] = [];

  now(): number {
    return this.t;
  }

  schedule(at: number, fn: () => void): TimerId {
    const timer: Timer = { at: Math.max(at, this.t), id: this.nextId++, fn };
    // Binary search for the first timer strictly later than `at`; inserting
    // there keeps insertion order among equal times.
    let lo = 0;
    let hi = this.queue.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.queue[mid]!.at <= timer.at) lo = mid + 1;
      else hi = mid;
    }
    this.queue.splice(lo, 0, timer);
    return timer.id;
  }

  after(delayMs: number, fn: () => void): TimerId {
    return this.schedule(this.t + delayMs, fn);
  }

  cancel(id: TimerId): void {
    const i = this.queue.findIndex((tm) => tm.id === id);
    if (i >= 0) this.queue.splice(i, 1);
  }

  /** Number of timers still scheduled. Used to prove disconnect leaves nothing running. */
  pending(): number {
    return this.queue.length;
  }

  advanceTo(target: number): void {
    for (;;) {
      const head = this.queue[0];
      if (!head || head.at > target) break;
      this.queue.shift();
      this.t = head.at;
      head.fn();
    }
    if (target > this.t) this.t = target;
  }

  advanceBy(ms: number): void {
    this.advanceTo(this.t + ms);
  }
}
