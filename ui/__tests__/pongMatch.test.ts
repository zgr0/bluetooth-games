import { describe, expect, it } from 'vitest';

import { realtimePairOf } from '../../framework/__tests__/realtimeHarness';
import { pongBot } from '../../games/pong/bot';
import { pong, PONG, WIN_SCORE } from '../../games/pong/pong';

describe('a whole pong match over a bad link', () => {
  it('both phones agree on the winner and the final board, and a rematch starts clean', () => {
    const m = realtimePairOf({ game: pong, bot: pongBot, options: 'bad', seed: 9 });
    const wins = [0, 0];
    for (let round = 0; round < 2; round++) {
      expect(m.runUntil(() => m.phones.every((p) => p.ctl.snapshot().phase.kind === 'round_over'), 600_000)).toBe(true);
      const [h, g] = m.phones.map((p) => p.ctl.snapshot().phase);
      if (h?.kind !== 'round_over' || g?.kind !== 'round_over' || h.result.kind !== 'win') throw new Error('unreachable');
      expect(g.result).toEqual(h.result);
      const board = m.host.ctl.view()!;
      expect(m.guest.ctl.view()).toEqual(board);
      expect(board[h.result.player === 0 ? PONG.SCORE0 : PONG.SCORE1]).toBe(WIN_SCORE);
      wins[h.result.player]!++;
      for (const p of m.phones) {
        expect(p.ctl.snapshot().score).toEqual(wins);
        expect(p.session.stats().maxQueueDepth).toBeLessThanOrEqual(1);
        p.ctl.requestRematch();
      }
      expect(m.runUntil(() => m.phones.every((p) => p.ctl.snapshot().phase.kind === 'playing' && p.ctl.stats().tick > 5), 5000)).toBe(true);
      for (const p of m.phones) expect([p.ctl.view()![PONG.SCORE0], p.ctl.view()![PONG.SCORE1]]).toEqual([0, 0]);
    }
  });
});
