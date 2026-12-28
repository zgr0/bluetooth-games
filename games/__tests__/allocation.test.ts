import { describe, expect, it } from 'vitest';

import type { GameModule, RealtimeGameModule } from '../../framework/gameModule';
import { RollbackEngine } from '../../framework/sim/rollback';
import { pong, type PongState } from '../pong/pong';
import { GAMES } from '../registry';

/**
 * Bytes allocated per simulated frame, rollbacks included: the median over many
 * short windows, so that a garbage collection or a JIT compile inside one of
 * them does not count. Node, not Hermes: this catches our own allocations.
 */
function bytesPerFrame(game: RealtimeGameModule<PongState, never>): number {
  const FRAMES = 500;
  const e = new RollbackEngine(game, 0, 1, 8);
  const samples: number[] = [];
  let t = 0;
  for (let w = 0; w < 60; w++) {
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < FRAMES; i++, t++) {
      // The peer is 4 ticks behind and its input keeps changing: every frame rolls back.
      if (t >= 4) e.receiveRemote(t - 4, 1 + ((t * 977) & 0x7fff));
      e.reconcile();
      e.captureLocal(1 + ((t * 331) & 0x7fff), 0);
      e.step();
    }
    samples.push((process.memoryUsage().heapUsed - before) / FRAMES);
  }
  expect(e.stats.rollbacks).toBeGreaterThan(20_000);
  // The first windows are warm-up.
  return samples.slice(20).sort((a, b) => a - b)[20]!;
}

describe('realtime tick loop', () => {
  // Endless play: a finished round would only measure copying.
  const endless: RealtimeGameModule<PongState, never> = {
    ...pong,
    step(s, inputs, tick, out) {
      pong.step(s, inputs, tick, out);
      out[6] = 0;
      out[7] = 0;
    },
  };

  it('pong and the rollback engine allocate nothing per frame', () => {
    expect(bytesPerFrame(endless)).toBeLessThan(8);
  });

  it('the measurement sees a module that allocates one small object per step', () => {
    const kept: unknown[] = [null];
    const leaky: RealtimeGameModule<PongState, never> = {
      ...endless,
      step(s, inputs, tick, out) {
        endless.step(s, inputs, tick, out);
        kept[0] = { tick };
      },
    };
    expect(bytesPerFrame(leaky)).toBeGreaterThan(50);
  });
});

/** Bytes per tick on which nobody moves. MatchController steps those too, for a deadline. */
function bytesPerIdleTick(game: GameModule<any, any, any>): number {
  const TICKS = 2000;
  const none = new Uint16Array(2);
  const s = game.init(1);
  const samples: number[] = [];
  for (let w = 0; w < 60; w++) {
    const before = process.memoryUsage().heapUsed;
    for (let t = 0; t < TICKS; t++) if (game.step(s, none, t) !== s) throw new Error('not idle');
    samples.push((process.memoryUsage().heapUsed - before) / TICKS);
  }
  return samples.slice(20).sort((a, b) => a - b)[20]!;
}

describe('turn-based games', () => {
  const games = GAMES.filter((g): g is GameModule<any, any, any> => !g.realtime);
  it.each(games.map((g) => [g.name, g] as const))('%s allocates nothing while the players think', (_, g) => {
    expect(bytesPerIdleTick(g)).toBeLessThan(4);
  });
});
