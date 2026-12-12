/**
 * Wrapping arithmetic for u16 sequence/tick numbers and u32 millisecond
 * timestamps. Never compare these with `<` / `>`: seq wraps every ~18 min at
 * 60 Hz, and a phone's uptime clock passes 2^32 ms after ~49 days.
 */

/** Signed distance a − b on the u16 circle, in [-32768, 32767]. */
export function seqDiff(a: number, b: number): number {
  return ((a - b + 0x8000) & 0xffff) - 0x8000;
}

/** True if `a` is strictly newer than `b` (within half the u16 space). */
export function seqNewer(a: number, b: number): boolean {
  return seqDiff(a, b) > 0;
}

/**
 * Recover a full tick number from its 16-bit wire form, choosing the value
 * closest to `refTick` (the receiver's own idea of now).
 */
export function unwrapTick(wire16: number, refTick: number): number {
  return refTick + seqDiff(wire16, refTick & 0xffff);
}

/** Truncate to the u32 wire form of a millisecond timestamp. */
export function u32(n: number): number {
  return n >>> 0;
}

/** Signed distance a − b between two u32 timestamps. */
export function u32Diff(a: number, b: number): number {
  return (a - b) | 0;
}
