import { describe, expect, it } from 'vitest';

import { linkOptions, type LinkOptions } from '../../transport/fake/profiles';
import { compareReplays, replay } from '../sim/replay';
import { hideAndSeek } from './hideAndSeek';
import { players, privatePair } from './privateHarness';

const LINKS: [string, LinkOptions][] = [
  ['good', linkOptions('good')],
  ['typical', linkOptions('typical')],
  ['bad', linkOptions('bad')],
  // The preset keeps the order, as RFCOMM does.
  ['bad + reorder', linkOptions('bad', { reorder: true })],
];

describe('private game: full matches', () => {
  it.each(LINKS)('%s: both phones agree on every round, and the recorded log replays to the same state', (_, options) => {
    const game = hideAndSeek();
    for (let seed = 1; seed <= 4; seed++) {
      const m = privatePair({ options, seed });
      const play = players(m.both, seed);
      const score = [0, 0];
      for (let round = 0; round < 3; round++) {
        expect(m.over(120_000, play), `seed ${seed} round ${round}`).toBe(true);
        const p = m.host.snapshot().phase;
        if (p.kind !== 'round_over') throw new Error('unreachable');
        expect(p.result.kind).toBe('win'); // nobody cheats here
        if (p.result.kind === 'win') score[p.result.player]!++;
        expect(m.guest.snapshot().phase).toMatchObject({ result: p.result });
        expect([m.host.snapshot().score, m.guest.snapshot().score]).toEqual([score, score]);

        const log = m.host.commitLog();
        expect(m.guest.commitLog()).toEqual(log);
        expect(m.guest.stateHash()).toBe(m.host.stateHash());
        expect(m.guest.current()!.log).toEqual(m.host.current()!.log);
        const ticks = log.at(-1)!.tick + 1;
        const seedOfRound = m.host.roundSeed();
        expect(compareReplays(game, seedOfRound, log, ticks).divergedAt).toBeNull();
        expect(replay(game, seedOfRound, log, ticks)).toBe(m.host.stateHash());

        // Each has seen what the other hid.
        const [h, g] = m.both.map((c) => c.snapshot().secret!);
        expect(h!.theirs).toEqual(g!.mine);
        expect(g!.theirs).toEqual(h!.mine);
        for (const c of m.both) c.requestRematch();
        expect(m.playing()).toBe(true);
      }
    }
  });
});
