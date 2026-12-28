import { fixed, FIXED_ONE, mulFixed } from '../../framework/fixed';
import { landingPoint } from './board';

/**
 * How a dart flies. It depends on the landing point and on nothing else, and that
 * is what goes over the wire. So the friend's phone does not get the flight told:
 * it works out the same one, to the last bit.
 *
 * It is only to be looked at. The score is settled before the dart leaves.
 */

/** From the hand to the board: 0.13 s. Longer looks nicer, but the player waits for it. */
export const FLIGHT_TICKS = 8;

/** Where the hand is: below the middle of the board, and nearer, so the dart looks larger. */
const HAND_Y = fixed(260);
const HAND_SIZE = fixed(3);
/** How far the path bulges upward in the middle, in mm. */
const ARC = fixed(30);

export type DartInFlight = {
  /** Of its point, as on the board. */
  readonly x: number;
  readonly y: number;
  /** 1 in the board, more while it is nearer to the eye. */
  readonly size: number;
};

/** The dart `k` ticks after it was thrown. From FLIGHT_TICKS on it is in the board. Null if the code is no place. */
export function flightAt(landing: number, k: number): DartInFlight | null {
  const to = landingPoint(landing);
  if (to === null) return null;
  const t = Math.min(FIXED_ONE, k * fixed(1, FLIGHT_TICKS));
  const rest = FIXED_ONE - t;
  return {
    x: mulFixed(to.x, t),
    y: HAND_Y + mulFixed(to.y - HAND_Y, t) - 4 * mulFixed(ARC, mulFixed(t, rest)),
    size: FIXED_ONE + mulFixed(HAND_SIZE - FIXED_ONE, rest),
  };
}
