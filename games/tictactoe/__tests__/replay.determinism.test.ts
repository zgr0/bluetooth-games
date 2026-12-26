/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

import type { PlayerIndex } from '../../../framework/gameModule';
import { compareReplays, ReplayInstance, type InputEvent, type InputLog } from '../../../framework/sim/replay';
import { xorshift32 } from '../../../framework/sim/xorshift32';
import { tictactoe, type TttState } from '../tictactoe';
import draw from './fixtures/draw.json';
import guestWins from './fixtures/guest-wins.json';
import hostWins from './fixtures/host-wins.json';
import noisy from './fixtures/noisy.json';

// Recorded input logs replayed on two independent sim instances, interleaved
// tick by tick, asserting equal state hashes on every tick. The golden final
// hashes pin the serialization across runtimes (node here, Hermes on device):
// if one changes, the rules or serializer changed — bump the game version.
// `npm run test:determinism:full` (vitest --mode full) widens the random sweep.

type Fixture = {
  seed: number;
  ticks: number;
  expect: { winner: number; moves: number };
  log: { tick: number; player: number; input: number }[];
  finalHash: number;
};

const FIXTURES: [string, Fixture][] = [
  ['host-wins', hostWins],
  ['guest-wins', guestWins],
  ['draw', draw],
  ['noisy (out-of-turn, occupied, out-of-range, simultaneous inputs)', noisy],
];

const FULL = import.meta.env.MODE === 'full';

/** A random match: each player pokes random cells (legal or not) at random ticks. */
function randomLog(seed: number): { log: InputEvent[]; ticks: number } {
  const log: InputEvent[] = [];
  let r = seed;
  let tick = 0;
  for (let n = 0; n < 40; n++) {
    r = xorshift32(r);
    tick += 1 + (r % 25);
    for (const player of [0, 1] as PlayerIndex[]) {
      r = xorshift32(r);
      if (r % 3 !== 0) log.push({ tick, player, input: (r >>> 8) % 11 });
    }
  }
  return { log, ticks: tick + 5 };
}

describe('tic-tac-toe determinism replay', () => {
  it.each(FIXTURES)('%s: identical hashes per tick on two instances, golden final hash', (_, f) => {
    const log = f.log as InputLog;
    const c = compareReplays(tictactoe, f.seed, log, f.ticks);
    expect(c.divergedAt).toBeNull();
    expect(c.hashA).toBe(f.finalHash);

    const r = new ReplayInstance(tictactoe, f.seed, log);
    for (let t = 0; t < f.ticks; t++) r.advance();
    const s = r.current() as TttState;
    expect({ winner: s.winner, moves: s.moves }).toEqual(f.expect);
  });

  it(`random matches: ${FULL ? 5000 : 200} seeds, every tick hashed on both instances`, () => {
    const n = FULL ? 5000 : 200;
    let finished = 0;
    for (let seed = 1; seed <= n; seed++) {
      const { log, ticks } = randomLog(seed);
      const c = compareReplays(tictactoe, seed, log, ticks);
      expect(c.divergedAt, `seed ${seed}`).toBeNull();
      const r = new ReplayInstance(tictactoe, seed, log);
      for (let t = 0; t < ticks; t++) r.advance();
      if (tictactoe.isTerminal(r.current())) finished++;
    }
    // The sweep must actually reach endings, or it proves little.
    expect(finished).toBeGreaterThan(n / 2);
  });
});
