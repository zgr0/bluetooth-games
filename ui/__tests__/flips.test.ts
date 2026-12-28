import { expect, it } from 'vitest';

import { flip, isDown, NO_FLIPS, undo } from '../games/flips';

const down = (f: typeof NO_FLIPS) => Array.from({ length: 24 }, (_, i) => i).filter((i) => isDown(f, i));

it('a tap flips a candidate down, and another one up again', () => {
  let f = flip(flip(NO_FLIPS, 3), 23);
  expect(down(f)).toEqual([3, 23]);
  f = flip(f, 3);
  expect(down(f)).toEqual([23]);
});

it('undo takes back the last flip, down or up, one by one to the start', () => {
  const steps = [3, 5, 3, 7].reduce((all, c) => [...all, flip(all.at(-1)!, c)], [NO_FLIPS]);
  let f = steps.at(-1)!;
  for (const before of steps.slice(0, -1).reverse()) {
    f = undo(f);
    expect(down(f)).toEqual(down(before));
  }
  expect(f).toEqual(NO_FLIPS);
  expect(undo(f)).toBe(f);
});

it('goes on normally after an undo', () => {
  const f = flip(undo(flip(flip(NO_FLIPS, 1), 2)), 4);
  expect(down(f)).toEqual([1, 4]);
  expect(down(undo(f))).toEqual([1]);
});
