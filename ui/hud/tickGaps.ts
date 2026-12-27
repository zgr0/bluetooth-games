/** Five seconds of ticks: long enough for a p99, short enough that a stall leaves the HUD again. */
const WINDOW = 300;

export type TickGapSample = { readonly gapP50: number; readonly gapP99: number; readonly gapMax: number };

/**
 * Wall-clock ms between sim ticks. The one number that shows a busy thread:
 * the simulated link runs in virtual time, so its RTT looks perfect even while
 * the whole game is frozen.
 */
export class TickGaps {
  private readonly ring = new Float64Array(WINDOW);
  private readonly sorted = new Float64Array(WINDOW);
  private count = 0;
  private last = -1;

  /** Once per tick. Allocates nothing. */
  tick(nowMs: number): void {
    if (this.last >= 0) this.ring[this.count++ % WINDOW] = nowMs - this.last;
    this.last = nowMs;
  }

  /** Whole ms, nearest rank. Zeros before the second tick. */
  sample(): TickGapSample {
    const n = Math.min(this.count, WINDOW);
    if (n === 0) return { gapP50: 0, gapP99: 0, gapMax: 0 };
    this.sorted.fill(Infinity);
    for (let i = 0; i < n; i++) this.sorted[i] = this.ring[i]!;
    this.sorted.sort();
    const at = (p: number) => Math.round(this.sorted[Math.ceil((p * n) / 100) - 1]!);
    return { gapP50: at(50), gapP99: at(99), gapMax: at(100) };
  }
}
