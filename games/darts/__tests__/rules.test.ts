import { describe, expect, it } from 'vitest';

import { fixed } from '../../../framework/fixed';
import { LANDING_CODES } from '../board';
import { darts, DARTS_ID, type DartsState } from '../darts';
import { dartsMatch } from './dartsMatch';

/** A match in which the first player has `left` to score. The friend has missed all along. */
function near(left: 40 | 41) {
  const m = dartsMatch(1);
  const me = m.state().turn;
  // 501 - 7 × 60 = 81, and then 41 or 40.
  for (let i = 0; i < 7; i++) m.throws('t20', 'miss');
  if (left === 41) m.throws('s20', 'miss', 's20', 'miss');
  else m.throws('s1', 'miss', 's20', 'miss', 's20', 'miss');
  expect(m.state().remaining[me]).toBe(left);
  expect(m.state().turn).toBe(me);
  return { ...m, me, friend: me === 0 ? (1 as const) : (0 as const) };
}

describe('darts: turns', () => {
  it('starts at 501 each, and the seed decides who begins', () => {
    const first = [0, 0];
    for (let seed = 1; seed <= 1000; seed++) {
      const s = darts.init(seed);
      expect(s.remaining).toEqual([501, 501]);
      first[s.turn]!++;
    }
    expect(Math.min(...first)).toBeGreaterThan(400);
    expect(darts.id).toBe(DARTS_ID);
  });

  it('one dart each, in turn', () => {
    const m = dartsMatch(3);
    const me = m.state().turn;
    const friend = me === 0 ? 1 : 0;
    expect(m.hit(me, 't20')).toBe(true);
    expect(m.state().turn).toBe(friend);
    expect(m.hit(me, 't20')).toBe(false); // not a second one
    expect(m.hit(friend, 's19')).toBe(true);
    expect(m.state().turn).toBe(me);
    expect(m.state().remaining[me]).toBe(441);
    expect(m.state().remaining[friend]).toBe(482);
  });

  it('nothing holds a dart back: the next one counts on the very next tick', () => {
    const m = dartsMatch(3);
    const from = m.tick();
    expect(m.throws('t20', 't19', 's1', 'bull', 'miss')).toBe(true);
    expect(m.tick() - from).toBe(5);
    expect(m.state().thrown).toBe(5);
  });

  it('if both throw at once, only the dart of the player on turn counts', () => {
    const s = darts.init(1);
    const t20 = darts.encodeInput({ x: 0, y: fixed(-103) });
    const next = darts.step(s, Uint16Array.of(t20, t20), 0);
    expect(next.remaining[s.turn]).toBe(441);
    expect(next.remaining[1 - s.turn]).toBe(501);
    expect(next.thrown).toBe(1);
  });

  it('a miss passes the turn and changes no score', () => {
    const m = dartsMatch(3);
    const { turn } = m.state();
    expect(m.hit(turn, 'miss')).toBe(true);
    expect(m.state()).toMatchObject({ remaining: [501, 501], turn: 1 - turn, bust: false });
  });

  it('ignores what is not a place on the grid', () => {
    const m = dartsMatch(3);
    const before = m.state();
    for (const code of [0, LANDING_CODES + 1, 0xffff]) expect(m.put(before.turn, code)).toBe(false);
    expect(m.state()).toBe(before);
    expect(darts.encodeInput({ x: NaN, y: 0 })).toBe(0);
    expect(darts.encodeInput({ x: 0, y: Infinity })).toBe(0);
  });
});

describe('darts: the end', () => {
  it.each([
    ['one left', 41, 'd20'],
    ['below zero', 40, 't20'],
    ['below zero with a double', 41, 'bull'],
  ] as const)('a bust gives the score back and passes the turn: %s', (_, left, spot) => {
    const m = near(left);
    expect(m.hit(m.me, spot)).toBe(true);
    expect(m.state()).toMatchObject({ bust: true, turn: m.friend, over: false });
    expect(m.state().remaining[m.me]).toBe(left);
    expect(darts.result(m.state())).toBeNull();
    // It says so until the next dart.
    m.hit(m.friend, 'miss');
    expect(m.state().bust).toBe(false);
  });

  it('exactly zero with a single is a bust too', () => {
    const m = near(40);
    m.throws('s20', 'miss');
    m.hit(m.me, 's20');
    expect(m.state()).toMatchObject({ bust: true, over: false });
    expect(m.state().remaining[m.me]).toBe(20);
  });

  it('exactly zero with a double wins at once', () => {
    const m = near(40);
    expect(m.hit(m.me, 'd20')).toBe(true);
    const s = m.state();
    expect(s).toMatchObject({ over: true, turn: m.me, bust: false });
    expect(s.remaining[m.me]).toBe(0);
    expect(darts.isTerminal(s)).toBe(true);
    expect(darts.result(s)).toEqual({ kind: 'win', player: m.me });
    expect(m.hit(m.friend, 't20')).toBe(false);
    expect(m.hit(m.me, 't20')).toBe(false);
  });
});

