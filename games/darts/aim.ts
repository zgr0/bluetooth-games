import { fixed } from '../../framework/fixed';
import type { Point } from './board';

/**
 * The crosshair moves by itself. First it goes from side to side over the whole
 * board. A touch stops it there, and it goes up and down. The next touch throws.
 *
 * These numbers are the difficulty. The crosshair does about 240 mm a second: 1.5 s
 * from one side to the other, 33 ms over the 8 mm of a double or treble, 130 ms over
 * the width of a sector there. Not tried by hand on a phone yet.
 */
export const SWEEP = {
  /** mm to either side. Past the doubles, or it would turn around in them and be twice as long there. */
  reach: fixed(185),
  /** Ticks there and back. */
  period: 187,
} as const;

/**
 * Where the crosshair is after `across` ticks sideways and then `down` ticks up and
 * down. `aimSeed` is the game's PRNG state, another one for every dart, and decides
 * where both begin. The height is there from the start, so nothing jumps at the touch.
 */
export function crosshairAt(aimSeed: number, across: number, down: number): Point {
  return { x: sweep(across + (aimSeed & 0xffff)), y: sweep(down + (aimSeed >>> 16)) };
}

/** Equally fast everywhere, so every place is equally hard to stop at. */
function sweep(tick: number): number {
  const { reach, period } = SWEEP;
  const way = Math.floor((4 * reach * (tick % period)) / period);
  return way <= 2 * reach ? way - reach : 3 * reach - way;
}
