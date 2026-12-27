/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

import { hashState } from '../../../framework/sim/hash';
import { compareReplays, replay, type InputEvent } from '../../../framework/sim/replay';
import { RollbackEngine } from '../../../framework/sim/rollback';
import { xorshift32 } from '../../../framework/sim/xorshift32';
import { pongBot } from '../bot';
import { pong, PONG } from '../pong';
import { botMatch, GOLDEN, matchHash } from './botMatch';

// Part of `npm run test:determinism`, which the edit hook runs on every save:
// a few matches here, many in `:full`.

const FULL = import.meta.env.MODE === 'full';

describe('pong determinism replay', () => {
  // Pinned across runtimes (node here, Hermes on the phone). The hash runs over
  // EVERY tick: two different matches can end on the same board. If one changes, the
  // rules, the bot or the serializer changed; for rules, bump the game's version.
  it.each(GOLDEN)('seed %i: two interleaved instances match on every tick, and the whole match has the golden hash', (seed, golden) => {
    const m = botMatch(seed);
    expect(pong.isTerminal(m.final)).toBe(true);
    const c = compareReplays(pong, seed, m.log, m.ticks);
    expect(c.divergedAt).toBeNull();
    expect(matchHash(seed, m)).toBe(golden);
  });

  it('bot matches end, have rallies, and the ball never leaves the field sideways or jumps', () => {
    const wins = [0, 0];
    let hits = 0;
    let points = 0;
    for (let seed = 1; seed <= (FULL ? 500 : 20); seed++) {
      const m = botMatch(seed);
      expect(pong.isTerminal(m.final), `seed ${seed}`).toBe(true);
      expect(m.inBounds, `seed ${seed}`).toBe(true);
      hits += m.hits;
      points += m.final[PONG.SCORE0]! + m.final[PONG.SCORE1]!;
      const r = pong.result(m.final)!;
      if (r.kind === 'win') wins[r.player]!++;
    }
    expect(Math.min(...wins)).toBeGreaterThan(0);
    // Over all matches: a single one can be a quick walkover.
    expect(hits).toBeGreaterThan(2 * points);
  });

  it('two rollback engines fed late, in bursts, agree with a plain replay on every confirmed tick', () => {
    const scratch = new Uint8Array(pong.maxStateBytes);
    for (let seed = 1; seed <= (FULL ? 100 : 5); seed++) {
      const es = [new RollbackEngine(pong, 0, seed, 8), new RollbackEngine(pong, 1, seed, 8)] as const;
      const bots = [pongBot(seed, 0), pongBot(seed + 1000, 1)] as const;
      const hashes: number[][] = [[], []];
      const pressed: number[][] = [[], []];
      let r = seed;
      for (let frame = 0; frame < 1500; frame++) {
        for (const me of [0, 1] as const) {
          const mine = es[me];
          const theirs = es[me === 0 ? 1 : 0];
          r = xorshift32(r);
          if (r % 4 === 0) {
            for (let t = mine.lastRemote() + 1; t <= theirs.newestLocal() - ((r >>> 4) % 4); t++) {
              expect(mine.receiveRemote(t, theirs.localInput(t))).toBe(true);
            }
          }
          mine.reconcile();
          mine.captureLocal(pong.encodeInput(bots[me](mine.stateAt(mine.present()))), 0);
          pressed[me]![mine.newestLocal()] = mine.localInput(mine.newestLocal());
          mine.step();
          // Read confirmed states while they are still in the ring.
          for (let n = hashes[me]!.length + 1; n <= mine.confirmedTicks(); n++) hashes[me]!.push(hashState(pong, mine.stateAt(n), scratch));
        }
      }
      const n = Math.min(hashes[0]!.length, hashes[1]!.length);
      expect(n).toBeGreaterThan(500);
      const log: InputEvent[] = [];
      for (let tick = 0; tick < n; tick++) {
        for (const player of [0, 1] as const) if (pressed[player]![tick] !== 0) log.push({ tick, player, input: pressed[player]![tick]! });
      }
      const truth: number[] = [];
      replay(pong, seed, log, n, (_, h) => truth.push(h));
      expect(hashes[0]!.slice(0, n), `host, seed ${seed}`).toEqual(truth);
      expect(hashes[1]!.slice(0, n), `guest, seed ${seed}`).toEqual(truth);
      for (const e of es) expect(e.stats.rollbacks).toBeGreaterThan(20);
    }
  });
});
