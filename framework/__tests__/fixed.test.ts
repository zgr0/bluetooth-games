import { describe, expect, it } from 'vitest';

import { xorshift32 } from '../sim/xorshift32';
import { fixed, FIXED_ONE, mulFixed } from '../fixed';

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
