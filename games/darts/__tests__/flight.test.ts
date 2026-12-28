import { describe, expect, it } from 'vitest';

import { fixed, FIXED_ONE } from '../../../framework/fixed';
import { putU32 } from '../../../framework/match/bytes';
import { fnv1a32 } from '../../../framework/sim/hash';
import { xorshift32 } from '../../../framework/sim/xorshift32';
import { crosshairAt, SWEEP } from '../aim';
import { DOUBLE_OUTER_R, encodeLanding, LANDING_CODES, landingPoint, scoreAt, TREBLE_INNER_R } from '../board';
import { FLIGHT_TICKS, flightAt } from '../flight';

describe('the flight of a dart', () => {
  it('ends exactly where the dart lands, for every landing point, and stays there', () => {
    for (let code = 1; code <= LANDING_CODES; code++) {
      const { x, y } = landingPoint(code)!;
      for (const k of [FLIGHT_TICKS, FLIGHT_TICKS + 1, 1000]) {
        const d = flightAt(code, k)!;
        if (d.x !== x || d.y !== y || d.size !== FIXED_ONE) expect(d, `${code}`).toEqual({ x, y, size: FIXED_ONE });
      }
    }
  });

  it('starts below the board in the thrower’s hand, and gets smaller on every tick', () => {
    for (const code of [1, 255, encodeLanding(0, 0), encodeLanding(0, fixed(-103)), LANDING_CODES]) {
      expect(flightAt(code, 0)!.y).toBeGreaterThan(fixed(200));
      for (let k = 0; k < FLIGHT_TICKS; k++) expect(flightAt(code, k + 1)!.size).toBeLessThan(flightAt(code, k)!.size);
    }
  });

  it('takes no more than 0.15 s', () => {
    expect(FLIGHT_TICKS).toBeLessThanOrEqual(9);
  });

  it('is in whole numbers, and the same on every phone: golden hash over the paths', () => {
    const bytes = new Uint8Array(12);
    let hash = 0;
    for (let code = 1; code <= LANDING_CODES; code += 97) {
      for (let k = 0; k <= FLIGHT_TICKS; k++) {
        const { x, y, size } = flightAt(code, k)!;
        if (![x, y, size].every(Number.isInteger)) expect([x, y, size]).toEqual([]);
        [x, y, size ^ hash].forEach((v, i) => putU32(bytes, 4 * i, v >>> 0));
        hash = fnv1a32(bytes, 12);
      }
    }
    // Changes with the flight. Then both phones need the new one: bump the game's version.
    expect(hash).toBe(1034824138);
  });

  it('there is none to a place that does not exist', () => {
    expect(flightAt(0, 3)).toBeNull();
    expect(flightAt(LANDING_CODES + 1, 3)).toBeNull();
  });
});

describe('the crosshair', () => {
  const SEEDS = [1, 0x9e3779b9, 0xffffffff];

  it('first goes only sideways, then only up and down', () => {
    for (const seed of SEEDS) {
      const start = crosshairAt(seed, 0, 0);
      for (let k = 0; k < 2 * SWEEP.period; k++) {
        expect(crosshairAt(seed, k, 0).y).toBe(start.y);
        expect(crosshairAt(seed, 40, k).x).toBe(crosshairAt(seed, 40, 0).x);
      }
    }
  });

  it('passes over the whole board and a little more, to both sides, in whole numbers', () => {
    expect(SWEEP.reach).toBeGreaterThan(DOUBLE_OUTER_R);
    for (const seed of SEEDS) {
      const ks = Array.from({ length: SWEEP.period }, (_, k) => k);
      for (const v of [ks.map((k) => crosshairAt(seed, k, 0).x), ks.map((k) => crosshairAt(seed, 0, k).y)]) {
        expect(v.every(Number.isInteger)).toBe(true);
        expect(Math.min(...v)).toBe(-SWEEP.reach);
        expect(Math.max(...v)).toBeLessThanOrEqual(SWEEP.reach);
        expect(Math.max(...v)).toBeGreaterThan(SWEEP.reach - fixed(4));
      }
    }
  });

  it('never jumps, and is equally fast everywhere', () => {
    for (let k = 0; k < 2000; k++) {
      const step = Math.abs(crosshairAt(12345, k + 1, 0).x - crosshairAt(12345, k, 0).x);
      if (step > fixed(4)) expect(step, `tick ${k}`).toBeLessThanOrEqual(fixed(4));
    }
  });

  it('can stop on every one of the 82 sections', () => {
    const hit = new Set<string>();
    for (let a = 0; a < SWEEP.period; a++) {
      for (let d = 0; d < SWEEP.period; d++) {
        const { x, y } = crosshairAt(1, a, d);
        const { bed, sector } = scoreAt(x, y);
        // The single beds inside and outside the treble ring have the same name.
        const inside = x * x + y * y < TREBLE_INNER_R * TREBLE_INNER_R;
        if (bed !== 'miss') hit.add(`${bed} ${sector} ${bed === 'single' && inside}`);
      }
    }
    expect(hit.size).toBe(82);
  });

  it('starts somewhere else for every dart, so that there is no rhythm to learn', () => {
    const starts = new Set<string>();
    let r = 1;
    for (let i = 0; i < 200; i++) {
      const p = crosshairAt((r = xorshift32(r)), 0, 0);
      starts.add(`${p.x} ${p.y}`);
    }
    expect(starts.size).toBeGreaterThan(180);
  });
});
