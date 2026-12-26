import type { Clock } from '../transport/Transport';

export const TICK_HZ = 60;

/** A clock that can also run a callback later. VirtualScheduler satisfies it in tests. */
export interface TickTimer extends Clock {
  after(delayMs: number, fn: () => void): number;
  cancel(id: number): void;
}

export type TickLoopConfig = {
  timer: TickTimer;
  /**
   * Called once per tick. Typical body:
   *
   *   try { match.update(t); } finally { session.pump(t); }
   *
   * The `finally` matters: update() runs game code and UI listeners and can
   * throw; a skipped pump is a missed keepalive, and the loop surviving the
   * throw does not bring that frame back.
   */
  onTick: (tick: number) => void;
};

/** When tick `n` is due, `startMs` being tick 0. Integer ms, no accumulated drift. */
export function tickDeadline(startMs: number, n: number): number {
  return startMs + Math.floor((n * 1000) / TICK_HZ);
}

/**
 * The fixed 60 Hz heartbeat that drives the session's `pump()` (and the match
 * above it).
 *
 * It NEVER stops on its own — not when idle, not when the match ends, not
 * when the session fails. Idle ticks are what keep the Bluetooth link out of
 * sniff mode (CLAUDE.md → Network timing), and a failing session needs pumps
 * to finish flushing its REJECT. Only `stop()` ends it.
 *
 * Deadlines are computed from the start time (`tickDeadline`), not by adding
 * 16.67 ms per tick, so the cadence (16/17/17 ms) never drifts.
 *
 * Late wake (JS thread blocked, GC, app backgrounded): the loop jumps straight
 * to the current tick and calls `onTick` ONCE. It must not burst the missed
 * ticks — each would emit a frame and the burst would sit in the send path as
 * exactly the backlog the coalescing queue exists to prevent.
 */
export class TickLoop {
  private readonly timer: TickTimer;
  private readonly onTick: (tick: number) => void;
  private startMs = 0;
  private last = 0;
  private timerId = -1;
  private live = false;
  /** Ticks jumped over by late wakes, for metrics. */
  skipped = 0;
  /** Bound once so rescheduling allocates nothing of ours per tick. */
  private readonly fireBound = () => this.fire();

  constructor(cfg: TickLoopConfig) {
    this.timer = cfg.timer;
    this.onTick = cfg.onTick;
  }

  /** Start ticking; tick 1 fires one tick period from now. Idempotent. */
  start(): void {
    if (this.live) return;
    this.live = true;
    this.startMs = this.timer.now();
    this.last = 0;
    this.schedule(1);
  }

  stop(): void {
    if (!this.live) return;
    this.live = false;
    this.timer.cancel(this.timerId);
    this.timerId = -1;
  }

  running(): boolean {
    return this.live;
  }

  /** Last tick delivered to onTick (0 before the first). */
  tick(): number {
    return this.last;
  }

  private schedule(n: number): void {
    this.timerId = this.timer.after(tickDeadline(this.startMs, n) - this.timer.now(), this.fireBound);
  }

  private fire(): void {
    if (!this.live) return;
    const due = Math.floor(((this.timer.now() - this.startMs) * TICK_HZ) / 1000);
    const tick = due > this.last ? due : this.last + 1;
    this.skipped += tick - this.last - 1;
    this.last = tick;
    // Reschedule BEFORE running the tick: if onTick throws, the heartbeat
    // must survive it — a dead loop is a dead link 3 s later.
    this.schedule(tick + 1);
    this.onTick(tick);
  }
}
