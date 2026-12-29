import { describe, expect, it } from 'vitest';

import { compareReplays } from '../../framework/sim/replay';
import { chess, chess10, moverOf } from '../../games/chess/chess';
import { LINKS, phones, whiteIs } from './chessPhones';

describe.each([['without a clock', chess], ['with a clock', chess10]] as const)('chess %s over a link', (_, game) => {
  it.each(LINKS)('%s: both phones agree after every move, and the recorded log replays to the same state', (__, options) => {
    const m = phones(game, 3, options);
    for (let round = 0; round < 2; round++) {
      expect(m.playing()).toBe(true);
      expect(m.guest.current()!.white).toBe(m.host.current()!.white);
      let [seen, compared] = [0, 0];
      const each = () => {
        m.play();
        const n = m.host.commitLog().length;
        if (n === seen || n !== m.guest.commitLog().length) return;
        seen = n;
        compared++;
        expect(m.guest.stateHash()).toBe(m.host.stateHash());
      };
      expect(m.over(each), `round ${round}`).toBe(true);
      expect(m.host.commitLog().length).toBeGreaterThan(80);
      expect(compared).toBeGreaterThan(40);
      const { log, ticks } = m.agree();
      expect(compareReplays(game, m.host.roundSeed(), log, ticks).divergedAt).toBeNull();
      for (const c of m.both) c.requestRematch();
    }
  });
});

describe('what two players settle over a link', () => {
  it.each(LINKS)('%s: a player can resign on the friend’s turn', (_, options) => {
    for (const quits of [0, 1] as const) {
      const m = whiteIs(quits === 0 ? 1 : 0, chess, options);
      expect(moverOf(m.host.current()!)).not.toBe(quits);
      expect(m.both[quits].submit({ kind: 'resign' })).toBe(true);
      expect(m.over(() => {}, 5000)).toBe(true);
      m.agree();
      expect(m.both[quits].snapshot().view!.end).toEqual({ reason: 'resign', outcome: 'lost' });
    }
  });

  it.each(LINKS)('%s: a draw offer reaches the friend, who declines the first and accepts the second', (_, options) => {
    for (const offers of [0, 1] as const) {
      const m = whiteIs(offers, chess, options);
      const [us, friend] = [m.both[offers], m.both[1 - offers]!];
      const sees = (offer: string) => () => friend.snapshot().view!.offer === offer && us.snapshot().view!.offer === (offer === '' ? '' : 'mine');
      expect(us.submit({ kind: 'draw' })).toBe(true);
      expect(m.runUntil(sees('theirs'), 5000)).toBe(true);
      expect(friend.submit({ kind: 'decline' })).toBe(true);
      expect(m.runUntil(sees(''), 5000)).toBe(true);
      // Not again before a move.
      expect(us.submit({ kind: 'draw' })).toBe(false);
      expect(us.submit({ kind: 'move', move: us.snapshot().view!.legal[0]! })).toBe(true);
      expect(m.runUntil(() => friend.snapshot().view!.isMyTurn && !us.snapshot().awaitingHost, 5000)).toBe(true);
      expect(us.submit({ kind: 'draw' })).toBe(true);
      expect(m.runUntil(sees('theirs'), 5000)).toBe(true);
      expect(friend.submit({ kind: 'draw' })).toBe(true);
      expect(m.over(() => {}, 5000)).toBe(true);
      m.agree();
      for (const c of m.both) expect(c.snapshot().view!.end).toEqual({ reason: 'agreed', outcome: 'draw' });
    }
  });

  it.each(LINKS)('%s: two who offer at the same moment have agreed', (_, options) => {
    const m = whiteIs(0, chess, options);
    for (const c of m.both) expect(c.submit({ kind: 'draw' })).toBe(true);
    expect(m.over(() => {}, 5000)).toBe(true);
    m.agree();
    expect(m.host.current()!.end).toEqual({ reason: 'agreed', winner: null });
  });
});
