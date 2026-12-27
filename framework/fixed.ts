/**
 * Q16.16 fixed point: a plain integer counting 1/65536ths. Range ±32768.
 * Add, subtract and compare with the ordinary operators; multiply with
 * `mulFixed`. Whole units: `x >> 16`.
 */
export const FIXED_ONE = 0x10000;

/** The constant n/d, truncated toward zero. For constants, not for the tick loop. */
export function fixed(n: number, d = 1): number {
  return Math.trunc((n * FIXED_ONE) / d);
}

/**
 * a × b, truncated toward zero. Toward zero, not down: flooring would push
 * every negative result one step further, and a game would play slightly
 * differently to the left than to the right.
 *
 * Exact for all 32-bit inputs. `a * b` can need 62 bits and a double holds 53,
 * so `a` is split; both partial products and the division by 2^16 are exact.
 */
export function mulFixed(a: number, b: number): number {
  const x = Math.abs(a);
  const y = Math.abs(b);
  const p = (x >>> 16) * y + Math.floor(((x & 0xffff) * y) / FIXED_ONE);
  // 0 - p rather than -p: -0 is a different value to Object.is and toEqual.
  return a < 0 !== b < 0 ? 0 - p : p;
}
