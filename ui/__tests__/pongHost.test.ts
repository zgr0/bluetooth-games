import { describe, expect, it } from 'vitest';

import type { TickTimer } from '../../framework/tickLoop';
import { FIXED_ONE } from '../../framework/fixed';
import { PONG } from '../../games/pong/pong';
import type { ProfileName } from '../../transport/fake/profiles';
import { VirtualScheduler } from '../../transport/fake/scheduler';
import { createLocalPong } from '../demo/localPong';
import { PongHost, runPongLoop, type PongHud, type PongStatus } from '../demo/pongHost';
import { NO_FINGER, NO_FRAME, UNITS_H, UNITS_W, packFrame, unpackFrame, type PongFrame } from '../pong/field';

function setup(o: { finger?: () => number; clock: () => number; profile?: ProfileName; seed?: number }) {
  const frames: number[] = [];
  const statuses: PongStatus[] = [];
  const huds: PongHud[] = [];
  const lines: string[] = [];
  const host = new PongHost(
    { profile: o.profile ?? 'typical', seed: o.seed ?? 7, thread: 'worker' },
    {
      now: o.clock,
      readFinger: o.finger ?? (() => NO_FINGER),
      showFrame: (code) => frames.push(code),
      onStatus: (s) => statuses.push(s),
      onHud: (h) => huds.push(h),
      onLog: (l) => lines.push(l),
    }
  );
  return { host, frames, statuses, huds, lines };
}

const blank = (): PongFrame => ({ ballX: 0, ballY: 0, mine: 0, theirs: 0 });

describe('one frame in one number', () => {
  it('survives the trip to within what a pixel can show, off-field balls included', () => {
    for (const f of [
      { ballX: 0, ballY: -24, mine: 48, theirs: 464 },
      { ballX: 512, ballY: 920, mine: 464, theirs: 48 },
      { ballX: 256.3, ballY: 447.7, mine: 100.9, theirs: 300.06 },
    ]) {
      const code = packFrame(f);
      expect(Number.isSafeInteger(code)).toBe(true);
      expect(code).not.toBe(NO_FRAME);
      const out = blank();
      unpackFrame(code, out);
      for (const k of ['ballX', 'ballY', 'mine', 'theirs'] as const) expect(Math.abs(out[k] - f[k])).toBeLessThanOrEqual(1 / 16);
    }
  });

  it('clamps instead of spilling into the neighbouring field', () => {
    const out = blank();
    unpackFrame(packFrame({ ballX: -5, ballY: 9999, mine: 99999, theirs: 7 }), out);
    expect(out.ballX).toBe(0);
    expect(out.theirs).toBe(7);
  });
});

/**
 * Frame-to-frame movement of everything drawn while a finger sweeps at a steady
 * 8 units per tick. The same match also runs bare next to it, to compare the
 * drawing with the sim: same seed, input and pacing, so it is the same match.
 */
function sweep(profile: ProfileName, seed: number) {
  let k = 0;
  const finger = () => 56 + Math.min((k * 8) % 800, 800 - ((k * 8) % 800));
  const m = setup({ profile, seed, clock: () => (k * 1000) / 60, finger });
  const bare = createLocalPong({ profile, seed });
  const mine: number[] = [];
  const ball: number[] = [];
  /** Ball back in the centre on a frame that did not also bring a point. */
  let guessedResets = 0;
  /** Farthest the ball was drawn from its real place in the player's own half. */
  let offInMyHalf = 0;
  const theirs: number[] = [];
  const prev = blank();
  const f = blank();
  // The first 5 s: connecting, the countdown, and the paddle's way to the finger.
  for (; k < 60 * 45; k++) {
    const before = m.frames.length;
    const total = () => (m.statuses.at(-1)?.points ?? [0, 0]).reduce((a, b) => a + b, 0);
    const points = total();
    bare.player.setInput({ x: finger() });
    bare.pace(Math.ceil((k * 1000) / 60));
    m.host.pace(Math.ceil((k * 1000) / 60));
    if (m.frames.length === before) continue;
    unpackFrame(m.frames.at(-1)!, f);
    if (k > 300 && m.statuses.at(-1)?.phase.kind === 'playing') {
      mine.push(Math.abs(f.mine - prev.mine));
      theirs.push(Math.abs(f.theirs - prev.theirs));
      const step = Math.hypot(f.ballX - prev.ballX, f.ballY - prev.ballY);
      const centred = f.ballX === UNITS_W / 2 && f.ballY === UNITS_H / 2;
      if (!centred) ball.push(step);
      else if (step > 0 && total() === points) guessedResets++;
      const real = bare.player.view()!;
      const y = real[PONG.BALL_Y]! / FIXED_ONE;
      if (y > UNITS_H / 2 && real[PONG.SERVE_IN] === 0) {
        offInMyHalf = Math.max(offInMyHalf, Math.hypot(f.ballX - real[PONG.BALL_X]! / FIXED_ONE, f.ballY - y));
      }
    }
    Object.assign(prev, f);
  }
  m.host.dispose();
  bare.dispose();
  expect(mine.length).toBeGreaterThan(1000);
  return { mine, theirs, ball, guessedResets, offInMyHalf };
}

