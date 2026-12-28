/**
 * Which candidates the player has flipped down in Find the Face. Only a help for
 * this player's own eyes: the rules and the friend never get to know it.
 *
 * It is the list of all taps. A character is down after an odd number of them, so
 * taking the last one away undoes it, whichever way it went.
 */
export type Flips = readonly number[];

export const NO_FLIPS: Flips = [];

export function flip(flips: Flips, character: number): Flips {
  return [...flips, character];
}

export function undo(flips: Flips): Flips {
  return flips.length === 0 ? flips : flips.slice(0, -1);
}

export function isDown(flips: Flips, character: number): boolean {
  return flips.filter((c) => c === character).length % 2 === 1;
}
