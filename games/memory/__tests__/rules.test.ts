import { describe, expect, it } from 'vitest';

import type { PlayerIndex } from '../../../framework/gameModule';
import { xorshift32 } from '../../../framework/sim/xorshift32';
import { memory4, memory6, SHOW_TICKS, type MemoryState } from '../memory';
import { memoryMatch } from './memoryMatch';

const GAMES = [
  ['4×4', memory4, 16],
  ['6×6', memory6, 36],
] as const;
const other = (p: PlayerIndex) => (1 - p) as PlayerIndex;
const none = new Uint16Array(2);

describe.each(GAMES)('the shuffle, %s', (_, game, cells) => {
  it('has every picture exactly twice', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const sorted = [...game.init(seed).deck].sort((a, b) => a - b);
      expect(sorted).toEqual(Array.from({ length: cells }, (__, i) => i >> 1));
    }
  });

  it('is the same on two instances with the same seed', () => {
    for (const seed of [1, 2, 0xdeadbeef, 0xffffffff]) expect(game.init(seed)).toEqual(game.init(seed));
  });

  it('is another one for every other seed', () => {
    const layouts = new Set<string>();
    for (let seed = 1; seed <= 2000; seed++) layouts.add(game.init(seed).deck.join());
    // 16 cards in pairs give 81 billion layouts, so not even two of 2,000 should be equal.
    expect(layouts.size).toBe(2000);
  });

  it('puts every picture everywhere about equally often', () => {
    const SEEDS = 8000;
    const count = Array.from({ length: cells }, () => new Array<number>(cells / 2).fill(0));
    // Mixed, as the handshake does it: seeds in a row are not what a match gets.
    for (let i = 1, seed = 1; i <= SEEDS; i++) game.init((seed = xorshift32(seed))).deck.forEach((face, cell) => count[cell]![face]!++);
    const expected = SEEDS / (cells / 2);
    for (const n of count.flat()) expect(Math.abs(n - expected)).toBeLessThan(6 * Math.sqrt(expected));
  });

  it('lets either player begin', () => {
    let host = 0;
    for (let i = 1, seed = 1; i <= 1000; i++) if (game.init((seed = xorshift32(seed))).turn === 0) host++;
    expect(host).toBeGreaterThan(400);
    expect(host).toBeLessThan(600);
  });
});

it('the layout of a seed never changes: another one needs a new game version', () => {
  expect(memory4.init(1).deck.join(' ')).toBe('6 7 7 4 4 1 3 5 5 1 3 2 0 6 2 0');
  expect(memory6.init(1).deck.join(' ')).toBe('13 0 16 6 17 17 0 10 3 7 9 8 4 5 10 12 14 1 15 6 7 2 11 5 9 13 2 15 3 11 1 8 16 14 12 4');
});

