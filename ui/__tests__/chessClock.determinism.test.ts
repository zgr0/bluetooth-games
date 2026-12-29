import { describe, expect, it } from 'vitest';

import { chess10, ticksLeft } from '../../games/chess/chess';
import { LINKS, whiteIs } from './chessPhones';

const TIME = 10 * 60 * 60;

describe('the clock over a link', () => {
  it.each(LINKS)('%s: when a player runs out of time the host ends the round, and both phones have shown the same time but for a second', (_, options) => {
    for (const white of [0, 1] as const) {
      const m = whiteIs(white, chess10, options);
      let apart = 0;
      const each = () => {
        m.tick();
        if (m.both.some((c) => c.snapshot().phase.kind !== 'playing')) return;
        for (const p of [0, 1] as const) apart = Math.max(apart, Math.abs(m.clocks[0]!.seconds[p] - m.clocks[1]!.seconds[p]));
      };
      expect(m.over(each)).toBe(true);
      const { log } = m.agree();
      // Exactly one input, and at the first tick at which it is true.
      expect(log).toEqual([{ tick: TIME, player: 0, input: chess10.encodeInput({ kind: 'flag' }) }]);
      expect(m.host.current()!.end).toEqual({ reason: 'time', winner: 1 - white });
      m.tick();
      for (const c of m.clocks) expect(c.seconds[white]).toBe(0);
      expect(apart).toBeLessThanOrEqual(1);
    }
  });

  it.each(LINKS)('%s: a move that the guest makes in its last moment and that arrives too late is taken back on its phone', (_, options) => {
    const m = whiteIs(1, chess10, options);
    // By the host's clock. The guest's started later, by as long as a message takes, so it still shows some time.
    const last = () => ticksLeft(m.host.current()!, 1, m.host.roundTick()) <= 1;
    expect(m.runUntil(last, 601_000, m.tick)).toBe(true);
    const [move] = m.guest.snapshot().view!.legal;
    expect(m.guest.submit({ kind: 'move', move: move! })).toBe(true);
    expect(m.guest.snapshot()).toMatchObject({ awaitingHost: true, view: { isMyTurn: false } });
    expect(m.over(m.tick, 5000)).toBe(true);
    m.agree();
    expect(m.guest.snapshot()).toMatchObject({ awaitingHost: false, view: { sans: [], end: { reason: 'time', outcome: 'lost' } } });
  });
});
