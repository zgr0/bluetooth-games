import { describe, expect, it } from 'vitest';

import { cellsOf, conflicts, decodeFleet, encodeFleet, FLEET_BYTES, isLegalFleet, moveShip, randomFleet, SHIPS, shipAt, tapFleet, SIDE, turnShip, type Fleet } from '../fleet';

const at = (x: number, y: number, down = false) => ({ cell: y * SIDE + x, down });

/** Every ship on its own row, with an empty row between them. */
const ROWS: Fleet = [at(0, 0), at(0, 2), at(0, 4), at(0, 6), at(0, 8)];
const withShip = (i: number, ship: Fleet[number]): Fleet => ROWS.map((s, j) => (j === i ? ship : s));

describe('the fleet', () => {
  it('is the same five ships for everyone', () => {
    expect(SHIPS).toEqual([5, 4, 3, 3, 2]);
    expect(ROWS.map((_, i) => cellsOf(ROWS, i).length)).toEqual([...SHIPS]);
  });

  it('a ship lies to the right of its cell, or down from it', () => {
    expect(cellsOf(ROWS, 1)).toEqual([20, 21, 22, 23]);
    expect(cellsOf(withShip(4, at(9, 8, true)), 4)).toEqual([89, 99]);
    expect(shipAt(ROWS, 21)).toBe(1);
    expect(shipAt(ROWS, 24)).toBe(-1);
  });
});

describe('isLegalFleet', () => {
  it('allows ships at the edges and one square apart', () => {
    expect(isLegalFleet(ROWS)).toBe(true);
    expect(isLegalFleet(withShip(4, at(9, 8, true)))).toBe(true);
    expect(isLegalFleet(withShip(4, at(4, 4)))).toBe(true); // (3, 4) is free
  });

  it.each([
    ['over the right edge', withShip(0, at(6, 0))],
    ['over the lower edge', withShip(0, at(9, 6, true))],
    ['on top of another', withShip(4, at(2, 2))],
    ['across another', withShip(4, at(2, 1, true))],
    ['side by side', withShip(4, at(0, 1))],
    ['end to end', withShip(4, at(4, 2))],
    ['corner to corner', withShip(4, at(4, 3))],
    ['outside the board', withShip(4, { cell: 100, down: false })],
    ['before the board', withShip(4, { cell: -1, down: false })],
    ['between two squares', withShip(4, { cell: 80.5, down: false })],
    ['nowhere', withShip(4, { cell: NaN, down: false })],
    ['a ship missing', ROWS.slice(0, 4)],
    ['a ship too many', [...ROWS, at(5, 8)]],
  ])('refuses: %s', (_, fleet) => {
    expect(isLegalFleet(fleet)).toBe(false);
  });

  it('conflicts names the ships in each other’s way, and only those', () => {
    expect(conflicts(ROWS)).toEqual([false, false, false, false, false]);
    expect(conflicts(withShip(4, at(4, 3)))).toEqual([false, true, false, false, true]);
    expect(conflicts(withShip(0, at(6, 0)))).toEqual([true, false, false, false, false]);
  });
});

describe('placing by hand', () => {
  it('a moved or turned ship always stays on the board', () => {
    for (let i = 0; i < SHIPS.length; i++) {
      for (let cell = 0; cell < SIDE * SIDE; cell++) {
        const moved = moveShip(ROWS, i, cell);
        for (const f of [moved, turnShip(moved, i)]) {
          const cells = cellsOf(f, i);
          expect(new Set(cells.map((c) => (f[i]!.down ? c % SIDE : Math.floor(c / SIDE)))).size).toBe(1);
          expect(cells.every((c) => c >= 0 && c < SIDE * SIDE)).toBe(true);
          expect(f.filter((s, j) => j !== i && s !== ROWS[j])).toEqual([]);
        }
        // The square that was tapped is part of the ship.
        expect(cellsOf(moved, i)).toContain(cell);
      }
    }
  });

  it('a tap picks a ship, turns the picked one, or moves it', () => {
    const none = { fleet: ROWS, picked: -1 };
    expect(tapFleet(none, 55)).toBe(none); // nothing there, and nothing picked
    const picked = tapFleet(none, 21);
    expect(picked).toEqual({ fleet: ROWS, picked: 1 });
    expect(tapFleet(picked, 41)).toEqual({ fleet: ROWS, picked: 2 });
    expect(tapFleet(picked, 21)).toEqual({ fleet: turnShip(ROWS, 1), picked: 1 });
    expect(tapFleet(picked, 55)).toEqual({ fleet: moveShip(ROWS, 1, 55), picked: 1 });
  });

  it('where ships lie on each other, the picked one gets the tap', () => {
    const fleet = moveShip(ROWS, 4, 0);
    expect(tapFleet({ fleet, picked: 4 }, 0)).toEqual({ fleet: turnShip(fleet, 4), picked: 4 });
  });

  it('turning changes the direction', () => {
    expect(turnShip(ROWS, 0)[0]).toEqual({ cell: 0, down: true });
    expect(turnShip(turnShip(ROWS, 0), 0)).toEqual(ROWS);
  });
});

describe('bytes', () => {
  const bytesOf = (f: Fleet) => {
    const out = new Uint8Array(FLEET_BYTES);
    expect(encodeFleet(f, out)).toBe(FLEET_BYTES);
    return out;
  };

  it('round trip', () => {
    for (let seed = 1; seed < 500; seed++) expect(decodeFleet(bytesOf(randomFleet(seed)))).toEqual(randomFleet(seed));
    expect(Array.from(bytesOf(withShip(4, at(9, 8, true))))).toEqual([0, 20, 40, 60, 89 | 0x80]);
  });

  it('what no encode has written is null', () => {
    expect(decodeFleet(new Uint8Array(0))).toBeNull();
    expect(decodeFleet(new Uint8Array(4))).toBeNull();
    expect(decodeFleet(new Uint8Array(6))).toBeNull();
    expect(decodeFleet(Uint8Array.of(0, 20, 40, 60, 100))).toBeNull();
    expect(decodeFleet(Uint8Array.of(0, 20, 40, 60, 0xff))).toBeNull();
  });
});

describe('randomFleet', () => {
  it('is legal, depends only on the seed, and uses the whole board', () => {
    const used = new Set<number>();
    const seen = new Set<string>();
    let down = 0;
    let bad = 0;
    for (let seed = 1; seed <= 10_000; seed++) {
      const f = randomFleet(seed);
      if (!isLegalFleet(f)) bad++;
      f.forEach((s, i) => {
        if (s.down) down++;
        for (const c of cellsOf(f, i)) used.add(c);
      });
      seen.add(JSON.stringify(f));
    }
    expect(bad).toBe(0);
    expect(randomFleet(77)).toEqual(randomFleet(77));
    expect(used.size).toBe(SIDE * SIDE);
    expect(seen.size).toBeGreaterThan(9990);
    expect(down).toBeGreaterThan(24_000);
    expect(down).toBeLessThan(26_000);
  });

  it('takes any seed', () => {
    for (const seed of [0, 0xffffffff, 0x80000000]) expect(isLegalFleet(randomFleet(seed))).toBe(true);
  });
});
