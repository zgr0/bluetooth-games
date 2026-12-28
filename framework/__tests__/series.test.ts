import { describe, expect, it } from 'vitest';
import { roundWinner, type GameResult } from '../gameModule';
import { applyResult, newSeries, winsNeeded, type BestOf } from '../room/series';

const win = (player: 0 | 1): GameResult => ({ kind: 'win', player });

describe('series', () => {
  it('starts level with no winner', () => {
    expect(newSeries(3)).toEqual({ bestOf: 3, wins: [0, 0], winner: null });
  });

  it.each<[BestOf, number]>([
    [1, 1],
    [3, 2],
    [5, 3],
  ])('best of %i is won with %i wins', (bestOf, need) => {
    expect(winsNeeded(bestOf)).toBe(need);
    let s = newSeries(bestOf);
    for (let i = 1; i < need; i++) {
      s = applyResult(s, win(1));
      expect(s.winner).toBeNull();
    }
    s = applyResult(s, win(1));
    expect(s.wins).toEqual([0, need]);
    expect(s.winner).toBe(1);
  });

  it('returns the same object for a draw', () => {
    const s = newSeries(3, [1, 0]);
    expect(applyResult(s, { kind: 'draw' })).toBe(s);
  });

  it('a proven cheat counts for the friend, and for nobody if both cheated', () => {
    const cheated = (player: 0 | 1 | 'both'): GameResult => ({ kind: 'cheated', player, reason: 'answer' });
    const s = newSeries(3);
    expect(applyResult(s, cheated(0)).wins).toEqual([0, 1]);
    expect(applyResult(s, cheated(1)).wins).toEqual([1, 0]);
    expect(applyResult(s, cheated('both'))).toBe(s);
    expect([win(0), win(1), { kind: 'draw' } as const, cheated(0), cheated('both')].map(roundWinner)).toEqual([0, 1, null, 1, null]);
  });

  it('returns the same object for a win after the series is decided', () => {
    const s = newSeries(3, [2, 0]);
    expect(applyResult(s, win(1))).toBe(s);
  });

  it('shows the winner of a score that is already decided', () => {
    expect(newSeries(3, [2, 0]).winner).toBe(0);
    expect(newSeries(5, [1, 3]).winner).toBe(1);
  });

  it('never shares the wins array with its input', () => {
    const wins: [number, number] = [1, 0];
    const s = newSeries(3, wins);
    expect(s.wins).not.toBe(wins);
    const next = applyResult(s, win(0));
    expect(next.wins).not.toBe(s.wins);
    expect(s.wins).toEqual([1, 0]);
    expect(next.wins).toEqual([2, 0]);
  });
});
