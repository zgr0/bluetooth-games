import { rngInt, xorshift32 } from '../../framework/sim/xorshift32';

/**
 * The secret of Sea Battle: where a player's ships are. Pure functions, also for
 * the screen on which the player places them.
 */

export const SIDE = 10;
export const CELLS = SIDE * SIDE;

/** Lengths. The same ships for both players: a Fleet says where they are, never which. */
export const SHIPS: readonly number[] = Object.freeze([5, 4, 3, 3, 2]);

/** The ship's first square, 0..99 row by row. It goes on to the right, or down. */
export type Ship = { readonly cell: number; readonly down: boolean };

/** One per entry of SHIPS, in that order. */
export type Fleet = readonly Ship[];

/** One byte per ship: bit 7 = down, below it the cell. */
export const FLEET_BYTES = SHIPS.length;
const DOWN = 0x80;

/** How far along an axis a ship can begin. */
const lastStart = (i: number) => SIDE - SHIPS[i]!;
const col = (cell: number) => cell % SIDE;
const row = (cell: number) => (cell - (cell % SIDE)) / SIDE;

/** The squares of ship `i`, first to last. Only for a ship on the board. */
export function cellsOf(fleet: Fleet, i: number): readonly number[] {
  const { cell, down } = fleet[i]!;
  return Array.from({ length: SHIPS[i]! }, (_, n) => cell + n * (down ? SIDE : 1));
}

/** The ship on this square, or -1. */
export function shipAt(fleet: Fleet, cell: number): number {
  for (let i = 0; i < fleet.length; i++) if (cellsOf(fleet, i).includes(cell)) return i;
  return -1;
}

function onBoard(i: number, { cell, down }: Ship): boolean {
  return Number.isInteger(cell) && cell >= 0 && cell < CELLS && (down ? row(cell) : col(cell)) <= lastStart(i);
}

/** Whether ships `i` and `j` share a square or touch, corners included. */
function touch(fleet: Fleet, i: number, j: number): boolean {
  const [a, b] = [fleet[i]!, fleet[j]!];
  const wide = (s: Ship, n: number) => (s.down ? 1 : SHIPS[n]!);
  const high = (s: Ship, n: number) => (s.down ? SHIPS[n]! : 1);
  return (
    col(a.cell) <= col(b.cell) + wide(b, j) &&
    col(b.cell) <= col(a.cell) + wide(a, i) &&
    row(a.cell) <= row(b.cell) + high(b, j) &&
    row(b.cell) <= row(a.cell) + high(a, i)
  );
}

/** For each ship, whether it may not be where it is. */
export function conflicts(fleet: Fleet): readonly boolean[] {
  return fleet.map((s, i) => !onBoard(i, s) || fleet.some((o, j) => j !== i && onBoard(j, o) && touch(fleet, i, j)));
}

export function isLegalFleet(fleet: Fleet): boolean {
  return fleet.length === SHIPS.length && !conflicts(fleet).includes(true);
}

/** Ship `i` placed from `cell` on, or as near as the edge of the board allows. */
function placed(fleet: Fleet, i: number, cell: number, down: boolean): Fleet {
  const last = lastStart(i);
  const x = down ? col(cell) : Math.min(col(cell), last);
  const y = down ? Math.min(row(cell), last) : row(cell);
  return fleet.map((s, j) => (j === i ? { cell: y * SIDE + x, down } : s));
}

export function moveShip(fleet: Fleet, i: number, cell: number): Fleet {
  return placed(fleet, i, cell, fleet[i]!.down);
}

export function turnShip(fleet: Fleet, i: number): Fleet {
  return placed(fleet, i, fleet[i]!.cell, !fleet[i]!.down);
}

/** A fleet that is being placed. `picked` is the ship the player has tapped, or -1. */
export type Placing = { readonly fleet: Fleet; readonly picked: number };

/** A tap on a square: on the picked ship it turns it, on another ship it picks that, and on water it moves the picked one there. */
export function tapFleet(p: Placing, cell: number): Placing {
  const { fleet, picked } = p;
  if (picked >= 0 && cellsOf(fleet, picked).includes(cell)) return { fleet: turnShip(fleet, picked), picked };
  const there = shipAt(fleet, cell);
  if (there >= 0) return { fleet, picked: there };
  return picked < 0 ? p : { fleet: moveShip(fleet, picked, cell), picked };
}

export function encodeFleet(fleet: Fleet, out: Uint8Array): number {
  fleet.forEach((s, i) => {
    out[i] = s.cell | (s.down ? DOWN : 0);
  });
  return fleet.length;
}

export function decodeFleet(bytes: Uint8Array): Fleet | null {
  if (bytes.length !== FLEET_BYTES) return null;
  const fleet = Array.from(bytes, (b) => ({ cell: b & ~DOWN, down: (b & DOWN) !== 0 }));
  return fleet.every((s) => s.cell < CELLS) ? fleet : null;
}

/** Places tried for one ship before starting over with an empty board. */
const TRIES = 50;

/** A legal fleet, the same for the same seed. */
export function randomFleet(seed: number): Fleet {
  let r = xorshift32(seed);
  const draw = (n: number) => {
    r = xorshift32(r);
    return rngInt(r >>> 8, n);
  };
  for (;;) {
    const fleet: Ship[] = [];
    for (let i = 0; i < SHIPS.length; i++) {
      for (let n = 0; n < TRIES && fleet.length === i; n++) {
        const down = draw(2) === 1;
        const along = draw(lastStart(i) + 1);
        const across = draw(SIDE);
        fleet.push({ cell: down ? along * SIDE + across : across * SIDE + along, down });
        if (conflicts(fleet).includes(true)) fleet.pop();
      }
      if (fleet.length === i) break;
    }
    if (fleet.length === SHIPS.length) return fleet;
  }
}
