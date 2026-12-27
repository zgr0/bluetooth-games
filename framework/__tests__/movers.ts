import type { PlayerIndex, RealtimeGameModule } from '../gameModule';
import type { InputEvent } from '../sim/replay';
import { hashState } from '../sim/hash';
import { xorshift32 } from '../sim/xorshift32';

/**
 * Test-only realtime game. Two players accelerate around a wrapping arena
 * and race to a coin; touching it scores and the PRNG moves it.
 *
 * Built to be unforgiving: the state changes on EVERY tick, velocity carries
 * each input into all later ticks, and who takes the coin feeds the PRNG. One
 * wrong input at one tick therefore changes every later hash, which
 * tic-tac-toe (idle on most ticks, over after 9 moves) cannot do.
 *
 * Integer math only.
 */
export type Movers = {
  x0: number;
  y0: number;
  vx0: number;
  vy0: number;
  x1: number;
  y1: number;
  vx1: number;
  vy1: number;
  coinX: number;
  coinY: number;
  score0: number;
  score1: number;
  rng: number;
  tick: number;
};

/** Held-direction bits. */
export const DIR = { LEFT: 1, RIGHT: 2, UP: 4, DOWN: 8 } as const;

const SIZE = 0x4000;
const MASK = SIZE - 1;
const ACCEL = 24;
const REACH = 0x500;
const STATE_BYTES = 56;

const accel = (v: number, input: number, neg: number, pos: number): number => {
  const a = (input & pos ? ACCEL : 0) - (input & neg ? ACCEL : 0);
  return v + a - (v >> 4);
};
const blank = (): Movers => ({
  x0: 0, y0: 0, vx0: 0, vy0: 0, x1: 0, y1: 0, vx1: 0, vy1: 0,
  coinX: 0, coinY: 0, score0: 0, score1: 0, rng: 0, tick: 0,
});
const near = (a: number, b: number): boolean => {
  const d = (a - b) & MASK;
  return d < REACH || d > SIZE - REACH;
};

/** `goal`: coins needed to win; 0 = the round never ends. `skewAt`: build a sim that drifts at that tick. */
export function movers(o: { goal?: number; skewAt?: number } = {}): RealtimeGameModule<Movers, number> {
  const goal = o.goal ?? 0;
  const over = (s: Readonly<Movers>) => goal > 0 && (s.score0 >= goal || s.score1 >= goal);
  return {
    realtime: true,
    id: 0xf1,
    version: 1,
    name: 'movers',
    maxStateBytes: STATE_BYTES,
    createState: blank,
    init(seed, out) {
      const rng = xorshift32(seed);
      Object.assign<Movers, Movers>(out, {
        x0: 0x1000, y0: 0x2000, vx0: 0, vy0: 0,
        x1: 0x3000, y1: 0x2000, vx1: 0, vy1: 0,
        coinX: rng & MASK, coinY: (rng >>> 14) & MASK,
        score0: 0, score1: 0, rng, tick: 0,
      });
    },
    step(s, inputs, tick, out) {
      if (over(s)) {
        Object.assign(out, s);
        return;
      }
      const a = inputs[0]!;
      const b = inputs[1]!;
      const vx0 = accel(s.vx0, a, DIR.LEFT, DIR.RIGHT);
      const vy0 = accel(s.vy0, a, DIR.UP, DIR.DOWN);
      const vx1 = accel(s.vx1, b, DIR.LEFT, DIR.RIGHT);
      const vy1 = accel(s.vy1, b, DIR.UP, DIR.DOWN);
      const x0 = (s.x0 + vx0) & MASK;
      const y0 = (s.y0 + vy0) & MASK;
      const x1 = (s.x1 + vx1) & MASK;
      const y1 = (s.y1 + vy1) & MASK;
      const got0 = near(x0, s.coinX) && near(y0, s.coinY);
      const got1 = !got0 && near(x1, s.coinX) && near(y1, s.coinY);
      let rng = xorshift32(s.rng);
      if (got1) rng = xorshift32(rng);
      if (tick === o.skewAt) rng = xorshift32(rng);
      const moved = got0 || got1;
      Object.assign<Movers, Movers>(out, {
        x0, y0, vx0, vy0, x1, y1, vx1, vy1,
        coinX: moved ? rng & MASK : s.coinX,
        coinY: moved ? (rng >>> 14) & MASK : s.coinY,
        score0: s.score0 + (got0 ? 1 : 0),
        score1: s.score1 + (got1 ? 1 : 0),
        rng, tick,
      });
    },
    isTerminal: over,
    result: (s) => (over(s) ? { kind: 'win', player: (s.score0 >= goal ? 0 : 1) as PlayerIndex } : null),
    serialize(s, out) {
      const v = new DataView(out.buffer, out.byteOffset, out.byteLength);
      const f = [s.x0, s.y0, s.vx0, s.vy0, s.x1, s.y1, s.vx1, s.vy1, s.coinX, s.coinY, s.score0, s.score1, s.rng, s.tick];
      f.forEach((n, i) => v.setInt32(i * 4, n | 0));
      return STATE_BYTES;
    },
    encodeInput: (n) => n & 0xf,
  };
}

/**
 * Records what a module was really stepped with. Rollback steps a tick
 * several times; the last call for a tick is the one that stuck, so once
 * everything is confirmed this is the true input log, observed from outside
 * the netcode under test.
 */
export function recording<S, I>(m: RealtimeGameModule<S, I>) {
  const inputs: [number, number][] = [];
  const hashes: number[] = [];
  const scratch = new Uint8Array(m.maxStateBytes);
  let steps = 0;
  const module: RealtimeGameModule<S, I> = {
    ...m,
    step(s, i, tick, out) {
      steps++;
      m.step(s, i, tick, out);
      inputs[tick] = [i[0]!, i[1]!];
      hashes[tick] = hashState(m, out, scratch);
    },
  };
  return { module, inputs, hashes, steps: () => steps };
}

/** Player 0's inputs from one recording and player 1's from the other, as a replay log of `ticks` ticks. */
export function mergeLog(host: readonly [number, number][], guest: readonly [number, number][], ticks: number): InputEvent[] {
  const log: InputEvent[] = [];
  for (let tick = 0; tick < ticks; tick++) {
    if (host[tick]![0] !== 0) log.push({ tick, player: 0, input: host[tick]![0] });
    if (guest[tick]![1] !== 0) log.push({ tick, player: 1, input: guest[tick]![1] });
  }
  return log;
}

/** A player holding a direction for 4..35 ticks, then changing it. Pure function of the seed. */
export function holdBot(seed: number): () => number {
  let r = seed >>> 0 || 1;
  let left = 0;
  let held = 0;
  return () => {
    if (left-- <= 0) {
      r = xorshift32(r);
      held = r & 0xf;
      left = 4 + ((r >>> 8) & 31);
    }
    return held;
  };
}
