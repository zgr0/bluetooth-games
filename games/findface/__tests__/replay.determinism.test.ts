/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

import type { PlayerIndex } from '../../../framework/gameModule';
import { compareReplays, ReplayInstance } from '../../../framework/sim/replay';
import { findface } from '../findface';
import guestWins from './fixtures/guest-wins.json';
import hostWins from './fixtures/host-wins.json';
import noisy from './fixtures/noisy.json';
import { noisyLog } from './noisy';

// As for tic-tac-toe: recorded matches on two independent instances, and golden
// hashes that pin the serialization across runtimes. If one changes, the rules
// or the serializer changed — bump the game version.

type Fixture = {
  seed: number;
  ticks: number;
  expect: { winner: number; answers: number; guess: number };
  /** [tick, player, input] */
  log: number[][];
  finalHash: number;
};

const FIXTURES: [string, Fixture][] = [
  ['host-wins', hostWins],
  ['guest-wins, by the host’s wrong guess', guestWins],
  ['noisy (out of turn, the same twice, no such question, unasked and nonsense answers)', noisy],
];
const FULL = import.meta.env.MODE === 'full';

describe('find the face determinism replay', () => {
  it.each(FIXTURES)('%s: identical hashes per tick on two instances, golden final hash', (_, f) => {
    const log = f.log.map(([tick, player, input]) => ({ tick: tick!, player: player as PlayerIndex, input: input! }));
    const c = compareReplays(findface, f.seed, log, f.ticks);
    expect(c.divergedAt).toBeNull();
    const r = new ReplayInstance(findface, f.seed, log);
    for (let t = 0; t < f.ticks; t++) r.advance();
    const s = r.current();
    expect({ winner: s.game.winner, answers: s.log.length, guess: s.log.at(-1)!.question }).toEqual(f.expect);
    expect(c.hashA).toBe(f.finalHash);
  });

  it(`random matches: ${FULL ? 2000 : 100} seeds, every tick hashed on both instances`, () => {
    for (let seed = 1; seed <= (FULL ? 2000 : 100); seed++) {
      const { log, ticks } = noisyLog(seed);
      const c = compareReplays(findface, seed, log, ticks);
      expect(c.divergedAt, `seed ${seed}`).toBeNull();
    }
  });
});
