import { describe, expect, it } from 'vitest';

import { isPrivateGame, PLAYER_COUNT, type GameModule, type QaState, type RealtimeGameModule } from '../../framework/gameModule';
import { fnv1a32 } from '../../framework/sim/hash';
import { answerInput } from '../../framework/sim/privateGame';
import { xorshift32 } from '../../framework/sim/xorshift32';
import { GAMES, gameById } from '../registry';

/** Conformance suite: every registered game must honour the contract of its kind. */

type TurnGame = GameModule<any, any, any>;
type RealtimeGame = RealtimeGameModule<any, any>;
const TURN_GAMES = GAMES.filter((g): g is TurnGame => !g.realtime);
const REALTIME_GAMES = GAMES.filter((g): g is RealtimeGame => g.realtime === true);

/** The registry erases each game's state type. */
type AnyState = ReturnType<TurnGame['init']>;

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.getOwnPropertyNames(v)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}

/** Longer than any game keeps the players waiting, so that a deadline has passed by the next step. */
const LONG = 1000;

/** Drive a module with pseudo-random inputs, freezing everything it is handed. */
function playRandom(m: TurnGame, seed: number, steps: number, each: (prev: AnyState, next: AnyState, tick: number) => void, ticksPerStep = 1) {
  let s = deepFreeze(m.init(seed));
  let r = seed;
  // Beyond the legal ones too. With only a few questions, players run out of them before the end.
  // Every other code is any u16 at all: some games have few inputs, and some use nearly all of them.
  const code = (bits: number) => bits % (isPrivateGame(m) ? 128 : (bits >>> 16) & 1 ? 40 : 0x10000);
  for (let i = 0; i < steps && !m.isTerminal(s); i++) {
    const t = i * ticksPerStep;
    const inputs = new Uint16Array(PLAYER_COUNT);
    r = xorshift32(r);
    inputs[0] = r % 3 === 0 ? code(r >>> 4) : 0;
    inputs[1] = r % 3 === 1 ? code(r >>> 8) : 0;
    // An open question takes nothing but an answer. Whether it is true, the rules cannot know.
    const pending = isPrivateGame(m) ? (s as QaState).pending : null;
    if (pending !== null) inputs[1 - pending.asker] = answerInput((r >>> 12) % 4);
    // A frozen typed array can't be made (non-empty TypedArrays refuse freeze), so copy and compare instead.
    const copy = inputs.slice();
    const next = m.step(s, inputs, t);
    // Plain checks first, here and below: hundreds of thousands of expect() calls take seconds.
    if (inputs[0] !== copy[0] || inputs[1] !== copy[1]) expect(inputs).toEqual(copy);
    each(s, next, t);
    s = deepFreeze(next);
  }
  return s;
}

describe('all games', () => {
  it('both kinds are covered below', () => {
    expect(TURN_GAMES.length).toBeGreaterThan(0);
    expect(REALTIME_GAMES.length).toBeGreaterThan(0);
    expect(TURN_GAMES.length + REALTIME_GAMES.length).toBe(GAMES.length);
  });

  it('ids and versions are unique u8s, and the registry is sorted by id', () => {
    const ids = GAMES.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    for (const g of GAMES) {
      expect(g.id).toBe(g.id & 0xff);
      expect(g.id).not.toBe(0); // on the wire: nothing chosen yet
      expect(g.version).toBe(g.version & 0xff);
      expect(gameById(g.id)).toBe(g);
    }
    expect(gameById(0)).toBeUndefined();
  });
});

