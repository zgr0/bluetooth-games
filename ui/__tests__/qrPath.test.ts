import createQr from 'qrcode-generator';
import { expect, it } from 'vitest';

import { formatQr } from '../../protocol/joinTicket';
import { QUIET, qrPath } from '../qrPath';

it('draws every dark module once, with four light ones all around', () => {
  const text = formatQr({ code: 'ABCD', nameHash: 0xdeadbeef });
  const { d, size } = qrPath(text);
  const want = createQr(0, 'M');
  want.addData(text);
  want.make();
  expect(QUIET).toBe(4); // what the standard asks for
  expect(size).toBe(want.getModuleCount() + 2 * QUIET);

  const drawn = new Map<string, number>();
  for (const [, x, y, w] of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    for (let i = 0; i < Number(w); i++) {
      const at = `${Number(x) + i},${y}`;
      drawn.set(at, (drawn.get(at) ?? 0) + 1);
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [row, col] = [y - QUIET, x - QUIET];
      const inside = Math.min(row, col) >= 0 && Math.max(row, col) < want.getModuleCount();
      expect(drawn.get(`${x},${y}`) ?? 0, `${x},${y}`).toBe(inside && want.isDark(row, col) ? 1 : 0);
    }
  }
});
