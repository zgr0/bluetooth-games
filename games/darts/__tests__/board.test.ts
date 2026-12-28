import { describe, expect, it } from 'vitest';

import { fixed } from '../../../framework/fixed';
import { encodeLanding, GRID_STEP, LANDING_CODES, landingPoint, scoreAt } from '../board';

/** All coordinates here are in 1/100 mm from the centre: x to the right, y down. */
const at = (x: number, y: number) => {
  const { bed, sector, points, isDouble } = scoreAt(fixed(x, 100), fixed(y, 100));
  return `${bed} ${sector} = ${points}${isDouble ? ' (double)' : ''}`;
};

describe('rings', () => {
  /** Distance from the centre, and what it scores on the axis of the 20. `n` stands for the sector. */
  const RINGS: [string, number, (n: number) => string][] = [
    ['dead centre', 0, () => 'bull 0 = 50 (double)'],
    ['bull, inside its line', 634, () => 'bull 0 = 50 (double)'],
    ['on the line of the bull', 635, () => 'bull 0 = 50 (double)'],
    ['outside it', 636, () => 'outer_bull 0 = 25'],
    ['25, inside its line', 1589, () => 'outer_bull 0 = 25'],
    ['on the line of the 25', 1590, () => 'outer_bull 0 = 25'],
    ['outside it', 1591, (n) => `single ${n} = ${n}`],
    ['before the treble', 9939, (n) => `single ${n} = ${n}`],
    ['on the inner line of the treble', 9940, (n) => `single ${n} = ${n}`],
    ['just in the treble', 9941, (n) => `treble ${n} = ${3 * n}`],
    ['still in the treble', 10739, (n) => `treble ${n} = ${3 * n}`],
    ['on the outer line of the treble', 10740, (n) => `treble ${n} = ${3 * n}`],
    ['past the treble', 10741, (n) => `single ${n} = ${n}`],
    ['before the double', 16199, (n) => `single ${n} = ${n}`],
    ['on the inner line of the double', 16200, (n) => `single ${n} = ${n}`],
    ['just in the double', 16201, (n) => `double ${n} = ${2 * n} (double)`],
    ['still in the double', 16999, (n) => `double ${n} = ${2 * n} (double)`],
    ['on the outer line of the double', 17000, (n) => `double ${n} = ${2 * n} (double)`],
    ['off the board', 17001, () => 'miss 0 = 0'],
    ['far off the board', 30000, () => 'miss 0 = 0'],
  ];
  it.each(RINGS)('%s (%i)', (_, r, score) => {
    expect([at(0, -r), at(r, 0), at(0, r), at(-r, 0)]).toEqual([score(20), score(6), score(3), score(11)]);
  });
});

/** Sector, and the middle of its inner single, treble, outer single and double. */
const SECTIONS: [number, [number, number], [number, number], [number, number], [number, number]][] = [
  [20, [0, -6000], [0, -10340], [0, -13500], [0, -16600]],
  [1, [1854, -5706], [3195, -9834], [4172, -12839], [5130, -15788]],
  [18, [3527, -4854], [6078, -8365], [7935, -10922], [9757, -13430]],
  [4, [4854, -3527], [8365, -6078], [10922, -7935], [13430, -9757]],
  [13, [5706, -1854], [9834, -3195], [12839, -4172], [15788, -5130]],
  [6, [6000, 0], [10340, 0], [13500, 0], [16600, 0]],
  [10, [5706, 1854], [9834, 3195], [12839, 4172], [15788, 5130]],
  [15, [4854, 3527], [8365, 6078], [10922, 7935], [13430, 9757]],
  [2, [3527, 4854], [6078, 8365], [7935, 10922], [9757, 13430]],
  [17, [1854, 5706], [3195, 9834], [4172, 12839], [5130, 15788]],
  [3, [0, 6000], [0, 10340], [0, 13500], [0, 16600]],
  [19, [-1854, 5706], [-3195, 9834], [-4172, 12839], [-5130, 15788]],
  [7, [-3527, 4854], [-6078, 8365], [-7935, 10922], [-9757, 13430]],
  [16, [-4854, 3527], [-8365, 6078], [-10922, 7935], [-13430, 9757]],
  [8, [-5706, 1854], [-9834, 3195], [-12839, 4172], [-15788, 5130]],
  [11, [-6000, 0], [-10340, 0], [-13500, 0], [-16600, 0]],
  [14, [-5706, -1854], [-9834, -3195], [-12839, -4172], [-15788, -5130]],
  [9, [-4854, -3527], [-8365, -6078], [-10922, -7935], [-13430, -9757]],
  [12, [-3527, -4854], [-6078, -8365], [-7935, -10922], [-9757, -13430]],
  [5, [-1854, -5706], [-3195, -9834], [-4172, -12839], [-5130, -15788]],
];

