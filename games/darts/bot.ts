import { fixed } from '../../framework/fixed';
import { rngInt, xorshift32 } from '../../framework/sim/xorshift32';
import { SECTORS, type Point } from './board';
import type { DartsView } from './darts';

/** How far off it can be in each direction, in 1/10 mm. Two throws of the dice, so mostly less. */
const MAX_ERROR = 300;

/** 10,000 × sin(18° × n), up to the quarter. */
const SIN = [0, 3090, 5878, 8090, 9511, 10_000];

/** The middle of each bed, in 1/10 mm from the centre. */
const MIDDLE = { treble: 1034, single: 1350, double: 1660 } as const;

/** What it likes to have left: doubles that can be halved again after a miss into the single. */
const GOOD_TO_LEAVE = [32, 40, 16, 8, 4, 2];

function middleOf(bed: keyof typeof MIDDLE, sector: number): Point {
  const i = SECTORS.indexOf(sector);
  return { x: fixed(MIDDLE[bed] * sin(i), 100_000), y: 0 - fixed(MIDDLE[bed] * sin(i + 5), 100_000) };
}

/** 10,000 × sin(18° × n) for any n >= 0. A quarter more makes it the cosine. */
function sin(n: number): number {
  const half = n % 10;
  const v = SIN[half <= 5 ? half : 10 - half]!;
  return n % 20 < 10 ? v : 0 - v;
}

/** What a sensible player aims at with `left` to score. Never a bust. */
export function aimFor(left: number): Point {
  if (left === 50) return { x: 0, y: 0 };
  if (left <= 40 && left % 2 === 0) return middleOf('double', left >> 1);
  if (left > 80) return middleOf('treble', 20);
  if (left > 60) return middleOf('single', 20);
  for (const leave of GOOD_TO_LEAVE) if (left > leave && left - leave <= 20) return middleOf('single', left - leave);
  return middleOf('single', 1);
}

/**
 * A player who aims well and throws so-so. It sees only what is on its screen.
 * Ask it once for every dart. It is no part of the sim: it only makes inputs.
 */
export function dartsBot(seed: number): (view: Pick<DartsView, 'remaining'>) => Point {
  let r = seed;
  const error = () => {
    r = xorshift32(r);
    const a = rngInt(r, MAX_ERROR + 1);
    r = xorshift32(r);
    return fixed(a - rngInt(r, MAX_ERROR + 1), 10);
  };
  return ({ remaining }) => {
    const { x, y } = aimFor(remaining);
    return { x: x + error(), y: y + error() };
  };
}
