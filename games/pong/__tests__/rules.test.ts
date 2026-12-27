import { describe, expect, it } from 'vitest';

import type { PlayerIndex } from '../../../framework/gameModule';
import { fixed } from '../../../framework/fixed';
import {
  BALL_R,
  FIELD_H,
  FIELD_W,
  MAX_BALL_SPEED,
  PADDLE_HALF,
  PADDLE_INSET,
  PADDLE_SPEED,
  pong,
  PONG,
  SERVE_SPEED,
  SERVE_TICKS,
  WIN_SCORE,
  type PongState,
} from '../pong';

const NONE = Uint16Array.of(0, 0);
const at = (x: number | null) => pong.encodeInput({ x });

function start(seed = 1, edit: Partial<Record<keyof typeof PONG, number>> = {}): PongState {
  const s = pong.createState();
  pong.init(seed, s);
  for (const [k, v] of Object.entries(edit)) s[PONG[k as keyof typeof PONG]] = v;
  return s;
}

/** Step `n` ticks with the same inputs; returns the last state. */
function run(s: PongState, n: number, inputs: Uint16Array = NONE): PongState {
  let cur = s;
  for (let t = 0; t < n; t++) {
    const out = pong.createState();
    pong.step(cur, inputs, t, out);
    cur = out;
  }
  return cur;
}

const HOST_PLANE = FIELD_H - PADDLE_INSET - BALL_R;
/** Ball one unit above the host's paddle, coming straight down, paddle at x. */
const aboutToHit = (offset: number, vy = SERVE_SPEED) =>
  start(1, { SERVE_IN: 0, PADDLE0: fixed(200), BALL_X: fixed(200) + offset, BALL_Y: HOST_PLANE - fixed(1), VX: 0, VY: vy });

