import { describe, expect, it } from 'vitest';

import { xorshift32 } from '../sim/xorshift32';
import { ATAN_STEPS, atan2Fixed, fixed, FIXED_ONE, mulFixed } from '../fixed';

/** The exact answer, from arbitrary-precision integers. BigInt division truncates toward zero. */
const exact = (a: number, b: number) => Number((BigInt(a) * BigInt(b)) / 65536n);

describe('Q16.16', () => {
  it('fixed() builds constants, truncating toward zero', () => {
    expect(fixed(1)).toBe(FIXED_ONE);
    expect(fixed(-3)).toBe(-3 * 65536);
    expect(fixed(1, 2)).toBe(32768);
    expect(fixed(1, 3)).toBe(21845);
    expect(fixed(-1, 3)).toBe(-21845);
  });

  it('mulFixed is exact over the whole range, where a plain a * b would lose bits', () => {
    const edges = [0, 1, -1, 65535, 65536, -65536, 65537, 0x7fffffff, -0x80000000];
    for (const a of edges) for (const b of edges) expect(mulFixed(a, b), `${a} * ${b}`).toBe(exact(a, b));
    let r = 1;
    for (let i = 0; i < 20_000; i++) {
      const a = (r = xorshift32(r)) | 0;
      const b = (r = xorshift32(r)) | 0;
      if (mulFixed(a, b) !== exact(a, b)) expect(mulFixed(a, b), `${a} * ${b}`).toBe(exact(a, b));
    }
  });

  it('is symmetric in sign and never returns -0', () => {
    expect(mulFixed(-12345, 6789)).toBe(-mulFixed(12345, 6789));
    expect(Object.is(mulFixed(-1, 1), 0)).toBe(true);
  });
});

describe('atan2Fixed: degrees in Q16.16', () => {
  const deg = (n: number) => fixed(n);

  it('is exact on the axes and the diagonals, however long the arrow', () => {
    for (const r of [1, 2, 3, 1000, fixed(170), 0x7fffffff]) {
      const got = [[0, r], [r, r], [r, 0], [r, -r], [0, -r], [-r, -r], [-r, 0], [-r, r]].map(([y, x]) => atan2Fixed(y!, x!));
      expect(got, `r = ${r}`).toEqual([0, deg(45), deg(90), deg(135), deg(180), deg(-135), deg(-90), deg(-45)]);
    }
  });

  it('gives 0 for no direction, and never -0', () => {
    expect(atan2Fixed(0, 0)).toBe(0);
    expect(Object.is(atan2Fixed(-0, 5), 0)).toBe(true);
    expect(Object.is(atan2Fixed(-1, 0x7fffffff), 0)).toBe(true);
    // Just below the negative x axis and as good as on it: still inside (-180, 180].
    expect(atan2Fixed(-1, -0x7fffffff)).toBe(deg(180));
  });

  it('has the steps atan(2^-i) in its table', () => {
    ATAN_STEPS.forEach((a, i) => expect(a, `step ${i}`).toBe(Math.round((Math.atan(2 ** -(i + 1)) * 180 * 2 ** 24) / Math.PI)));
  });

  it('is within one unit (0.000015°) of the true angle, over the whole range and for tiny arrows', () => {
    let r = 7;
    let worst = 0;
    for (let i = 0; i < 100_000; i++) {
      // Every length equally often, from 1 bit to 31.
      const y = ((r = xorshift32(r)) | 0) >> (i % 31);
      const x = ((r = xorshift32(r)) | 0) >> ((i * 7) % 31);
      if (x === 0 && y === 0) continue;
      const got = atan2Fixed(y, x);
      const off = Math.abs(got - (Math.atan2(y, x) * 180 * FIXED_ONE) / Math.PI);
      if (!Number.isInteger(got)) expect(got, `${y}, ${x}`).toBe(Math.trunc(got));
      worst = Math.max(worst, Math.min(off, 360 * FIXED_ONE - off));
    }
    expect(worst).toBeLessThan(1);
  });

  it('is symmetric in all eight directions', () => {
    let r = 9;
    for (let i = 0; i < 5000; i++) {
      const y = 1 + ((r = xorshift32(r)) >>> 12);
      const x = 1 + ((r = xorshift32(r)) >>> 12);
      const a = atan2Fixed(y, x);
      const all = [atan2Fixed(x, y), atan2Fixed(-y, x), atan2Fixed(y, -x), atan2Fixed(-y, -x)];
      const want = [deg(90) - a, -a, deg(180) - a, a - deg(180)];
      if (all.join() !== want.join()) expect(all, `${y}, ${x}`).toEqual(want);
    }
  });
});
