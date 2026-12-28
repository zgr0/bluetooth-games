import { describe, expect, it } from 'vitest';

import { scoreAt } from '../board';
import { aimFor } from '../bot';
import { applyDart } from '../rules501';
import { botRound } from './dartsMatch';

describe('the bot', () => {
  it.each([
    [501, 'treble', 20], [81, 'treble', 20], [80, 'single', 20], [61, 'single', 20], [60, 'single', 20], [53, 'single', 13], [52, 'single', 20], [51, 'single', 19],
    [50, 'bull', 0], [49, 'single', 17], [41, 'single', 9], [40, 'double', 20], [39, 'single', 7], [32, 'double', 16], [17, 'single', 1], [3, 'single', 1], [2, 'double', 1],
  ])('with %i left it aims at the %s %i', (left, bed, sector) => {
    const { x, y } = aimFor(left);
    expect(scoreAt(x, y)).toMatchObject({ bed, sector });
  });

  it('never aims at a bust', () => {
    for (let left = 2; left <= 501; left++) {
      const { x, y } = aimFor(left);
      expect(applyDart(left, scoreAt(x, y)).outcome, `${left}`).not.toBe('bust');
    }
  });

  it('gets to the end, sometimes over a bust, and is no machine', () => {
    let busts = 0;
    const wins = [0, 0];
    let darts = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const r = botRound(seed, false);
      expect(r.state.over).toBe(true);
      wins[r.state.turn]!++;
      busts += r.busts;
      darts += r.log.length;
    }
    expect(Math.min(...wins)).toBeGreaterThan(60);
    expect(busts).toBeGreaterThan(10);
    // Of both players together. Nine darts each would be perfect.
    expect(darts / 200).toBeGreaterThan(40);
    expect(darts / 200).toBeLessThan(120);
  });
});
