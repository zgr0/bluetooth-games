import { describe, expect, it } from 'vitest';

import { fixed, FIXED_ONE } from '../../framework/fixed';
import { crosshairAt, SWEEP } from '../../games/darts/aim';
import { encodeLanding, landingPoint, scoreAt } from '../../games/darts/board';
import { darts, type DartsState, type DartsView } from '../../games/darts/darts';
import { FLIGHT_TICKS } from '../../games/darts/flight';
import { DartsTouch, REFUSED_MS } from '../games/dartsTouch';
import { wedges } from '../games/dartsPicture';

const FRAME = 1000 / 60;

/** A player at the screen, with the real rules behind it. `moves` are what the screen sent. */
function player(seed = 1, first = true) {
  let state: DartsState = darts.init(seed);
  while ((state.turn === 0) !== first) state = darts.init(++seed);
  const t = new DartsTouch();
  let now = 1000;
  const view = (): DartsView => darts.render.view(state, 0);
  t.see(view(), true, now);
  const run = (ms: number) => {
    for (const end = now + ms; now < end; now += Math.min(FRAME, end - now)) t.frame(now);
    return t.frame(now);
  };
  const land = (who: 0 | 1, code: number) => {
    const inputs = new Uint16Array(2);
    inputs[who] = code;
    state = darts.step(state, inputs, 0);
  };
  run(FRAME);
  const moves: number[] = [];
  const touch = () => {
    const code = t.touch(now);
    if (code !== 0) moves.push(code);
    return code;
  };
  return {
    t,
    run,
    moves,
    view,
    now: () => now,
    see: (active = true) => t.see(view(), active, now),
    land,
    /** One finger down. */
    touch,
    /** Stops it sideways, a moment later throws. */
    shoot: () => {
      touch();
      run(200);
      return touch();
    },
    cross: () => t.frame(now).cross,
  };
}

describe('aiming', () => {
  it('goes sideways until the first touch, then up and down', () => {
    const p = player();
    const start = p.cross();
    p.run(300);
    expect(p.cross().x).not.toBe(start.x);
    expect(p.cross().y).toBe(start.y);

    const stopped = p.cross();
    expect(p.touch()).toBe(0); // no dart yet
    expect(p.cross()).toEqual(stopped); // and no jump
    p.run(300);
    expect(p.cross().x).toBe(stopped.x);
    expect(p.cross().y).not.toBe(stopped.y);
  });

  it('moves as the rules say, 60 steps a second whatever the screen does', () => {
    const p = player();
    const from = p.cross();
    p.run(SWEEP.period * FRAME);
    expect(Math.abs(p.cross().x - from.x)).toBeLessThan(fixed(8)); // there and back
    const steps = new Set<number>();
    for (let k = 0; k < SWEEP.period; k++) steps.add(crosshairAt(p.view().aimSeed, k, 0).x);
    p.run(7); // between two ticks
    expect(steps.has(p.cross().x)).toBe(true);
  });

  it('goes on over the friend’s dart without a jump', () => {
    const p = player(1, false);
    p.run(500);
    const before = p.cross();
    p.land(1, encodeLanding(0, 0));
    p.see();
    expect(p.cross()).toEqual(before);
  });

  it('begins sideways again, somewhere else, after our dart', () => {
    const p = player();
    p.land(0, p.shoot());
    p.see();
    const start = p.cross();
    expect(start).toEqual(crosshairAt(p.view().aimSeed, 0, 0));
    p.run(300);
    expect(p.cross().y).toBe(start.y);
    expect(p.cross().x).not.toBe(start.x);
  });
});

