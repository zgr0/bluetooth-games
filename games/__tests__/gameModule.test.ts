import { describe, expect, it } from 'vitest';

import { PLAYER_COUNT, type AnyGameModule } from '../../framework/gameModule';
import { fnv1a32 } from '../../framework/sim/hash';
import { xorshift32 } from '../../framework/sim/xorshift32';
import { GAMES, gameById } from '../registry';

/** Conformance suite: every registered game must honour the GameModule contract. */

/** The registry erases each game's state type. */
type AnyState = ReturnType<AnyGameModule['init']>;

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.getOwnPropertyNames(v)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}

/** Drive a module with pseudo-random inputs, freezing everything it is handed. */
function playRandom(m: AnyGameModule, seed: number, ticks: number, each: (prev: AnyState, next: AnyState) => void) {
  let s = deepFreeze(m.init(seed));
  let r = seed;
  for (let t = 0; t < ticks && !m.isTerminal(s); t++) {
    const inputs = new Uint16Array(PLAYER_COUNT);
    r = xorshift32(r);
    inputs[0] = r % 3 === 0 ? (r >>> 4) % 12 : 0;
    inputs[1] = r % 3 === 1 ? (r >>> 8) % 12 : 0;
    // A frozen typed array can't be made (non-empty TypedArrays refuse freeze), so copy and compare instead.
    const copy = inputs.slice();
    const next = m.step(s, inputs, t);
    expect(inputs).toEqual(copy);
    each(s, next);
    s = deepFreeze(next);
  }
  return s;
}

describe('games', () => {
  it('each game exports a GameModule with a pure step() reducer', () => {
    expect(GAMES.length).toBeGreaterThan(0);
    for (const m of GAMES) {
      // Frozen states: any mutation inside step() throws in strict mode.
      playRandom(m, 12345, 200, () => {});
      expect(typeof m.render.view).toBe('function');
    }
  });

  it('ids and versions are unique u8s, and the registry is sorted by id', () => {
    const ids = GAMES.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    for (const g of GAMES) {
      expect(g.id).toBe(g.id & 0xff);
      expect(g.version).toBe(g.version & 0xff);
      expect(gameById(g.id)).toBe(g);
    }
    expect(gameById(0)).toBeUndefined();
  });

  it.each(GAMES.map((g) => [g.name, g] as const))('%s: init is a pure function of the seed', (_, m) => {
    const buf = new Uint8Array(m.maxStateBytes);
    const h = (s: AnyState) => fnv1a32(buf, m.serialize(s, buf));
    for (let seed = 1; seed < 50; seed++) expect(h(m.init(seed))).toBe(h(m.init(seed)));
  });

  it.each(GAMES.map((g) => [g.name, g] as const))('%s: no input returns the identical state object', (_, m) => {
    const zero = new Uint16Array(PLAYER_COUNT);
    for (let seed = 1; seed < 20; seed++) {
      const s = m.init(seed);
      expect(m.step(s, zero, 0)).toBe(s);
    }
  });

  it.each(GAMES.map((g) => [g.name, g] as const))('%s: serialize fits maxStateBytes and sees every change', (_, m) => {
    const buf = new Uint8Array(m.maxStateBytes + 64);
    for (let seed = 1; seed < 100; seed++) {
      playRandom(m, seed, 200, (prev, next) => {
        const a = buf.slice(0, m.serialize(prev, buf));
        const b = buf.slice(0, m.serialize(next, buf));
        expect(a.length).toBeLessThanOrEqual(m.maxStateBytes);
        expect(b.length).toBeLessThanOrEqual(m.maxStateBytes);
        // An accepted input changed the state, so its canonical bytes must differ.
        if (prev !== next) expect(Array.from(a)).not.toEqual(Array.from(b));
      });
    }
  });

  it.each(GAMES.map((g) => [g.name, g] as const))('%s: terminal states ignore all input', (_, m) => {
    let terminals = 0;
    for (let seed = 1; seed < 100; seed++) {
      const s = playRandom(m, seed, 10_000, () => {});
      if (!m.isTerminal(s)) continue;
      terminals++;
      expect(m.result(s)).not.toBeNull();
      for (let a = 0; a < 16; a++) {
        const inputs = Uint16Array.of(a, 15 - a);
        expect(m.step(s, inputs, 1)).toBe(s);
      }
    }
    expect(terminals).toBeGreaterThan(0);
  });
});
