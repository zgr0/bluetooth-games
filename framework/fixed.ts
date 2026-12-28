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

/** atan(2^-i) for i = 1, 2, …, in 2^-24 degrees. Exported for its test. */
export const ATAN_STEPS: readonly number[] = [
  445687602, 235489088, 119537938, 60000934, 30029717, 15018523, 7509720, 3754917, 1877466, 938734, 469367, 234684, 117342, 58671,
  29335, 14668, 7334, 3667, 1833, 917, 458, 229, 115, 57, 29,
];

/**
 * The angle of the arrow (x, y) in degrees, -180 < a <= 180, with the axes of
 * Math.atan2: 0 along x, 90 along y. Both arguments in the same unit, up to 32
 * bits. Within one unit of the true angle, and exact on the axes and diagonals.
 * No direction at all gives 0.
 *
 * Math.atan2 itself may differ in its last bits from one engine to the next.
 */
export function atan2Fixed(y: number, x: number): number {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  // Only ever turned within 0..45°, so that all eight directions are treated alike.
  let a = ax === ay ? (ax === 0 ? 0 : fixed(45)) : ax > ay ? turnToAxis(ay, ax) : fixed(90) - turnToAxis(ax, ay);
  if (x < 0) a = fixed(180) - a;
  // A hair below the negative x axis rounds to -180, which is the same as 180.
  return y < 0 && a !== fixed(180) ? 0 - a : a;
}

/**
 * CORDIC: turn the arrow toward the x axis in ever smaller known steps, and add
 * them up. 0 <= y < x. Doubles hold every number here exactly (below 2^53), and
 * dividing by a power of two and rounding down is exact too.
 */
function turnToAxis(y: number, x: number): number {
  let scale = 1;
  // As long as possible first, or a short arrow would lose its last bits to the rounding.
  while (x * scale < 0x80000000) scale *= 2;
  let u = x * scale * 0x80000;
  let v = y * scale * 0x80000;
  let a = 0;
  let half = 2;
  for (let i = 0; i < ATAN_STEPS.length; i++) {
    const du = Math.floor(v / half);
    const dv = Math.floor(u / half);
    if (v >= 0) {
      u += du;
      v -= dv;
      a += ATAN_STEPS[i]!;
    } else {
      u -= du;
      v += dv;
      a -= ATAN_STEPS[i]!;
    }
    half *= 2;
  }
  // From 2^-24 to 2^-16, rounded. Never below 0, where it can end for y = 0.
  return Math.max(0, Math.floor((a + 128) / 256));
}
