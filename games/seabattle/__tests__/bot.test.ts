import { describe, expect, it } from 'vitest';

import { seaBot, seaShot } from '../bot';
import { CELLS, randomFleet } from '../fleet';
import { seabattle, type SeaMark, type SeaView } from '../seabattle';
import { seaMatch } from './seaMatch';

const seen = (marks: Record<number, SeaMark>, rest: SeaMark = ''): SeaView => ({
  isMyTurn: true, own: [], fleet: null, open: -1, last: null, afloat: [], hits: 0,
  target: Array.from({ length: CELLS }, (_, c) => marks[c] ?? rest),
});
/** Every shot it may choose. */
const choices = (v: SeaView) => {
  const s = new Set<number>();
  for (let r = 0; r < 200; r++) s.add(seaShot(v, r << 8));
  return [...s].sort((a, b) => a - b);
};

describe('the bot', () => {
  it('goes on around a hit, and along the line of two', () => {
    expect(choices(seen({ 55: 'hit' }))).toEqual([45, 54, 56, 65]);
    expect(choices(seen({ 55: 'hit', 56: 'hit' }))).toEqual([54, 57]);
    expect(choices(seen({ 45: 'hit', 55: 'hit', 35: 'miss' }))).toEqual([65]);
    expect(choices(seen({ 9: 'hit' }))).toEqual([8, 19]); // not around the corner of the board
  });

  it('otherwise shoots anywhere but at known water', () => {
    expect(choices(seen({ 3: '', 7: '', 50: 'sunk' }, 'water'))).toEqual([3, 7]);
    expect(choices(seen({ 50: 'water' }, 'miss'))).toEqual([50]);
    expect(choices(seen({}, 'miss'))).toEqual([-1]);
  });

  it('plays every match to its end, and mostly long before the last square', () => {
    let shots = 0;
    const wins = [0, 0];
    for (let seed = 1; seed <= 100; seed++) {
      const m = seaMatch(seed, [randomFleet(seed), randomFleet(seed + 1000)]);
      const bots = [seaBot(seed), seaBot(seed + 5000)];
      while (!seabattle.isTerminal(m.state())) {
        const p = m.state().game.turn;
        expect(m.shoot(p, bots[p]!(m.view(p))), `seed ${seed}`).not.toBeNull();
      }
      const r = seabattle.result(m.state())!;
      expect(r.kind === 'win' && m.state().game.sunk[r.player]).toBe(5);
      wins[r.kind === 'win' ? r.player : 0]!++;
      shots += m.state().log.length;
    }
    expect(shots / 100).toBeLessThan(120);
    expect(Math.min(...wins)).toBeGreaterThan(25);
  });
});