describe.each(GAMES)('the rules, %s', (_, game, cells) => {
  const begin = (seed = 7) => {
    const m = memoryMatch(game, seed);
    const me = m.state().turn;
    return { m, me, friend: other(me) };
  };

  it('a match scores, stays, and the same player goes on at once', () => {
    const { m, me, friend } = begin();
    const { a, twin } = m.cards();
    expect(m.flip(me, a)).toBe(true);
    expect(m.flip(me, twin)).toBe(true);
    expect(m.state()).toMatchObject({ phase: 'first', turn: me, first: -1, second: -1 });
    expect(m.state().score[me]).toBe(1);
    expect(m.state().score[friend]).toBe(0);
    expect(m.view(friend)).toMatchObject({ isMyTurn: false, pairs: 0, friendPairs: 1 });
    expect(m.view(friend).owners[a]).toBe('theirs');
    expect(m.view(me).owners[twin]).toBe('mine');
    expect(m.flip(me, m.cards().a)).toBe(true);
  });

  it('a miss shows both cards for SHOW_TICKS, locks out both players, then passes the turn', () => {
    const { m, me, friend } = begin();
    const { a, twin, other: wrong } = m.cards();
    m.flip(me, a);
    const at = m.tick();
    m.flip(me, wrong);
    const shown = m.state();
    expect(shown).toMatchObject({ phase: 'showing', turn: me, first: a, second: wrong, hideAt: at + SHOW_TICKS });
    // Every tick of the window, with every way to tap.
    while (m.tick() < at + SHOW_TICKS) {
      for (const p of [me, friend]) {
        expect(m.view(p)).toMatchObject({ isMyTurn: false, showing: true });
        expect(m.view(p).faces.filter((f) => f >= 0)).toHaveLength(2);
      }
      const p = m.tick() % 2 === 0 ? me : friend;
      expect(m.flip(p, m.tick() % 3 === 0 ? a : twin)).toBe(false);
      expect(m.state()).toBe(shown);
    }
    m.wait(1);
    expect(m.state()).toMatchObject({ phase: 'first', turn: friend, first: -1, second: -1, hideAt: 0, score: [0, 0] });
    expect(m.view(friend)).toMatchObject({ isMyTurn: true, showing: false });
    expect(m.view(me).isMyTurn).toBe(false);
    expect(m.view(me).faces.every((f) => f === -1)).toBe(true);
    expect(m.flip(me, a)).toBe(false);
    expect(m.flip(friend, a)).toBe(true);
  });

  it('the friend may tap in the very tick that hides the cards, and whoever missed may not', () => {
    for (const taps of ['friend', 'me'] as const) {
      const { m, me, friend } = begin();
      const { a, other: wrong } = m.cards();
      m.flip(me, a);
      m.flip(me, wrong);
      m.wait(SHOW_TICKS - 1);
      expect(m.state().phase).toBe('showing');
      m.flip(taps === 'me' ? me : friend, wrong);
      expect(m.state()).toMatchObject(taps === 'me' ? { phase: 'first', turn: friend, first: -1 } : { phase: 'second', turn: friend, first: wrong });
    }
  });

  it('ignores the player who is not on turn, the same card twice, a pair that is gone, and nonsense', () => {
    const { m, me, friend } = begin();
    const { a, twin } = m.cards();
    const refused = (p: PlayerIndex, input: number) => {
      const before = m.state();
      expect(m.put(p, input), `input ${input}`).toBe(false);
      expect(m.state()).toBe(before);
    };
    refused(friend, a + 1);
    m.flip(me, a);
    refused(friend, twin + 1);
    refused(me, a + 1);
    m.flip(me, twin);
    for (const input of [a + 1, twin + 1, 0, cells + 1, 0x8001, 0xffff]) refused(me, input);
  });

  it('turns taps into input codes, and nothing else', () => {
    expect(game.encodeInput({ cell: 0 })).toBe(1);
    expect(game.encodeInput({ cell: cells - 1 })).toBe(cells);
    for (const cell of [-1, cells, NaN, 1 / 2, Infinity]) expect(game.encodeInput({ cell })).toBe(0);
  });

  it('ends with the last pair: more pairs win', () => {
    const { m, me } = begin();
    let guard = 0;
    while (!game.isTerminal(m.state()) && guard++ < cells) {
      expect(game.result(m.state())).toBeNull();
      const { a, twin } = m.cards();
      m.flip(me, a);
      m.flip(me, twin);
    }
    expect(m.state().phase).toBe('over');
    expect(m.state().score[me]).toBe(cells / 2);
    expect(game.result(m.state())).toEqual({ kind: 'win', player: me });
    expect(m.view(me)).toMatchObject({ isMyTurn: false, pairs: cells / 2, friendPairs: 0 });
    const end = m.state();
    for (let c = 0; c < cells; c++) expect(m.flip(me, c)).toBe(false);
    m.wait(200);
    expect(m.state()).toBe(end);
  });

  it('as many pairs each is a draw', () => {
    const { m, me, friend } = begin();
    const half = cells / 4;
    const take = (p: PlayerIndex) => {
      const { a, twin } = m.cards();
      m.flip(p, a);
      m.flip(p, twin);
    };
    for (let i = 0; i < half; i++) take(me);
    const { a, other: wrong } = m.cards();
    m.flip(me, a);
    m.flip(me, wrong);
    m.wait(SHOW_TICKS);
    while (!game.isTerminal(m.state())) take(friend);
    expect(m.state().score).toEqual([half, half]);
    expect(game.result(m.state())).toEqual({ kind: 'draw' });
  });

  it('the view shows no card that lies face down', () => {
    const { m, me, friend } = begin();
    const { a } = m.cards();
    expect(m.view(me).faces.every((f) => f === -1)).toBe(true);
    m.flip(me, a);
    for (const p of [me, friend]) {
      const { faces, side } = m.view(p);
      expect(side * side).toBe(cells);
      expect(faces.flatMap((f, c) => (f >= 0 ? [c] : []))).toEqual([a]);
      expect(faces[a]).toBe(m.state().deck[a]);
    }
  });

  it('hides the cards the same way however late the next tick comes', () => {
    const { m, me } = begin();
    const { a, other: wrong } = m.cards();
    m.flip(me, a);
    m.flip(me, wrong);
    const { hideAt } = m.state();
    const inTime = game.step(m.state(), none, hideAt);
    for (const late of [1, 7, 1000, 100_000]) expect(game.step(m.state(), none, hideAt + late)).toEqual(inTime);
  });

  it('every field of the state is in the hashed bytes', () => {
    const buf = new Uint8Array(game.maxStateBytes);
    const bytes = (s: MemoryState) => Array.from(buf.slice(0, game.serialize(s, buf)));
    const s = game.init(5);
    const deck = [...s.deck];
    deck[0] = deck[0]! ^ 1;
    const changed: Partial<Record<keyof MemoryState, MemoryState>> = {
      deck: { ...s, deck },
      owner: { ...s, owner: s.owner.map((o, i) => (i === cells - 1 ? 2 : o)) },
      phase: { ...s, phase: 'showing' },
      turn: { ...s, turn: other(s.turn) },
      first: { ...s, first: 0 },
      second: { ...s, second: 0 },
      hideAt: { ...s, hideAt: 0x01000000 },
      score: { ...s, score: [0, 1] },
      rng: { ...s, rng: (s.rng ^ 1) >>> 0 },
    };
    expect(Object.keys(changed).sort()).toEqual(Object.keys(s).sort());
    for (const [field, t] of Object.entries(changed)) expect(bytes(t), field).not.toEqual(bytes(s));
    expect(bytes(s)).toHaveLength(game.maxStateBytes);
  });
});

it('the two sizes are two games, so that both phones agree on the size', () => {
  expect(memory4.id).not.toBe(memory6.id);
});
