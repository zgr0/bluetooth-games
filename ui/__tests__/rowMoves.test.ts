import { describe, expect, it } from 'vitest';

import { SETTLE_MS } from '../pressGuard';
import { rowsAfter, rowTapCounts, type Row } from '../rowMoves';

/** Shows one list after the other. `works` lists the rows that take a tap. */
function list(...first: string[]) {
  let rows: readonly Row[] = rowsAfter([], first, 0);
  return {
    show: (now: number, ...keys: string[]) => {
      rows = rowsAfter(rows, keys, now);
    },
    works: (down: number) => rows.filter((r) => rowTapCounts(rows, r.key, down)).map((r) => r.key),
    rows: () => rows,
  };
}

describe('a tap on a row of a list that changes', () => {
  it('a new row at the end holds up no other, only itself: what was there a moment ago was something else', () => {
    const l = list('a', 'b');
    l.show(1000, 'a', 'b', 'c');
    expect(l.works(1001)).toEqual(['a', 'b']);
    expect(l.works(1000 + SETTLE_MS - 1)).toEqual(['a', 'b']);
    expect(l.works(1000 + SETTLE_MS)).toEqual(['a', 'b', 'c']);
  });

  it('a row that goes holds up those below it, which move up, and not those above it', () => {
    const l = list('a', 'b', 'c', 'd');
    l.show(1000, 'a', 'c', 'd');
    // The finger came down before the change, so it was meant for the row that was there.
    expect(l.works(999)).toEqual(['a']);
    expect(l.works(1000 + SETTLE_MS - 1)).toEqual(['a']);
    expect(l.works(1000 + SETTLE_MS)).toEqual(['a', 'c', 'd']);
  });

  it('a new game in the place of one that has just gone does not take its tap', () => {
    const l = list('a', 'b');
    l.show(1000, 'a', 'c');
    expect(l.works(1100)).toEqual(['a']);
  });

  it('each move counts from its own time, and a list that says the same again changes nothing', () => {
    const l = list('a', 'b', 'c');
    l.show(1000, 'b', 'c');
    const rows = l.rows();
    l.show(1200, 'b', 'c');
    expect(l.rows()).toEqual(rows);
    l.show(1300, 'b');
    expect(l.works(1000 + SETTLE_MS)).toEqual(['b']);
    l.show(2000, 'b', 'c'); // back again, as a new one
    expect(l.works(2001)).toEqual(['b']);
  });

  it('a stranger whose games come and go all the time cannot block the rows above them', () => {
    const l = list('friend', 'other');
    for (let i = 0; i < 200; i++) {
      const now = 1000 + i * 20;
      l.show(now, 'friend', 'other', ...Array.from({ length: i % 18 }, (_, k) => `x${i - k}`));
      expect(l.works(now + 1).slice(0, 2)).toEqual(['friend', 'other']);
    }
  });

  it('a row that is not on the list takes none', () => {
    expect(rowTapCounts(rowsAfter([], ['a'], 0), 'b', 1e6)).toBe(false);
    expect(rowTapCounts([], 'a', 1e6)).toBe(false);
  });
});