describe('shooting', () => {
  it('the second touch shoots once, at what was on the screen', () => {
    const p = player();
    p.run(300);
    const { x } = p.cross();
    p.touch();
    p.run(400);
    const { y } = p.cross();
    expect(p.touch()).toBe(encodeLanding(x, y));
    expect(p.cross()).toEqual({ x, y }); // stands there until the game answers
    expect(p.touch()).toBe(0);
    expect(p.moves).toHaveLength(1);
  });

  it('a touch on the friend’s turn does nothing at all, and one works as soon as it is ours', () => {
    const p = player(1, false);
    const start = p.cross();
    p.touch();
    p.touch();
    p.run(300);
    expect(p.cross().y).toBe(start.y); // still sideways
    p.land(1, encodeLanding(0, 0));
    p.see();
    expect(p.shoot()).not.toBe(0);
  });

  it('a third quick touch does not aim the next dart', () => {
    const p = player();
    p.land(0, p.shoot());
    p.see();
    p.touch();
    p.land(1, encodeLanding(0, 0));
    p.see();
    const { y } = p.cross();
    p.run(300);
    expect(p.cross().y).toBe(y);
  });

  it('does nothing while the link is down or the round is over, and keeps what was aimed', () => {
    const p = player();
    p.touch();
    const { x } = p.cross();
    p.see(false);
    expect(p.touch()).toBe(0);
    p.see(true);
    p.run(100);
    expect(p.cross().x).toBe(x);
    expect(p.touch()).not.toBe(0);
  });
});

describe('the darts on the screen', () => {
  it('our own leaves in the very frame of the touch, and does not fly twice when the game answers', () => {
    const p = player();
    const code = p.shoot();
    const { x, y } = landingPoint(code)!;
    expect(p.t.frame(p.now()).mine!.size).toBeGreaterThan(FIXED_ONE);
    p.run(FRAME);
    p.land(0, code);
    p.see();
    p.run((FLIGHT_TICKS - 1) * FRAME + 1);
    expect(p.t.frame(p.now()).mine).toEqual({ x, y, size: FIXED_ONE });
  });

  it('a dart the game refuses is taken back, and we can throw again', () => {
    const p = player();
    p.shoot();
    p.run(REFUSED_MS + FRAME);
    expect(p.t.frame(p.now()).mine).toBeNull();
    expect(p.shoot()).not.toBe(0);
  });

  it('so is one that the host takes back later', () => {
    const p = player();
    const before = p.view();
    const code = p.shoot();
    p.land(0, code);
    p.see();
    p.run(200);
    p.t.see(before, true, p.now());
    expect(p.t.frame(p.now()).mine).toBeNull();
    expect(p.shoot()).not.toBe(0);
  });

  it('the friend’s flies when it comes in, also twice to the same place', () => {
    const p = player(1, false);
    const code = encodeLanding(0, fixed(-103));
    p.land(1, code);
    p.see();
    expect(p.t.frame(p.now()).theirs!.size).toBeGreaterThan(FIXED_ONE);
    p.run(200);
    expect(p.t.frame(p.now()).theirs!.size).toBe(FIXED_ONE);
    p.land(0, p.shoot());
    p.see();
    expect(p.t.frame(p.now()).theirs!.size).toBe(FIXED_ONE); // stays in the board
    p.land(1, code);
    p.see();
    expect(p.t.frame(p.now()).theirs!.size).toBeGreaterThan(FIXED_ONE);
  });

  it('are there without a flight on a screen that opens in the middle of a round, and gone in the next', () => {
    const p = player();
    p.land(0, encodeLanding(0, 0));
    p.land(1, encodeLanding(0, 0));
    const t = new DartsTouch();
    t.see(p.view(), true, 0);
    expect(t.frame(0)).toMatchObject({ mine: { size: FIXED_ONE }, theirs: { size: FIXED_ONE } });
    t.see(darts.render.view(darts.init(9), 0), true, 1);
    expect(t.frame(1)).toMatchObject({ mine: null, theirs: null });
  });
});

it('the picture of the board shows every section where it scores', () => {
  const all = wedges();
  expect(all).toHaveLength(80);
  for (const { bed, sector, from, to, angle } of all) {
    // A little inside each corner, and the middle.
    for (const r of [from + 0.1, (from + to) / 2, to - 0.1]) {
      for (const a of [angle + 0.2, angle + 9, angle + 17.8]) {
        const rad = (a * Math.PI) / 180;
        const at = scoreAt(Math.round(r * Math.sin(rad) * FIXED_ONE), Math.round(-r * Math.cos(rad) * FIXED_ONE));
        expect(at, `${bed} ${sector} at ${r} mm, ${a}°`).toMatchObject({ bed, sector });
      }
    }
  }
});
