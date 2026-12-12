/**
 * RTT percentiles over a sliding window. Deliberately exposes no mean: one
 * 190 ms spike in a hundred samples is what ruins a match, and an average
 * smears it into a healthy-looking number (CLAUDE.md → Logging).
 */
export type RttStats = {
  p50: number;
  p95: number;
  p99: number;
  /** RFC 3550-style smoothed |ΔRTT| — variation, not an RTT average. */
  jitter: number;
  samples: number;
};

const EMPTY_SLOT = 0xffff;

export class RttEstimator {
  private readonly ring: Uint16Array;
  private readonly scratch: Uint16Array;
  private head = 0;
  private count = 0;
  private last = -1;
  /** Jitter × 16, so the RFC's J += (|D| − J) / 16 stays integer. */
  private jitter16 = 0;
  private dirty = false;
  private readonly out: RttStats = { p50: 0, p95: 0, p99: 0, jitter: 0, samples: 0 };

  constructor(readonly window = 256) {
    this.ring = new Uint16Array(window);
    this.scratch = new Uint16Array(window);
  }

  add(rttMs: number): void {
    const v = Math.max(0, Math.min(EMPTY_SLOT - 1, Math.round(rttMs)));
    this.ring[this.head] = v;
    this.head = (this.head + 1) % this.window;
    if (this.count < this.window) this.count++;
    if (this.last >= 0) {
      const d = Math.abs(v - this.last);
      this.jitter16 += d - ((this.jitter16 + 8) >> 4);
    }
    this.last = v;
    this.dirty = true;
  }

  /**
   * Returns one reused object; copy fields out if you keep them. Sorting is
   * lazy (only after new samples) and in place in a preallocated scratch
   * array: unused slots hold 0xffff so they sort to the end without a subarray.
   */
  stats(): Readonly<RttStats> {
    const o = this.out;
    o.samples = this.count;
    o.jitter = (this.jitter16 + 8) >> 4;
    if (!this.dirty) return o;
    this.dirty = false;
    this.scratch.set(this.ring);
    this.scratch.fill(EMPTY_SLOT, this.count);
    this.scratch.sort();
    o.p50 = this.rank(50);
    o.p95 = this.rank(95);
    o.p99 = this.rank(99);
    return o;
  }

  /** Nearest-rank percentile of the first `count` sorted values. */
  private rank(p: number): number {
    const i = Math.ceil((p * this.count) / 100) - 1;
    return this.scratch[i]!;
  }
}
