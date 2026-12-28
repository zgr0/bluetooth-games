/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

import type { PlayerIndex } from '../../../framework/gameModule';
import { compareReplays, ReplayInstance } from '../../../framework/sim/replay';
import { darts } from '../darts';
import { botRound } from './dartsMatch';
import guestWins from './fixtures/guest-wins.json';
import hostWins from './fixtures/host-wins.json';
import noisy from './fixtures/noisy.json';

// As for the other games: recorded rounds on two independent instances, and golden
// hashes that pin the board, the bust rules and the serialization across runtimes.
// If one changes, one of these changed — bump the game version.

type Fixture = {
  seed: number;
  ticks: number;
  expect: { remaining: number[]; thrown: number; busts: number; ignored: number };
  /** [tick, player, input] */
  log: number[][];
  finalHash: number;
};

const FIXTURES: [string, Fixture][] = [
  ['host-wins', hostWins],
  ['guest-wins, after a bust', guestWins],
  ['noisy (busts, out of turn, places that do not exist)', noisy],
];
const FULL = import.meta.env.MODE === 'full';

describe('darts determinism replay', () => {
  it.each(FIXTURES)('%s: identical hashes per tick on two instances, golden final hash', (_, f) => {
    const log = f.log.map(([tick, player, input]) => ({ tick: tick!, player: player as PlayerIndex, input: input! }));
    const c = compareReplays(darts, f.seed, log, f.ticks);
    expect(c.divergedAt).toBeNull();

    const r = new ReplayInstance(darts, f.seed, log);
    let busts = 0;
    for (let t = 0; t < f.ticks; t++) {
      const before = r.current();
      r.advance();
      if (r.current() !== before && r.current().bust) busts++;
    }
    const { remaining, thrown, over } = r.current();
    expect({ remaining: [...remaining], thrown, busts, ignored: log.length - thrown }).toEqual(f.expect);
    expect(over).toBe(true);
    expect(c.hashA).toBe(f.finalHash);
  });

  it('random rounds full of noise, every tick hashed on both instances', () => {
    let ignored = 0;
    const seeds = FULL ? 2000 : 100;
    for (let seed = 1; seed <= seeds; seed++) {
      const round = botRound(seed, true);
      ignored += round.ignored;
      expect(compareReplays(darts, seed, round.log, round.ticks).divergedAt, `seed ${seed}`).toBeNull();
    }
    expect(ignored).toBeGreaterThan(10 * seeds);
  });
});