/**
 * The line between two neighbours, clockwise: a point 0.2° before it and one 0.2°
 * past it, in the outer single, in the treble and in the double.
 */
type P = [number, number];
const LINES: [number, number, P, P, P, P, P, P][] = [
  [20, 1, [1989, -12847], [2078, -12833], [1582, -10218], [1653, -10207], [2540, -16405], [2654, -16386]],
  [1, 18, [5861, -11604], [5942, -11562], [4662, -9229], [4726, -9197], [7485, -14817], [7588, -14764]],
  [18, 4, [9160, -9224], [9224, -9160], [7286, -7337], [7337, -7286], [11697, -11779], [11779, -11697]],
  [4, 13, [11562, -5942], [11604, -5861], [9197, -4726], [9229, -4662], [14764, -7588], [14817, -7485]],
  [13, 6, [12833, -2078], [12847, -1989], [10207, -1653], [10218, -1582], [16386, -2654], [16405, -2540]],
  [6, 10, [12847, 1989], [12833, 2078], [10218, 1582], [10207, 1653], [16405, 2540], [16386, 2654]],
  [10, 15, [11604, 5861], [11562, 5942], [9229, 4662], [9197, 4726], [14817, 7485], [14764, 7588]],
  [15, 2, [9224, 9160], [9160, 9224], [7337, 7286], [7286, 7337], [11779, 11697], [11697, 11779]],
  [2, 17, [5942, 11562], [5861, 11604], [4726, 9197], [4662, 9229], [7588, 14764], [7485, 14817]],
  [17, 3, [2078, 12833], [1989, 12847], [1653, 10207], [1582, 10218], [2654, 16386], [2540, 16405]],
  [3, 19, [-1989, 12847], [-2078, 12833], [-1582, 10218], [-1653, 10207], [-2540, 16405], [-2654, 16386]],
  [19, 7, [-5861, 11604], [-5942, 11562], [-4662, 9229], [-4726, 9197], [-7485, 14817], [-7588, 14764]],
  [7, 16, [-9160, 9224], [-9224, 9160], [-7286, 7337], [-7337, 7286], [-11697, 11779], [-11779, 11697]],
  [16, 8, [-11562, 5942], [-11604, 5861], [-9197, 4726], [-9229, 4662], [-14764, 7588], [-14817, 7485]],
  [8, 11, [-12833, 2078], [-12847, 1989], [-10207, 1653], [-10218, 1582], [-16386, 2654], [-16405, 2540]],
  [11, 14, [-12847, -1989], [-12833, -2078], [-10218, -1582], [-10207, -1653], [-16405, -2540], [-16386, -2654]],
  [14, 9, [-11604, -5861], [-11562, -5942], [-9229, -4662], [-9197, -4726], [-14817, -7485], [-14764, -7588]],
  [9, 12, [-9224, -9160], [-9160, -9224], [-7337, -7286], [-7286, -7337], [-11779, -11697], [-11697, -11779]],
  [12, 5, [-5942, -11562], [-5861, -11604], [-4726, -9197], [-4662, -9229], [-7588, -14764], [-7485, -14817]],
  [5, 20, [-2078, -12833], [-1989, -12847], [-1653, -10207], [-1582, -10218], [-2654, -16386], [-2540, -16405]],
];

