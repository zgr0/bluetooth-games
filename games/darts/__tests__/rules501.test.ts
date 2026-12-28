import { describe, expect, it } from 'vitest';

import { applyDart } from '../rules501';

/** A dart as one would call it: 'S20', 'T20', 'D20', '25', 'BULL' or 'MISS'. */
function hit(name: string) {
  if (name === 'BULL') return { points: 50, isDouble: true };
  if (name === '25') return { points: 25, isDouble: false };
  if (name === 'MISS') return { points: 0, isDouble: false };
  const times = { S: 1, D: 2, T: 3 }[name[0]!]!;
  return { points: times * Number(name.slice(1)), isDouble: times === 2 };
}

describe('501 with a double to finish', () => {
  it.each([
    // [left before, dart, outcome, left after, why]
    [501, 'S1', 'score', 500, 'a single is enough to begin'],
    [501, 'T20', 'score', 441, 'the most one dart can take'],
    [501, 'BULL', 'score', 451, 'the bull counts 50'],
    [501, '25', 'score', 476, 'the ring around it 25'],
    [501, 'MISS', 'score', 501, 'a miss takes nothing'],
    [2, 'MISS', 'score', 2, 'a miss is no bust, not even at the end'],
    [22, 'S20', 'score', 2, 'two left can still be finished'],
    [62, 'T20', 'score', 2, 'two left after a treble'],
    [42, 'D20', 'score', 2, 'two left after a double'],

    [2, 'D1', 'win', 0, 'the lowest finish'],
    [40, 'D20', 'win', 0, 'the highest double'],
    [32, 'D16', 'win', 0, 'any double will do'],
    [50, 'BULL', 'win', 0, 'the bull is double 25'],

    [20, 'S20', 'bust', 20, 'zero with a single'],
    [60, 'T20', 'bust', 60, 'zero with a treble'],
    [6, 'T2', 'bust', 6, 'zero with a treble, where double 3 would have won'],
    [25, '25', 'bust', 25, 'zero with the 25, which is not a double'],

    [21, 'S20', 'bust', 21, 'one left after a single'],
    [61, 'T20', 'bust', 61, 'one left after a treble'],
    [41, 'D20', 'bust', 41, 'one left after a double'],
    [51, 'BULL', 'bust', 51, 'one left after the bull'],
    [26, '25', 'bust', 26, 'one left after the 25'],
    [2, 'S1', 'bust', 2, 'one left from two'],

    [19, 'S20', 'bust', 19, 'below zero by one'],
    [39, 'D20', 'bust', 39, 'below zero by one, with a double'],
    [2, 'T20', 'bust', 2, 'far below zero'],
    [2, 'BULL', 'bust', 2, 'far below zero with the bull'],
    [2, 'D20', 'bust', 2, 'far below zero with a double'],
  ] as const)('%i left, %s: %s, %i left (%s)', (left, dart, outcome, after, _why) => {
    expect(applyDart(left, hit(dart))).toEqual({ outcome, remaining: after });
  });

  it('for every score and every dart: a bust changes nothing, and one is never left', () => {
    const darts = ['MISS', '25', 'BULL', ...Array.from({ length: 20 }, (_, i) => [`S${i + 1}`, `D${i + 1}`, `T${i + 1}`]).flat()];
    for (let left = 2; left <= 501; left++) {
      for (const d of darts) {
        const { points, isDouble } = hit(d);
        const rest = left - points;
        const outcome = rest === 0 && isDouble ? 'win' : rest >= 2 ? 'score' : 'bust';
        const got = applyDart(left, hit(d));
        if (got.outcome !== outcome || got.remaining !== (outcome === 'bust' ? left : rest)) {
          expect(got, `${left}, ${d}`).toEqual({ outcome, remaining: outcome === 'bust' ? left : rest });
        }
      }
    }
  });
});
