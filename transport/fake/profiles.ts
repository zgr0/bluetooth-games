/**
 * Network pathology injected by FakeTransport.
 *
 * rttMs / jitterMs describe the ROUND TRIP: each direction draws a one-way
 * delay of rttMs/2 ± jitterMs/2, so RTT spans rttMs ± jitterMs.
 */
export type LinkOptions = {
  rttMs: number;
  jitterMs: number;
  /** Probability in [0, 1] that a whole send() never arrives. */
  dropRate: number;
  /**
   * false: deliveries keep send order (late packets hold up later ones), which
   *        is how RFCOMM behaves.
   * true:  each send gets an independent delivery time, so jitter reorders.
   */
  reorder: boolean;
  /** Write completes after bytes / bandwidth. Default is far above 60 Hz × 99 B. */
  bandwidthBytesPerSec: number;
  /** Re-chunk the delivered byte stream (split and merge) to exercise framing. */
  fragment: boolean;
  connectDelayMs: number;
};

export type ProfileName = 'good' | 'typical' | 'bad';

const BASE: LinkOptions = {
  rttMs: 30,
  jitterMs: 0,
  dropRate: 0,
  reorder: false,
  // Real RFCOMM sustains well over 100 KB/s; 60 Hz × 99 B is ~6 KB/s.
  bandwidthBytesPerSec: 200_000,
  fragment: false,
  connectDelayMs: 50,
};

export const PROFILES: Readonly<Record<ProfileName, Readonly<LinkOptions>>> = Object.freeze({
  good: Object.freeze({ ...BASE, rttMs: 30 }),
  typical: Object.freeze({ ...BASE, rttMs: 40, jitterMs: 25 }),
  // The spec gave 150 ms + 2% loss; ±50 ms jitter added so clock-sync tests
  // under `bad` are not trivially exact (symmetric delay makes NTP perfect).
  bad: Object.freeze({ ...BASE, rttMs: 150, jitterMs: 50, dropRate: 0.02 }),
});

export function linkOptions(base: ProfileName | Partial<LinkOptions> = 'good', overrides: Partial<LinkOptions> = {}): LinkOptions {
  const start = typeof base === 'string' ? PROFILES[base] : { ...BASE, ...base };
  return { ...start, ...overrides };
}
