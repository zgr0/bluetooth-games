/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

import type { PlayerIndex } from '../../../framework/gameModule';
import { answerInput } from '../../../framework/sim/privateGame';
import { compareReplays, ReplayInstance, type InputEvent } from '../../../framework/sim/replay';
import { xorshift32 } from '../../../framework/sim/xorshift32';
import { seaBot } from '../bot';
import { randomFleet } from '../fleet';
import { seabattle } from '../seabattle';
import guestWins from './fixtures/guest-wins.json';
import hostWins from './fixtures/host-wins.json';
import noisy from './fixtures/noisy.json';
import { seaMatch } from './seaMatch';

// As for tic-tac-toe: recorded matches on two independent instances, and golden
// hashes that pin the serialization across runtimes. If one changes, the rules
// or the serializer changed — bump the game version.

type Fixture = {
  seed: number;
  ticks: number;
  expect: { winner: number; sunk: number[]; answers: number };
  /** [tick, player, input] */
  log: number[][];
  finalHash: number;
};

const FIXTURES: [string, Fixture][] = [
  ['host-wins', hostWins],
  ['guest-wins', guestWins],
  ['noisy (out of turn, same square twice, no such square, unasked and nonsense answers)', noisy],
];
const FULL = import.meta.env.MODE === 'full';

/** Two bots, with inputs in between that the rules must ignore. */
function noisyLog(seed: number): { log: InputEvent[]; ticks: number } {
  const m = seaMatch(seed, [randomFleet(seed), randomFleet(seed + 1)]);
  const bots = [seaBot(seed), seaBot(seed + 2)];
  let r = seed;
  while (!seabattle.isTerminal(m.state())) {
    r = xorshift32(r);
    const player = ((r >>> 9) & 1) as PlayerIndex;
    if (r % 4 === 0) m.put(player, answerInput((r >>> 12) % 5));
    if (r % 4 === 1 && m.state().game.turn !== player) m.put(player, (r >>> 12) % 120);
    const turn = m.state().game.turn;
    if (seabattle.isTerminal(m.state())) break;
    m.shoot(turn, bots[turn]!(m.view(turn)), r % 50 === 7 ? 99 : undefined);
  }
  return { log: m.log, ticks: m.tick() + 5 };
}

describe('sea battle determinism replay', () => {
  it.each(FIXTURES)('%s: identical hashes per tick on two instances, golden final hash', (_, f) => {
    const log = f.log.map(([tick, player, input]) => ({ tick: tick!, player: player as PlayerIndex, input: input! }));
    const c = compareReplays(seabattle, f.seed, log, f.ticks);
    expect(c.divergedAt).toBeNull();
    const r = new ReplayInstance(seabattle, f.seed, log);
    for (let t = 0; t < f.ticks; t++) r.advance();
    const s = r.current();
    expect({ winner: s.game.winner, sunk: [...s.game.sunk], answers: s.log.length }).toEqual(f.expect);
    expect(c.hashA).toBe(f.finalHash);
  });

  it(`random matches: ${FULL ? 2000 : 100} seeds, every tick hashed on both instances`, () => {
    for (let seed = 1; seed <= (FULL ? 2000 : 100); seed++) {
      const { log, ticks } = noisyLog(seed);
      const c = compareReplays(seabattle, seed, log, ticks);
      expect(c.divergedAt, `seed ${seed}`).toBeNull();
    }
  });
});