describe('sectors', () => {
  it.each(SECTIONS)('%i: every section has its own points', (n, inner, treble, outer, double) => {
    expect([inner, treble, outer, double].map(([x, y]) => at(x, y))).toEqual([
      `single ${n} = ${n}`, `treble ${n} = ${3 * n}`, `single ${n} = ${n}`, `double ${n} = ${2 * n} (double)`,
    ]);
  });

  it('there are 82 sections, and all numbers from 1 to 20 are on the board', () => {
    expect(4 * SECTIONS.length + 2).toBe(82);
    expect(SECTIONS.map(([n]) => n).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it.each(LINES)('the line from %i to %i', (n, next, s0, s1, t0, t1, d0, d1) => {
    expect([s0, s1, t0, t1, d0, d1].map(([x, y]) => at(x, y))).toEqual([
      `single ${n} = ${n}`, `single ${next} = ${next}`,
      `treble ${n} = ${3 * n}`, `treble ${next} = ${3 * next}`,
      `double ${n} = ${2 * n} (double)`, `double ${next} = ${2 * next} (double)`,
    ]);
  });

  it('a dart exactly on a line belongs to the next sector clockwise', () => {
    // The only lines a landing point can lie on: 18|4, 15|2, 7|16 and 9|12.
    expect([at(5000, -5000), at(5000, 5000), at(-5000, 5000), at(-5000, -5000)]).toEqual([
      'single 4 = 4', 'single 2 = 2', 'single 16 = 16', 'single 12 = 12',
    ]);
  });
});

describe('landing points', () => {
  it('every code is a point on the grid and comes back as the same code', () => {
    expect(LANDING_CODES).toBe(65025);
    for (let code = 1; code <= LANDING_CODES; code++) {
      const p = landingPoint(code)!;
      if (encodeLanding(p.x, p.y) !== code) expect(encodeLanding(p.x, p.y)).toBe(code);
    }
    expect(landingPoint(1)).toEqual({ x: fixed(-381, 2), y: fixed(-381, 2) });
    expect(landingPoint(LANDING_CODES)).toEqual({ x: fixed(381, 2), y: fixed(381, 2) });
    expect(scoreAt(0, 0).points).toBe(50);
    expect(landingPoint(encodeLanding(0, 0))).toEqual({ x: 0, y: 0 });
  });

  it('there is none for a code that is not on the grid', () => {
    for (const code of [0, -1, LANDING_CODES + 1, 0xffff]) expect(landingPoint(code)).toBeNull();
  });

  it('takes the nearest point, and the edge for whatever is further out', () => {
    const near = (x: number, y: number) => landingPoint(encodeLanding(x, y));
    const half = GRID_STEP >> 1;
    expect(near(half - 1, 1 - half)).toEqual({ x: 0, y: 0 });
    expect(near(half, -half - 1)).toEqual({ x: GRID_STEP, y: -GRID_STEP });
    expect(near(fixed(9999), fixed(-9999))).toEqual({ x: fixed(381, 2), y: fixed(-381, 2) });
    // Clamped, but never onto the board.
    for (const [x, y] of [[9999, 0], [-9999, 0], [0, 9999], [0, -9999]]) {
      const p = near(fixed(x!), fixed(y!))!;
      expect(scoreAt(p.x, p.y).bed).toBe('miss');
    }
  });

  it('is no point at all if it is not one', () => {
    for (const bad of [NaN, Infinity, -Infinity, undefined, null, '5']) {
      expect(encodeLanding(bad as number, 0)).toBe(0);
      expect(encodeLanding(0, bad as number)).toBe(0);
    }
  });

  /**
   * The same board again, without any angle: which side of the lines between the
   * sectors a point lies on. Whole numbers only, so there is nothing to round.
   */
  function reference(i: number, j: number): string {
    // (grid steps of 1.5 mm)² against (1/100 mm)².
    const rr = 22500 * (i * i + j * j);
    if (rr <= 635 ** 2) return 'bull 0';
    if (rr <= 1590 ** 2) return 'outer_bull 0';
    if (rr > 17000 ** 2) return 'miss 0';
    const bed = rr > 16200 ** 2 ? 'double' : rr > 9940 ** 2 && rr <= 10740 ** 2 ? 'treble' : 'single';
    // Sines of 9°, 27°, 45°, 63° and 81°, times 10^9.
    const sin = [156434465, 453990500, 707106781, 891006524, 987688341];
    // Turned back by quarters until it lies in the first one, clockwise from the top.
    let [x, up, quarter] = [i, -j, 0];
    while (!(x >= 0 && up > 0)) [x, up, quarter] = [-up, x, quarter + 1];
    let lines = 0;
    for (let k = 0; k < 5; k++) if (x * sin[4 - k]! - up * sin[k]! >= 0) lines++;
    const clock = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
    return `${bed} ${clock[(5 * quarter + lines) % 20]}`;
  }

  it('every one of them scores what a second, independent board says', () => {
    const seen = new Set<string>();
    for (let j = -127; j <= 127; j++) {
      for (let i = -127; i <= 127; i++) {
        const { bed, sector } = scoreAt(i * GRID_STEP, j * GRID_STEP);
        const got = `${bed} ${sector}`;
        seen.add(got);
        if (got !== reference(i, j)) expect(got, `${i}, ${j}`).toBe(reference(i, j));
      }
    }
    // Every bed can be hit: 20 singles, doubles and trebles, both bulls, and past the board.
    expect(seen.size).toBe(63);
  });
});
