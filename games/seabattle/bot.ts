import { xorshift32 } from '../../framework/sim/xorshift32';
import { SIDE } from './fleet';
import type { SeaMark, SeaView } from './seabattle';

/** The square next to `cell` in one direction, or -1 at the edge. */
function next(cell: number, dx: number, dy: number): number {
  const [x, y] = [(cell % SIDE) + dx, (cell - (cell % SIDE)) / SIDE + dy];
  return x >= 0 && x < SIDE && y >= 0 && y < SIDE ? y * SIDE + x : -1;
}

/** Where a ship that has been hit at `cell` can go on: along its line if two hits show it, otherwise on all sides. */
function onwards(target: readonly SeaMark[], cell: number): readonly number[] {
  const is = (c: number, mark: SeaMark) => c >= 0 && target[c] === mark;
  const across = is(next(cell, 1, 0), 'hit') || is(next(cell, -1, 0), 'hit');
  const down = is(next(cell, 0, 1), 'hit') || is(next(cell, 0, -1), 'hit');
  const found: number[] = [];
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    if (dx === 0 ? across : down) continue;
    let c = next(cell, dx, dy);
    while (is(c, 'hit')) c = next(c, dx, dy);
    if (is(c, '')) found.push(c);
  }
  return found;
}

/**
 * A shot for the player whose view this is, from what that player can see. It
 * finishes a ship it has hit, and otherwise shoots at random. -1 if there is no
 * square left.
 */
export function seaShot(view: SeaView, random: number): number {
  const { target } = view;
  const all = (mark: SeaMark) => target.flatMap((m, c) => (m === mark ? [c] : []));
  let from: readonly number[] = [];
  for (const cell of all('hit')) if (from.length === 0) from = onwards(target, cell);
  if (from.length === 0) from = all('');
  // Only against a friend who lies: one with ships next to a sunk one.
  if (from.length === 0) from = all('water');
  return from.length === 0 ? -1 : from[(random >>> 8) % from.length]!;
}

/** One player's shots, a function of the seed and of what it sees. */
export function seaBot(seed: number): (view: SeaView) => number {
  let r = xorshift32(seed);
  return (view) => {
    r = xorshift32(r);
    return seaShot(view, r);
  };
}
