import { describe, expect, it } from 'vitest';

import type { PlayerIndex } from '../../../framework/gameModule';
import { memoryBot } from '../bot';
import { memory4, memory6, SHOW_TICKS, type MemoryView } from '../memory';
import { memoryMatch } from './memoryMatch';

/** A row of cards: a number is face up, null face down, and 'x' was taken. */
const see = (...cards: (number | null | 'x')[]): MemoryView => ({
  side: 0, isMyTurn: true, showing: false, pairs: 0, friendPairs: 0,
  faces: cards.map((c) => (c === null ? -1 : c === 'x' ? 9 : c)),
  owners: cards.map((c) => (c === 'x' ? 'mine' : '')),
});

describe('the bot', () => {
  it('takes a pair it has seen, one card after the other', () => {
    const b = memoryBot(1);
    b.watch(see(5, null, null, null));
    b.watch(see(null, null, null, 5));
    expect(b.choose(see(null, null, null, null))).toBe(0);
    expect(b.choose(see(5, null, null, null))).toBe(3);
  });

  it('otherwise turns a card it does not know', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const b = memoryBot(seed);
      b.watch(see(5, null, null, 6));
      expect([1, 2]).toContain(b.choose(see(null, null, null, null)));
      expect(b.choose(see(null, 'x', 'x', null))).not.toBe(1);
      expect(b.choose(see('x', 'x', 'x', 'x'))).toBe(-1);
    }
  });

  /** What bots of many seeds turn first, after they have seen the same. */
  const choices = (before: (b: ReturnType<typeof memoryBot>) => void, now: MemoryView) => {
    const cells = new Set<number>();
    for (let seed = 1; seed <= 60; seed++) {
      const b = memoryBot(seed);
      before(b);
      cells.add(b.choose(now));
    }
    return [...cells].sort((a, b) => a - b);
  };

  it('forgets a card after six others', () => {
    const row = (cell: number, face: number) => see(...Array.from({ length: 10 }, (_, i) => (i === cell ? face : null)));
    const seen = (others: number) => (b: ReturnType<typeof memoryBot>) => {
      b.watch(row(0, 1));
      for (let c = 1; c <= others; c++) b.watch(row(c, 10 + c));
    };
    // Its twin turns up at 9.
    expect(choices(seen(5), row(9, 1))).toEqual([0]);
    expect(choices(seen(6), row(9, 1))).toEqual([0, 7, 8]);
  });

  it('forgets everything for a new round', () => {
    const down = see(null, null, null);
    expect(choices((b) => b.watch(see(3, 3, null)), down)).toEqual([0]);
    expect(choices((b) => { b.watch(see(3, 3, null)); b.forget(); }, down)).toEqual([0, 1, 2]);
  });

  it.each([['4×4', memory4], ['6×6', memory6]] as const)('plays every round of %s to its end, and either side wins', (_, game) => {
    const wins = [0, 0];
    for (let seed = 1; seed <= 60; seed++) {
      const m = memoryMatch(game, seed);
      const bots = [memoryBot(seed), memoryBot(seed + 1000)];
      while (!game.isTerminal(m.state())) {
        ([0, 1] as const).forEach((p) => bots[p]!.watch(m.view(p)));
        const p = m.state().turn as PlayerIndex;
        if (m.view(p).isMyTurn) expect(m.flip(p, bots[p]!.choose(m.view(p))), `seed ${seed}`).toBe(true);
        else m.wait(SHOW_TICKS);
        expect(m.tick()).toBeLessThan(20_000);
      }
      const r = game.result(m.state())!;
      if (r.kind === 'win') wins[r.player]!++;
    }
    expect(Math.min(...wins)).toBeGreaterThan(12);
  });
});