describe('pong rules', () => {
  it('the ball waits in the centre before every serve, and paddles can already move', () => {
    const s = run(start(), SERVE_TICKS, Uint16Array.of(at(0), 0));
    expect([s[PONG.BALL_X], s[PONG.BALL_Y]]).toEqual([FIELD_W >> 1, FIELD_H >> 1]);
    expect(s[PONG.PADDLE0]).toBe(PADDLE_HALF);
    expect(run(s, 1)[PONG.BALL_Y]).not.toBe(FIELD_H >> 1);
  });

  it('seeds serve in both directions and at many angles', () => {
    const vx = new Set<number>();
    let down = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const s = start(seed);
      vx.add(s[PONG.VX]!);
      if (s[PONG.VY]! > 0) down++;
    }
    expect(vx.size).toBeGreaterThan(190);
    expect(down).toBeGreaterThan(60);
    expect(down).toBeLessThan(140);
  });

  it('a paddle moves toward the finger at limited speed, arrives exactly, and stays when it lifts', () => {
    const s = start();
    const target = Uint16Array.of(at(300), 0);
    expect(run(s, 1, target)[PONG.PADDLE0]).toBe((FIELD_W >> 1) + PADDLE_SPEED);
    const there = run(s, 30, target);
    expect(there[PONG.PADDLE0]).toBe(fixed(300));
    expect(run(there, 10)[PONG.PADDLE0]).toBe(fixed(300));
    expect(there[PONG.PADDLE1]).toBe(FIELD_W >> 1);
  });

  it('a paddle never leaves the field', () => {
    expect(run(start(), 100, Uint16Array.of(at(0), at(512)))[PONG.PADDLE0]).toBe(PADDLE_HALF);
    expect(run(start(), 100, Uint16Array.of(at(0), at(512)))[PONG.PADDLE1]).toBe(FIELD_W - PADDLE_HALF);
  });

  it('the ball bounces off the side walls', () => {
    const left = run(start(1, { SERVE_IN: 0, BALL_X: BALL_R + fixed(1), VX: fixed(-3), VY: fixed(1) }), 1);
    expect([left[PONG.BALL_X], left[PONG.VX]]).toEqual([BALL_R + fixed(2), fixed(3)]);
    const right = run(start(1, { SERVE_IN: 0, BALL_X: FIELD_W - BALL_R - fixed(1), VX: fixed(3), VY: fixed(1) }), 1);
    expect([right[PONG.BALL_X], right[PONG.VX]]).toEqual([FIELD_W - BALL_R - fixed(2), fixed(-3)]);
  });

  it('a hit returns the ball faster; where it lands on the paddle sets the angle', () => {
    const centre = run(aboutToHit(0), 1);
    expect(centre[PONG.VY]).toBeLessThan(-SERVE_SPEED);
    expect(centre[PONG.VX]).toBe(0);
    expect(centre[PONG.BALL_Y]).toBeLessThan(HOST_PLANE);
    const right = run(aboutToHit(PADDLE_HALF), 1)[PONG.VX]!;
    expect(right).toBeGreaterThan(fixed(3));
    expect(run(aboutToHit(-PADDLE_HALF), 1)[PONG.VX]).toBe(-right);
  });

  it('speed stops growing at the maximum', () => {
    expect(run(aboutToHit(0, MAX_BALL_SPEED), 1)[PONG.VY]).toBe(-MAX_BALL_SPEED);
  });

  it('the fastest ball cannot tunnel through a paddle, whatever its distance', () => {
    for (let d = 1; d <= 20 * 16; d++) {
      const s = start(1, { SERVE_IN: 0, BALL_X: FIELD_W >> 1, BALL_Y: HOST_PLANE - d * 4096, VX: 0, VY: MAX_BALL_SPEED });
      expect(run(s, 3)[PONG.VY], `distance ${d}/16`).toBeLessThan(0);
    }
  });

  it('a ball that is already past the paddle cannot be scooped back', () => {
    const s = start(1, { SERVE_IN: 0, BALL_Y: HOST_PLANE + fixed(1), VX: 0, VY: fixed(2) });
    expect(run(s, 5)[PONG.VY]).toBe(fixed(2));
  });

  it.each([
    ['host misses', 1, 1],
    ['guest misses', -1, 0],
  ] as const)('%s: the other player scores and the next serve goes to the scorer', (_, dir, scorer: PlayerIndex) => {
    const edge = dir > 0 ? FIELD_H + BALL_R : -BALL_R;
    const s = run(start(1, { SERVE_IN: 0, BALL_Y: edge, VX: 0, VY: fixed(dir) }), 1);
    expect([s[PONG.SCORE0], s[PONG.SCORE1]]).toEqual(scorer === 0 ? [1, 0] : [0, 1]);
    expect([s[PONG.BALL_X], s[PONG.BALL_Y], s[PONG.SERVE_IN]]).toEqual([FIELD_W >> 1, FIELD_H >> 1, SERVE_TICKS]);
    // Host defends the bottom (larger y).
    expect(Math.sign(s[PONG.VY]!)).toBe(scorer === 0 ? 1 : -1);
  });

  it('first to WIN_SCORE ends the round', () => {
    const s = start(1, { SERVE_IN: 0, SCORE0: 3, SCORE1: WIN_SCORE - 1, BALL_Y: FIELD_H + BALL_R, VY: fixed(1) });
    expect([pong.isTerminal(s), pong.result(s)]).toEqual([false, null]);
    const over = run(s, 1);
    expect([pong.isTerminal(over), pong.result(over)]).toEqual([true, { kind: 'win', player: 1 }]);
  });

  it('is fair: turning the field round and swapping players gives the turned result, tick for tick', () => {
    const turn = (s: PongState) => {
      const o = s.slice() as PongState;
      o[PONG.BALL_X] = FIELD_W - s[PONG.BALL_X]!;
      o[PONG.BALL_Y] = FIELD_H - s[PONG.BALL_Y]!;
      o[PONG.VX] = 0 - s[PONG.VX]!;
      o[PONG.VY] = 0 - s[PONG.VY]!;
      o[PONG.PADDLE0] = FIELD_W - s[PONG.PADDLE1]!;
      o[PONG.PADDLE1] = FIELD_W - s[PONG.PADDLE0]!;
      return o;
    };
    let hits = 0;
    for (let seed = 1; seed <= 40; seed++) {
      let a = run(start(seed), SERVE_TICKS);
      let b = turn(a);
      for (let t = 0; t < 2000; t++) {
        // Both chase the ball, off centre so that the angle keeps changing.
        const x = (a[PONG.BALL_X]! >> 16) + ((seed * 7 + t) % 60) - 30;
        const vy = a[PONG.VY]!;
        a = run(a, 1, Uint16Array.of(at(x), at(x)));
        b = run(b, 1, Uint16Array.of(at(512 - x), at(512 - x)));
        if (a[PONG.SERVE_IN]! > 0) break; // a point: the next serve is random, not mirrored
        if (Math.sign(vy) !== Math.sign(a[PONG.VY]!)) hits++;
        expect(b, `seed ${seed} tick ${t}`).toEqual(turn(a));
      }
    }
    expect(hits).toBeGreaterThan(100);
  });

  it('encodeInput: 0 only for "no finger", every other intent lands in 1..65535', () => {
    expect(at(null)).toBe(0);
    expect(at(Number.NaN)).toBe(0);
    expect(at(0)).toBe(1);
    expect(at(-50)).toBe(1);
    expect(at(1e9)).toBe(0xffff);
    expect(at(100.3)).toBe(12839); // determinism-ok: a finger position; encodeInput is where it becomes an integer
  });
});