describe('turn-based games', () => {
  it('step() is a pure reducer', () => {
    for (const m of TURN_GAMES) {
      // Frozen states: any mutation inside step() throws in strict mode.
      playRandom(m, 12345, 200, () => {});
      expect(typeof m.render.view).toBe('function');
    }
  });

  it.each(TURN_GAMES.map((g) => [g.name, g] as const))('%s: init is a pure function of the seed', (_, m) => {
    const buf = new Uint8Array(m.maxStateBytes);
    const h = (s: AnyState) => fnv1a32(buf, m.serialize(s, buf));
    for (let seed = 1; seed < 50; seed++) expect(h(m.init(seed))).toBe(h(m.init(seed)));
  });

  it.each(TURN_GAMES.map((g) => [g.name, g] as const))('%s: no input returns the identical state object', (_, m) => {
    const zero = new Uint16Array(PLAYER_COUNT);
    for (let seed = 1; seed < 20; seed++) {
      const s = m.init(seed);
      expect(m.step(s, zero, 0)).toBe(s);
    }
  });

  it.each(TURN_GAMES.map((g) => [g.name, g] as const))('%s: serialize fits maxStateBytes and sees every change', (_, m) => {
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

  it.each(TURN_GAMES.map((g) => [g.name, g] as const))('%s: terminal states ignore all input', (_, m) => {
    let terminals = 0;
    for (let seed = 1; seed < 100; seed++) {
      const s = playRandom(m, seed, 10_000, () => {}, LONG);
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

  // GameModule.step: the phones get to a deadline at different ticks, and must agree all the same.
  it.each(TURN_GAMES.map((g) => [g.name, g] as const))('%s: a deadline has the same effect at any later tick, comes before a move, and never ends the round', (_, m) => {
    const buf = new Uint8Array(m.maxStateBytes);
    const h = (s: AnyState) => fnv1a32(buf, m.serialize(s, buf));
    const none = new Uint16Array(PLAYER_COUNT);
    for (let seed = 1; seed < 20; seed++) {
      playRandom(m, seed, 300, (s, _next, tick) => {
        if (m.isTerminal(s)) return;
        const late = deepFreeze(m.step(s, none, tick + LONG));
        expect(m.isTerminal(late)).toBe(false);
        expect(h(m.step(s, none, tick + 2 * LONG))).toBe(h(late));
        expect(m.step(late, none, tick + 2 * LONG)).toBe(late);
        for (let code = 1; code < 40; code += 3) {
          for (const inputs of [Uint16Array.of(code, 0), Uint16Array.of(0, code)]) {
            const [at, after] = [h(m.step(s, inputs, tick + LONG)), h(m.step(late, inputs, tick + LONG))];
            if (at !== after) expect(at, `seed ${seed} tick ${tick} inputs ${inputs.join()}`).toBe(after);
          }
        }
      });
    }
  });
});

describe.each(REALTIME_GAMES.map((g) => [g.name, g] as const))('realtime game: %s', (_, m) => {
  const bytes = (s: any) => {
    const buf = new Uint8Array(m.maxStateBytes + 64);
    const n = m.serialize(s, buf);
    expect(n).toBeLessThanOrEqual(m.maxStateBytes);
    return Array.from(buf.subarray(0, n));
  };
  /** A state full of some other match's leftovers, like the ones rollback hands to step(). */
  const used = () => {
    const s = m.createState();
    const next = m.createState();
    m.init(0xdead, s);
    m.step(s, Uint16Array.of(0xffff, 1), 0, next);
    return next;
  };
  const randomInputs = (r: number) => Uint16Array.of(r & 0xffff, r >>> 16);

  it('init writes the whole state, as a function of the seed alone', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed < 50; seed++) {
      const fresh = m.createState();
      const dirty = used();
      m.init(seed, fresh);
      m.init(seed, dirty);
      expect(bytes(dirty)).toEqual(bytes(fresh));
      seen.add(bytes(fresh).join());
    }
    expect(seen.size).toBeGreaterThan(40);
  });

  it('step writes the whole state, whatever `out` held, and leaves its arguments alone; terminal states freeze', () => {
    let terminals = 0;
    for (let seed = 1; seed < 20; seed++) {
      let s = m.createState();
      m.init(seed, s);
      let r = seed;
      let after = 0;
      for (let t = 0; t < 30_000 && after < 20; t++) {
        // Held for a while, like real players: noise alone would never win.
        if (t % 16 === 0) r = xorshift32(r);
        const inputs = randomInputs(r);
        const before = bytes(s);
        const fresh = m.createState();
        const dirty = used();
        m.step(s, inputs, t, fresh);
        m.step(s, inputs, t, dirty);
        // Plain checks first: a million expect() calls would take minutes.
        if (bytes(dirty).join() !== bytes(fresh).join()) expect(bytes(dirty), `seed ${seed} tick ${t}`).toEqual(bytes(fresh));
        if (bytes(s).join() !== before.join()) expect(bytes(s), `seed ${seed} tick ${t}`).toEqual(before);
        expect(Array.from(inputs)).toEqual(Array.from(randomInputs(r)));
        if (m.isTerminal(s)) {
          after++;
          expect(bytes(fresh)).toEqual(before);
          expect(m.result(s)).not.toBeNull();
        }
        s = fresh;
      }
      if (after > 0) terminals++;
    }
    expect(terminals).toBeGreaterThan(0);
  });
});
