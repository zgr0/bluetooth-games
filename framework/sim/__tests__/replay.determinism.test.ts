import { describe, expect, it } from 'vitest';

import type { GameModule, Inputs } from '../../gameModule';
import { compareReplays, isValidLog, replay, type InputEvent, type InputLog } from '../replay';
import { xorshift32 } from '../xorshift32';

// Harness tests use a tiny inline module: framework/ may not import games/.
// Tic-tac-toe's own replay suite lives in games/tictactoe/__tests__/.
// Keep this file well under a second — the PostToolUse hook runs it on every edit.

type Acc = { readonly total: number; readonly rng: number; readonly last: number };

/** Changes state on EVERY tick (rng advances), plus inputs fold into `total`. */
const accumulator: GameModule<Acc, Acc, number> = {
  id: 0xf0,
  version: 1,
  name: 'accumulator',
  maxStateBytes: 12,
  init: (seed) => ({ total: 0, rng: xorshift32(seed), last: 0 }),
  step(s, inputs, tick) {
    const rng = xorshift32(s.rng);
    const add = (inputs[0]! * 3 + inputs[1]! * 7 + (rng & 0xf)) | 0;
    return { total: (s.total + add + (tick & 1)) | 0, rng, last: tick };
  },
  isTerminal: () => false,
  result: () => null,
  serialize(s, out) {
    const v = new DataView(out.buffer, out.byteOffset, out.byteLength);
    v.setInt32(0, s.total);
    v.setUint32(4, s.rng);
    v.setUint32(8, s.last);
    return 12;
  },
  encodeInput: (n) => n,
  render: { view: (s) => s },
};

/** A module that reads state outside its arguments: the bug class the harness exists for. */
function leakyModule(): GameModule<Acc, Acc, number> {
  let calls = 0; // shared between every instance using this module object
  return {
    ...accumulator,
    step(s: Readonly<Acc>, inputs: Readonly<Inputs>, tick: number) {
      calls++;
      const n = accumulator.step(s, inputs, tick);
      return calls === 37 ? { ...n, total: n.total + 1 } : n;
    },
  };
}

function randomLog(seed: number, ticks: number, density: number): InputEvent[] {
  const log: InputEvent[] = [];
  let r = seed;
  for (let t = 0; t < ticks; t++) {
    for (const player of [0, 1] as const) {
      r = xorshift32(r);
      if (r % 100 < density) log.push({ tick: t, player, input: (r >>> 8) & 0xffff });
    }
  }
  return log;
}

describe('determinism replay harness', () => {
  it('two independent sims replaying the same inputs + seed produce identical state hashes per tick', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const log = randomLog(seed, 500, 20);
      const c = compareReplays(accumulator, seed, log, 500);
      expect(c.divergedAt, `seed ${seed}`).toBeNull();
      expect(c.ticks).toBe(500);
      expect(c.hashA).toBe(c.hashB);
    }
  });

  it('per-tick hashes are reproducible across runs and actually depend on the inputs', () => {
    const log = randomLog(7, 300, 30);
    const h1: number[] = [];
    const h2: number[] = [];
    replay(accumulator, 7, log, 300, (_, h) => h1.push(h));
    replay(accumulator, 7, log, 300, (_, h) => h2.push(h));
    expect(h1).toEqual(h2);
    expect(new Set(h1).size).toBeGreaterThan(290); // state moves every tick

    const tweaked: InputLog = log.map((e, i) => (i === 10 ? { ...e, input: e.input ^ 1 } : e));
    expect(replay(accumulator, 7, tweaked, 300)).not.toBe(h1[299]);
    expect(replay(accumulator, 8, log, 300)).not.toBe(h1[299]);
  });

  it('catches a module that leaks state between calls, at the first divergent tick', () => {
    // Back-to-back runs would both see call #37 at different ticks; interleaved,
    // A makes call 37 at tick 18 and B makes call 38 — they must diverge there.
    const c = compareReplays(leakyModule(), 3, randomLog(3, 200, 20), 200);
    expect(c.divergedAt).toBe(18);
    expect(c.hashA).not.toBe(c.hashB);
    expect(c.ticks).toBe(19);
  });

  it('reports diverging initial states as tick -1', () => {
    const other = { ...accumulator, init: (seed: number) => ({ total: 1, rng: xorshift32(seed), last: 0 }) };
    expect(compareReplays(accumulator, 1, [], 10, other).divergedAt).toBe(-1);
  });

  it('rejects malformed logs instead of silently skipping events', () => {
    expect(isValidLog([])).toBe(true);
    expect(isValidLog([{ tick: 1, player: 0, input: 1 }, { tick: 1, player: 1, input: 1 }])).toBe(true);
    const bad: InputEvent[][] = [
      [{ tick: 2, player: 0, input: 1 }, { tick: 1, player: 0, input: 1 }],
      [{ tick: 1, player: 1, input: 1 }, { tick: 1, player: 0, input: 1 }],
      [{ tick: 1, player: 0, input: 1 }, { tick: 1, player: 0, input: 2 }],
      [{ tick: -1, player: 0, input: 1 }],
      [{ tick: 0, player: 2 as 0, input: 1 }],
      [{ tick: 0, player: 0, input: 0x10000 }],
    ];
    for (const log of bad) {
      expect(isValidLog(log)).toBe(false);
      expect(() => replay(accumulator, 1, log, 5)).toThrow(RangeError);
    }
  });
});
