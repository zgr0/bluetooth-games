import { u32, u32Diff } from './wrap';

export const SYNC_WINDOW = 32;
/** Samples needed before `synced()`. */
export const SYNC_MIN_SAMPLES = 8;
export const TICK_HZ = 60;

/**
 * Clock offset from PING/PONG exchanges.
 *
 *   t0 local send · t1 peer receive · t2 peer send · t3 local receive
 *   θ = peer clock − local clock
 *
 * Each exchange gives two one-sided bounds, one per leg:
 *   a = t1 − t0 = θ + outbound delay   →  θ ≤ a − floor
 *   b = t2 − t3 = θ − return delay     →  θ ≥ b + floor
 * Assuming the radio's delay floor is the same both ways (the assumption
 * every round-trip method makes), θ ≈ (min a + max b) / 2 over the window.
 *
 * Why not classic NTP (median offset of the lowest-RTT samples)? That needs
 * ONE exchange where both legs were fast. This takes the fastest outbound leg
 * and the fastest return leg from *different* exchanges, so under 150±50 ms
 * jitter it lands within ~5 ms instead of ~11 ms (see clockSync.test.ts).
 *
 * Limits, stated rather than hidden:
 * - A per-direction difference in BASE delay biases the result by half that
 *   difference. No round-trip method can see it.
 * - min/max trust every sample. A peer clock step corrupts the estimate until
 *   it ages out of the 32-sample window.
 *
 * All timestamps are u32 ms and every difference wraps. Leg values are stored
 * relative to the first sample's `a`, so the arithmetic stays small even when
 * the two uptime clocks are ~2^31 ms apart. Results are correct modulo 2^32,
 * which is all tick arithmetic needs.
 */
export class ClockSync {
  private readonly outLeg = new Int32Array(SYNC_WINDOW);
  private readonly backLeg = new Int32Array(SYNC_WINDOW);
  private ref = 0;
  private head = 0;
  private count = 0;
  private cached = 0;
  private dirty = false;

  /** Adds one exchange; returns its RTT, or -1 if the sample is impossible (negative RTT). */
  addSample(t0: number, t1: number, t2: number, t3: number): number {
    const rtt = u32Diff(t3, t0) - u32Diff(t2, t1);
    if (rtt < 0) return -1;
    const a = u32(t1 - t0);
    if (this.count === 0) this.ref = a;
    this.outLeg[this.head] = u32Diff(a, this.ref);
    this.backLeg[this.head] = u32Diff(u32(t2 - t3), this.ref);
    this.head = (this.head + 1) % SYNC_WINDOW;
    if (this.count < SYNC_WINDOW) this.count++;
    this.dirty = true;
    return rtt;
  }

  samples(): number {
    return this.count;
  }

  synced(): boolean {
    return this.count >= SYNC_MIN_SAMPLES;
  }

  /** Peer clock minus local clock, ms (signed 32-bit). 0 until the first sample. */
  offsetMs(): number {
    if (!this.dirty) return this.cached;
    this.dirty = false;
    let minA = this.outLeg[0]!;
    let maxB = this.backLeg[0]!;
    for (let i = 1; i < this.count; i++) {
      minA = Math.min(minA, this.outLeg[i]!);
      maxB = Math.max(maxB, this.backLeg[i]!);
    }
    this.cached = (this.ref + Math.floor((minA + maxB) / 2)) | 0;
    return this.cached;
  }

  /** Local timestamp → peer clock (u32). */
  toPeerTime(localMs: number): number {
    return u32(localMs + this.offsetMs());
  }

  /**
   * Tick number at local time `localMs`, for a match whose tick 0 started at
   * `epochPeerMs` on the peer's clock. Integer result; negative before epoch.
   */
  tickAt(localMs: number, epochPeerMs: number): number {
    return Math.floor((u32Diff(this.toPeerTime(localMs), epochPeerMs) * TICK_HZ) / 1000);
  }

  reset(): void {
    this.head = 0;
    this.count = 0;
    this.cached = 0;
    this.dirty = false;
  }
}
