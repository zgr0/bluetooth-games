/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

import type { PlayerIndex } from '../../../framework/gameModule';
import { compareReplays, ReplayInstance } from '../../../framework/sim/replay';
import { memory4, memory6 } from '../memory';
import draw from './fixtures/draw.json';
import guestWins from './fixtures/guest-wins.json';
import hostWins from './fixtures/host-wins.json';
import largeNoisy from './fixtures/large-noisy.json';
import noisy from './fixtures/noisy.json';
import { botRound } from './noisy';

// As for tic-tac-toe: recorded rounds on two independent instances, and golden
// hashes that pin the shuffle and the serialization across runtimes. If one
// changes, the rules or the serializer changed — bump the game version.

type Fixture = {
  seed: number;
  ticks: number;
  expect: { score: number[]; flips: number };
  /** [tick, player, input] */
  log: number[][];
  finalHash: number;
};

const FIXTURES: [string, typeof memory4, Fixture][] = [
  ['4×4 host-wins', memory4, hostWins],
  ['4×4 guest-wins', memory4, guestWins],
  ['4×4 draw', memory4, draw],
  ['4×4 noisy (out of turn, while a miss is showing, a card that is gone, no such card)', memory4, noisy],
  ['6×6 noisy', memory6, largeNoisy],
];
const FULL = import.meta.env.MODE === 'full';

describe('card match determinism replay', () => {
  it.each(FIXTURES)('%s: identical hashes per tick on two instances, golden final hash', (_, game, f) => {
    const log = f.log.map(([tick, player, input]) => ({ tick: tick!, player: player as PlayerIndex, input: input! }));
    const c = compareReplays(game, f.seed, log, f.ticks);
    expect(c.divergedAt).toBeNull();
    const r = new ReplayInstance(game, f.seed, log);
    for (let t = 0; t < f.ticks; t++) r.advance();
    expect({ score: [...r.current().score], flips: log.length }).toEqual(f.expect);
    expect(r.current().phase).toBe('over');
    expect(c.hashA).toBe(f.finalHash);
  });

  it.each([['4×4', memory4, 100, 2000], ['6×6', memory6, 25, 500]] as const)('%s: random rounds full of noise, every tick hashed on both instances', (_, game, few, many) => {
    let ignored = 0;
    const seeds = FULL ? many : few;
    for (let seed = 1; seed <= seeds; seed++) {
      const round = botRound(game, seed, true);
      ignored += round.ignored;
      expect(compareReplays(game, seed, round.log, round.ticks).divergedAt, `seed ${seed}`).toBeNull();
    }
    expect(ignored).toBeGreaterThan(20 * seeds);
  });
});