describe('darts: what the players see', () => {
  it('both see the same darts, each from their own side', () => {
    const m = dartsMatch(3);
    const me = m.state().turn;
    const friend = me === 0 ? 1 : 0;
    expect(m.view(me)).toMatchObject({ isMyTurn: true, mine: null, theirs: null, last: '', thrown: 0, remaining: 501, friendRemaining: 501 });
    expect(m.view(friend).isMyTurn).toBe(false);
    m.hit(me, 't20');
    const t20 = { hit: { bed: 'treble', sector: 20, points: 60 } };
    expect(m.view(me)).toMatchObject({ isMyTurn: false, mine: t20, theirs: null, last: 'mine', thrown: 1, remaining: 441, friendRemaining: 501 });
    expect(m.view(friend)).toMatchObject({ isMyTurn: true, mine: null, theirs: t20, last: 'theirs', thrown: 1, remaining: 501, friendRemaining: 441 });
    expect(m.view(friend).theirs).toEqual(m.view(me).mine);
    m.hit(friend, 's1');
    // The last dart of each stays in the board.
    expect(m.view(me)).toMatchObject({ mine: t20, theirs: { hit: { bed: 'single', sector: 1 } }, last: 'theirs' });
  });

  it('the winning dart is there too, and it is nobody’s turn any more', () => {
    const m = near(40);
    m.hit(m.me, 'd20');
    expect(m.view(m.me)).toMatchObject({ isMyTurn: false, last: 'mine', remaining: 0, mine: { hit: { bed: 'double', sector: 20 } } });
    expect(m.view(m.friend)).toMatchObject({ isMyTurn: false, last: 'theirs', friendRemaining: 0 });
  });

  it('the crosshair starts differently for every dart, and alike on both phones', () => {
    const m = dartsMatch(3);
    const seen = new Set<number>();
    for (let i = 0; i < 50; i++) {
      expect(m.view(0).aimSeed).toBe(m.view(1).aimSeed);
      seen.add(m.view(0).aimSeed);
      m.throws('miss');
    }
    expect(seen.size).toBe(50);
  });
});

it('every field of the state is in the hashed bytes, for each player and to its last bit', () => {
  const base: DartsState = { over: false, turn: 0, remaining: [501, 501], landed: [7, 7], bust: false, thrown: 3, rng: 5 };
  const bytes = (s: DartsState) => {
    const out = new Uint8Array(darts.maxStateBytes);
    expect(darts.serialize(s, out)).toBe(darts.maxStateBytes);
    return out.join();
  };
  const others: Record<keyof DartsState, DartsState[]> = {
    over: [{ ...base, over: true }],
    turn: [{ ...base, turn: 1 }],
    remaining: [{ ...base, remaining: [500, 501] }, { ...base, remaining: [501, 500] }, { ...base, remaining: [245, 501] }, { ...base, remaining: [501, 245] }],
    landed: [{ ...base, landed: [8, 7] }, { ...base, landed: [7, 8] }, { ...base, landed: [7 + 256, 7] }, { ...base, landed: [7, 7 + 256] }],
    bust: [{ ...base, bust: true }],
    thrown: [{ ...base, thrown: 4 }, { ...base, thrown: 3 + 256 }],
    rng: [{ ...base, rng: 6 }, { ...base, rng: 5 + 2 ** 31 }],
  };
  // A new field has to be added here, or this does not compile.
  const all = [base, ...Object.values(others).flat()].map(bytes);
  expect(new Set(all).size).toBe(all.length);
});
