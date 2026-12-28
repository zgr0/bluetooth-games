import { describe, expect, it } from 'vitest';

import { linkOptions, type LinkOptions } from '../../transport/fake/profiles';
import { MessageCodec } from '../match/messages';
import { compareReplays, replay } from '../sim/replay';
import { lamp } from './lamp';
import { matchPair } from './matchHarness';

// A turn-based game may let something happen at a tick of its own choosing,
// without a move (gameModule.ts, `step`). Nothing goes over the link for it.

const LINKS: [string, LinkOptions][] = [
  ['good', linkOptions('good')],
  ['typical', linkOptions('typical')],
  ['bad', linkOptions('bad')],
  ['bad + reorder', linkOptions('bad', { reorder: true })],
];
const BURN = 40;

/** Both phones are in the round, and the player to move has just switched the lamp on. */
function lit(burnTicks = BURN) {
  const m = matchPair({ host: lamp({ burnTicks }), seed: 3 });
  m.runUntil(() => m.guest.snapshot().phase.kind === 'playing', 3000);
  const [mover, waiter] = m.host.snapshot().view!.isMyTurn ? [m.host, m.guest] : [m.guest, m.host];
  return { m, mover, waiter };
}

describe('a deadline in a turn-based game', () => {
  it('passes on both phones without a move, and each tells its UI once', () => {
    const { m, mover, waiter } = lit();
    expect(mover.submit('on')).toBe(true);
    m.run(200);
    for (const c of [m.host, m.guest]) expect(c.snapshot().view).toMatchObject({ on: true, isMyTurn: false });
    const news = [0, 0];
    m.host.onChange(() => news[0]!++);
    m.guest.onChange(() => news[1]!++);
    m.run(1000);
    expect(mover.snapshot().view).toMatchObject({ on: false, isMyTurn: false });
    expect(waiter.snapshot().view).toMatchObject({ on: false, isMyTurn: true });
    expect(news).toEqual([1, 1]);
    expect(m.guest.stateHash()).toBe(m.host.stateHash());
    expect(m.host.commitLog()).toHaveLength(1);
    expect(m.guest.commitLog()).toEqual(m.host.commitLog());
  });

  it('a move before it is refused on either phone, also one that the guest sends all the same', () => {
    const { m, mover, waiter } = lit();
    mover.submit('on');
    m.run(200);
    expect(m.host.submit('on')).toBe(false);
    expect(m.guest.submit('on')).toBe(false);
    m.guestSession.sendReliable(new MessageCodec().moveReq(0, 1));
    m.run(100);
    expect(m.host.commitLog()).toHaveLength(1);
    expect(m.guest.snapshot().phase.kind).toBe('playing');
    m.run(600);
    expect(waiter.submit('on')).toBe(true);
    m.run(200);
    expect(m.host.commitLog()).toHaveLength(2);
  });

  it('a refused move is not committed because a deadline passes in the same step', () => {
    // The second move of a tick is tried at the next one, where this lamp is off already.
    let m = lit(1).m;
    if (!m.host.snapshot().view!.isMyTurn) {
      m.guest.submit('on');
      m.runUntil(() => m.host.snapshot().view!.isMyTurn, 1000);
    }
    const before = m.host.commitLog().length;
    expect(m.host.submit('on')).toBe(true);
    expect(m.host.submit('on')).toBe(false);
    expect(m.host.commitLog()).toHaveLength(before + 1);
    m.run(500);
    expect(m.guest.snapshot().phase.kind).toBe('playing');
    expect(m.guest.stateHash()).toBe(m.host.stateHash());
  });

  it.each(LINKS)('%s: whole rounds agree, and the log replays to the same state', (_, options) => {
    const game = lamp({ burnTicks: BURN });
    for (const seed of [1, 2, 3, 4]) {
      const m = matchPair({ host: game, options, seed });
      const play = () => {
        for (const c of [m.host, m.guest]) {
          const s = c.snapshot();
          if (s.phase.kind === 'playing' && s.view!.isMyTurn && !s.awaitingHost) c.submit('on');
        }
      };
      const over = () => [m.host, m.guest].every((c) => c.snapshot().phase.kind === 'round_over');
      expect(m.runUntil(over, 60_000, play), `seed ${seed}`).toBe(true);
      const log = m.host.commitLog();
      expect(log).toHaveLength(6);
      expect(m.guest.commitLog()).toEqual(log);
      expect(m.guest.stateHash()).toBe(m.host.stateHash());
      const ticks = log.at(-1)!.tick + 1;
      expect(compareReplays(game, m.host.roundSeed(), log, ticks).divergedAt).toBeNull();
      expect(replay(game, m.host.roundSeed(), log, ticks)).toBe(m.host.stateHash());
    }
  });
});