describe.each(['good', 'typical', 'bad'] as const)('everything moves smoothly on a %s link', (profile) => {
  const runs = [1, 2, 3, 4, 5, 6].map((seed) => sweep(profile, seed));

  it('mine keeps up with the finger: no freeze a player can see, no leap to catch up', () => {
    for (const { mine } of runs) {
      let frozen = 0;
      let longest = 0;
      for (const d of mine) {
        if (d < 1) frozen++;
        else {
          // Counted once it moves again: after the last point it rightly stays put.
          longest = Math.max(longest, frozen);
          frozen = 0;
        }
      }
      expect(longest).toBeLessThanOrEqual(2);
      // The finger's 8 units, or two ticks' worth at once. Never full speed (20).
      expect(Math.max(...mine)).toBeLessThanOrEqual(17);
    }
  });

  it('theirs never leaps when a guess is corrected', () => {
    for (const { theirs } of runs) expect(Math.max(...theirs)).toBeLessThanOrEqual(30.25);
  });

  it('the ball never leaps when a guess about their hit is corrected', () => {
    // Twice its top speed, hypot(14, 7), plus rounding.
    for (const { ball } of runs) expect(Math.max(...ball)).toBeLessThanOrEqual(31.6);
  });

  it('the ball returns to the centre only together with the point, never on a guess', () => {
    for (const { guessedResets } of runs) expect(guessedResets).toBe(0);
  });

  it('in my half the ball is drawn exactly where the sim has it', () => {
    for (const { offInMyHalf } of runs) expect(offInMyHalf).toBeLessThanOrEqual(0.1);
  });
});

describe('PongHost', () => {
  it('plays a round and reports it: status with confirmed points, HUD and log lines once per second', () => {
    let t = 0;
    const m = setup({ clock: () => t });
    for (; t < 240_000 && m.statuses.at(-1)?.phase.kind !== 'round_over'; t += 16) m.host.pace(t);
    const kinds = m.statuses.map((s) => s.phase.kind);
    expect(kinds.filter((k, i) => k !== kinds[i - 1])).toEqual(['lobby', 'playing', 'round_over']);
    // An idle player loses 7 points, each reported once and in order.
    const theirs = m.statuses.map((s) => s.points[1]);
    expect(theirs).toEqual([...theirs].sort((a, b) => a - b));
    expect(theirs.at(-1)).toBe(7);
    expect(Math.abs(m.huds.length - t / 1000)).toBeLessThan(2);
    expect(m.lines.filter((l) => l.startsWith('BTGAME_METRIC ')).length).toBe(m.huds.length);
    expect(m.lines.filter((l) => /^BTGAME_SIM thread=worker gap_p50=\d+ gap_p99=\d+ gap_max=\d+$/.test(l)).length).toBe(m.huds.length);
    // A rematch starts from 0 : 0 on screen too.
    m.host.rematch();
    for (const end = t + 4000; t < end; t += 16) m.host.pace(t);
    expect(m.statuses.at(-1)).toMatchObject({ phase: { kind: 'playing', round: 1 }, points: [0, 0], score: [0, 1] });
    m.host.dispose();
    const n = m.frames.length;
    m.host.pace(t + 1000);
    expect(m.frames.length).toBe(n);
  });

  it('the paddle follows the finger', () => {
    let t = 0;
    const m = setup({ clock: () => t, finger: () => 400 });
    for (; t < 3000; t += 16) m.host.pace(t);
    const out = blank();
    unpackFrame(m.frames.at(-1)!, out);
    expect(Math.abs(out.mine - 400)).toBeLessThan(0.2);
  });
});

describe('runPongLoop', () => {
  /** A worker's timer: fires up to 1 ms early, because it rounds the time of day down. */
  function earlyTimer(sched: VirtualScheduler): TickTimer {
    let n = 0;
    return {
      now: () => sched.now(),
      after: (d, fn) => sched.after(Math.max(0, d - (n++ % 3 === 0 ? 1 : 0)), fn),
      cancel: (id) => sched.cancel(id),
    };
  }

  it('gives exactly one sim tick per beat, even when the timer fires a little early', () => {
    const sched = new VirtualScheduler();
    const m = setup({ clock: () => sched.now() });
    const stop = runPongLoop(m.host, earlyTimer(sched));
    sched.advanceTo(20_000);
    const { gapP50, gapP99, gapMax } = m.huds.at(-1)!;
    expect(gapP50).toBeGreaterThanOrEqual(16);
    expect(gapP99).toBeLessThanOrEqual(18);
    expect(gapMax).toBeLessThanOrEqual(18);
    stop();
    const n = m.frames.length;
    sched.advanceTo(21_000);
    expect(m.frames.length).toBe(n);
  });

  it('a blocked thread shows up in the gap numbers', () => {
    let t = 0;
    const m = setup({ clock: () => t });
    for (let i = 0; i < 400; i++) m.host.pace((t += i % 40 === 0 ? 120 : 16));
    expect(m.huds.at(-1)!.gapMax).toBeGreaterThanOrEqual(120);
    expect(m.huds.at(-1)!.gapP50).toBeLessThanOrEqual(17);
  });
});
