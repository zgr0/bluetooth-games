/**
 * xorshift32 as a pure function over a u32 state value, so the PRNG state
 * lives INSIDE game state (and is serialized and hashed with it) instead of in
 * a mutable object the sim would have to keep in sync on rollback.
 *
 *   const rng1 = xorshift32(state.rng);   // next state == next random u32
 */

/** xorshift32 has a fixed point at 0; a zero seed is replaced by this. */
export const ZERO_SEED_REPLACEMENT = 0x9e3779b9;

/** Next xorshift32 state (also the next random u32). Never returns 0 for a non-zero input. */
export function xorshift32(s: number): number {
  let x = s >>> 0 || ZERO_SEED_REPLACEMENT;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return x >>> 0;
}

/** Integer in [0, n) from a PRNG state value. n ≥ 1; modulo bias is fine for game use. */
export function rngInt(s: number, n: number): number {
  return (s >>> 0) % n;
}
