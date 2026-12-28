import { FIXED_ONE } from '../../framework/fixed';
import { BULL_R, DOUBLE_INNER_R, DOUBLE_OUTER_R, OUTER_BULL_R, SECTORS, TREBLE_INNER_R, TREBLE_OUTER_R, type Bed } from '../../games/darts/board';

/** The board to draw, in mm, made of the very numbers it is scored with. */

const mm = (fixed: number) => fixed / FIXED_ONE;

export const BULL_MM = mm(BULL_R);
export const OUTER_BULL_MM = mm(OUTER_BULL_R);
export const BOARD_MM = mm(DOUBLE_OUTER_R);
/** From the centre to the edge of the picture: the numbers fit in, and so does every dart that misses. */
export const PICTURE_MM = 200;
export const NUMBERS_MM = 184;

export type Wedge = {
  readonly bed: Bed;
  readonly sector: number;
  /** Radii. */
  readonly from: number;
  readonly to: number;
  /** Where it begins, in degrees clockwise from the top. It is 18° wide. */
  readonly angle: number;
  /** Every other sector is a dark one, the 20 too (WDF rule 4.02). */
  readonly dark: boolean;
};

export function wedges(): Wedge[] {
  return SECTORS.flatMap((sector, i) => {
    const one = (bed: Bed, from: number, to: number): Wedge => ({ bed, sector, from: mm(from), to: mm(to), angle: 18 * i - 9, dark: i % 2 === 0 });
    return [
      one('single', OUTER_BULL_R, TREBLE_INNER_R),
      one('treble', TREBLE_INNER_R, TREBLE_OUTER_R),
      one('single', TREBLE_OUTER_R, DOUBLE_INNER_R),
      one('double', DOUBLE_INNER_R, DOUBLE_OUTER_R),
    ];
  });
}

/** Where a point at this distance and angle is, with y down. */
export function onBoard(radius: number, angle: number): { x: number; y: number } {
  const a = (angle * Math.PI) / 180;
  return { x: radius * Math.sin(a), y: -radius * Math.cos(a) };
}

/** As an SVG path, for one shape per colour. */
export function pathOf(list: readonly Wedge[]): string {
  return list
    .map(({ from, to, angle }) => {
      const at = (r: number, a: number) => {
        const { x, y } = onBoard(r, a);
        return `${x.toFixed(3)} ${y.toFixed(3)}`;
      };
      return `M${at(from, angle)}L${at(to, angle)}A${to} ${to} 0 0 1 ${at(to, angle + 18)}L${at(from, angle + 18)}A${from} ${from} 0 0 0 ${at(from, angle)}Z`;
    })
    .join('');
}
