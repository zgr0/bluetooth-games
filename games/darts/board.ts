import { atan2Fixed, fixed } from '../../framework/fixed';

/**
 * The dartboard: which section a point lies in, and what it is worth.
 *
 * Lengths are Q16.16 millimetres from the centre of the bull, x to the right and
 * y DOWN, as on a screen.
 *
 * Measurements: World Darts Federation, Playing and Tournament Rules, 20th
 * revised edition (28 February 2018), rule 4.01:
 *   "Bull" inside diameter                          12.7 mm
 *   "25" ring inside diameter                       31.8 mm
 *   outside edge of the treble wire to the centre  107.4 mm
 *   outside edge of the double wire to the centre  170.0 mm
 *   double and treble, inside to inside              8.0 mm
 * https://site.dartswdf.com/wp-content/uploads/2020/05/2018-02-28_WDF_Playing_and_Tournament_Rules_rev20.pdf
 * (Older editions, and many web pages, have 107.0 for the treble.)
 *
 * The 8.0 mm lie between wires that are 1.27 to 1.85 mm thick. This board has no
 * wires: the band is 8.0 mm wide, measured in from the outside edge, and what
 * would be under the inner wire counts as the single next to it.
 */
export const BULL_R = fixed(127, 20);
export const OUTER_BULL_R = fixed(318, 20);
export const TREBLE_OUTER_R = fixed(1074, 10);
export const DOUBLE_OUTER_R = fixed(170);
export const BAND_WIDTH = fixed(8);
export const TREBLE_INNER_R = TREBLE_OUTER_R - BAND_WIDTH;
export const DOUBLE_INNER_R = DOUBLE_OUTER_R - BAND_WIDTH;

/** Clockwise from the top. */
export const SECTORS: readonly number[] = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
/** In degrees, as atan2Fixed counts them. The 20 reaches 9° to either side of the top. */
const SECTOR_ANGLE = fixed(18);
const HALF_SECTOR = fixed(9);
const FULL_TURN = fixed(360);

export type Bed = 'miss' | 'single' | 'double' | 'treble' | 'outer_bull' | 'bull';

export type Hit = {
  readonly bed: Bed;
  /** 1..20; 0 for the bulls and for a miss. */
  readonly sector: number;
  readonly points: number;
  /** Whether a round can end with it: the doubles, and the bull as double 25. */
  readonly isDouble: boolean;
};

/** Up to 2 × 190.5² mm², so the squares stay far below 2^53 and are exact. No root needed. */
const within = (rr: number, radius: number) => rr <= radius * radius;

/**
 * A point on a line between two rings belongs to the inner one, so 170.0 mm is
 * still a double. On a line between two sectors it belongs to the next one
 * clockwise.
 */
export function scoreAt(x: number, y: number): Hit {
  const rr = x * x + y * y;
  if (within(rr, BULL_R)) return { bed: 'bull', sector: 0, points: 50, isDouble: true };
  if (within(rr, OUTER_BULL_R)) return { bed: 'outer_bull', sector: 0, points: 25, isDouble: false };
  if (!within(rr, DOUBLE_OUTER_R)) return { bed: 'miss', sector: 0, points: 0, isDouble: false };
  const sector = sectorAt(x, y);
  if (!within(rr, DOUBLE_INNER_R)) return { bed: 'double', sector, points: 2 * sector, isDouble: true };
  if (within(rr, TREBLE_OUTER_R) && !within(rr, TREBLE_INNER_R)) return { bed: 'treble', sector, points: 3 * sector, isDouble: false };
  return { bed: 'single', sector, points: sector, isDouble: false };
}

function sectorAt(x: number, y: number): number {
  // Up is where the angle is 0 and right is where it is 90, so it grows clockwise.
  let a = atan2Fixed(x, 0 - y) + HALF_SECTOR;
  if (a < 0) a += FULL_TURN;
  let i = 0;
  for (; a >= SECTOR_ANGLE; a -= SECTOR_ANGLE) i++;
  return SECTORS[i]!;
}

/**
 * Where a dart can land: on a grid of 1.5 mm, finer than a dart's point, so that
 * the place fits into one u16 input. It reaches 190.5 mm to each side, past the
 * board, and what flies further lands on its edge.
 */
export const GRID_STEP = fixed(3, 2);
const GRID_HALF = 127;
const GRID_SIDE = 2 * GRID_HALF + 1;
/** Codes are 1..LANDING_CODES, row by row from the top left. */
export const LANDING_CODES = GRID_SIDE * GRID_SIDE;

export type Point = { readonly x: number; readonly y: number };

/** The code of the grid point nearest to (x, y); 0 if these are not whole numbers. */
export function encodeLanding(x: number, y: number): number {
  if (!Number.isInteger(x) || !Number.isInteger(y)) return 0;
  return 1 + gridIndex(x) + GRID_SIDE * gridIndex(y);
}

function gridIndex(v: number): number {
  // Whole numbers below 2^53, rounded down: exact, whatever the quotient's last bits.
  const i = Math.floor((v + (GRID_STEP >> 1)) / GRID_STEP);
  return Math.max(-GRID_HALF, Math.min(GRID_HALF, i)) + GRID_HALF;
}

/** Null for a code that is not on the grid. */
export function landingPoint(code: number): Point | null {
  if (!Number.isInteger(code) || code < 1 || code > LANDING_CODES) return null;
  const column = (code - 1) % GRID_SIDE;
  const row = Math.floor((code - 1) / GRID_SIDE);
  return { x: (column - GRID_HALF) * GRID_STEP, y: (row - GRID_HALF) * GRID_STEP };
}
