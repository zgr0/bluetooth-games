import { describe, expect, it } from 'vitest';

import type { PlayerIndex } from '../../../framework/gameModule';
import { answerInput } from '../../../framework/sim/privateGame';
import { CAST, QUESTIONS, traitAnswer } from '../cast';
import { findface, type FaceIntent } from '../findface';
import { faceMatch } from './faceMatch';

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
/** Seeds by who begins. */
const HOST_FIRST = SEEDS.find((s) => findface.init(s).game.turn === 0)!;
const GUEST_FIRST = SEEDS.find((s) => findface.init(s).game.turn === 1)!;

const [HOSTS, GUESTS, OTHER] = [3, 7, 11];
const match = (seed = HOST_FIRST) => faceMatch(seed, [HOSTS, GUESTS]);

describe('turns', () => {
  it('the seed says who begins, and after every answer it is the other one’s turn', () => {
    expect(match(GUEST_FIRST).view(1).isMyTurn).toBe(true);
    const m = match();
    for (let q = 0; q < 4; q++) {
      for (const p of [0, 1] as const) {
        expect(m.view(p).isMyTurn).toBe(true);
        expect(m.view(p === 0 ? 1 : 0).isMyTurn).toBe(false);
        expect(m.ask(p, q)).toBe(traitAnswer(p === 0 ? GUESTS : HOSTS, q) ? 1 : 0);
      }
    }
  });

  it('nobody asks or guesses out of turn, twice at once, or the same again', () => {
    const m = match();
    expect(m.ask(1, 0)).toBeNull();
    expect(m.guess(1, HOSTS)).toBeNull();
    expect(m.put(0, 1)).toBe(true);
    expect(m.view(0)).toMatchObject({ isMyTurn: true, open: true }); // still, while the answer is on its way
    expect(m.view(1).open).toBe(false);
    expect(m.put(0, 2)).toBe(false);
    expect(m.put(1, 2)).toBe(false);
    expect(m.put(1, answerInput(1))).toBe(true);
    expect(m.ask(1, 0)).not.toBeNull(); // the friend may ask the same
    expect(m.ask(0, 0)).toBeNull();
    expect(m.ask(0, 1)).not.toBeNull();
  });

  it('what is no question is no input', () => {
    const nonsense = [
      ...[-1, QUESTIONS.length, 0.5, NaN, undefined].map((question) => ({ kind: 'ask', question })),
      ...[-1, CAST.characters.length, 0.5, NaN, undefined].map((character) => ({ kind: 'guess', character })),
      { cell: 3 }, {},
    ];
    for (const x of nonsense) expect(findface.encodeInput(x as FaceIntent), JSON.stringify(x)).toBe(0);
    for (const code of [QUESTIONS.length + 1, 100, 101 + CAST.characters.length, 0x7fff]) expect(match().put(0, code), `${code}`).toBe(false);
  });
});

describe('the guess', () => {
  it.each([
    ['host', HOST_FIRST, 0, GUESTS],
    ['guest', GUEST_FIRST, 1, HOSTS],
  ] as const)('ends the round for the %s: right wins, wrong loses', (_, seed, player, right) => {
    const other = player === 0 ? 1 : 0;
    for (const [character, winner] of [[right, player], [OTHER, other]] as [number, PlayerIndex][]) {
      const m = match(seed);
      m.ask(player, 0);
      m.ask(other, 0);
      expect(findface.result(m.state())).toBeNull();
      expect(m.guess(player, character)).toBe(winner === player ? 1 : 0);
      expect(findface.isTerminal(m.state())).toBe(true);
      expect(findface.result(m.state())).toEqual({ kind: 'win', player: winner });
      expect(m.view(0).isMyTurn || m.view(1).isMyTurn).toBe(false);
      expect(m.view(player).guess).toEqual({ mine: true, character, right: winner === player });
      expect(m.view(other).guess).toEqual({ mine: false, character, right: winner === player });
      expect(m.ask(other, 1)).toBeNull();
      expect(m.guess(other, 0)).toBeNull();
    }
  });

  it('can be the first thing anybody does', () => {
    const m = match();
    m.guess(0, GUESTS);
    expect(findface.result(m.state())).toEqual({ kind: 'win', player: 0 });
  });

  it('is all that is left once a player has asked everything, so every round ends', () => {
    const m = match();
    QUESTIONS.forEach((_, q) => {
      expect(m.ask(0, q)).not.toBeNull();
      expect(m.ask(1, q)).not.toBeNull();
    });
    QUESTIONS.forEach((_, q) => expect(m.ask(0, q)).toBeNull());
    expect(m.guess(0, OTHER)).toBe(0);
    expect(findface.isTerminal(m.state())).toBe(true);
    const out = new Uint8Array(findface.maxStateBytes);
    expect(findface.serialize(m.state(), out)).toBe(findface.maxStateBytes);
  });
});

describe('answers', () => {
  it('one that makes no sense counts as a no', () => {
    const m = match();
    m.ask(0, 0, 77);
    expect(m.view(0).asked).toEqual([{ question: 0, yes: false }]);
    m.ask(1, 0);
    m.guess(0, GUESTS, 77);
    expect(findface.result(m.state())).toEqual({ kind: 'win', player: 1 }); // until the reveal shows the lie
  });

  it('come from the secret alone', () => {
    CAST.characters.forEach((_, c) => {
      QUESTIONS.forEach((_q, q) => expect(findface.secret.answer(c, q + 1, [])).toBe(traitAnswer(c, q) ? 1 : 0));
      CAST.characters.forEach((_g, g) => expect(findface.secret.answer(c, 101 + g, [])).toBe(g === c ? 1 : 0));
      expect(findface.secret.answer(c, 60, [])).toBe(0);
    });
  });
});

describe('the secret', () => {
  const { secret } = findface;
  it('is one of the cast, in one byte', () => {
    const out = new Uint8Array(secret.maxBytes);
    CAST.characters.forEach((_, c) => {
      expect(secret.isLegal(c)).toBe(true);
      expect(secret.decode(out.slice(0, secret.encode(c, out)))).toBe(c);
    });
  });

  it('is nothing else, whatever the friend sends', () => {
    for (const x of [-1, 24, 0.5, NaN, undefined, null, '3', [], {}]) expect(secret.isLegal(x as number)).toBe(false);
    for (const bytes of [[], [24], [255], [1, 2]]) expect(secret.decode(Uint8Array.from(bytes))).toBeNull();
  });
});

describe('the view', () => {
  it('has one’s own character, and what each has asked, in order', () => {
    const m = match();
    m.ask(0, 5);
    m.ask(1, 2);
    m.ask(0, 1);
    const yes = (c: number, question: number) => ({ question, yes: traitAnswer(c, question) });
    expect(m.view(0)).toMatchObject({ own: HOSTS, asked: [yes(GUESTS, 5), yes(GUESTS, 1)], friendAsked: [yes(HOSTS, 2)], guess: null });
    expect(m.view(1)).toMatchObject({ own: GUESTS, asked: [yes(HOSTS, 2)], friendAsked: [yes(GUESTS, 5), yes(GUESTS, 1)] });
    expect(findface.render.view(m.state(), 0).own).toBe(-1); // not chosen yet
  });

  it('knows nothing of the friend’s character but the answers', () => {
    const twin = CAST.characters.findIndex((_, c) => c !== GUESTS && traitAnswer(c, 0) === traitAnswer(GUESTS, 0));
    const [a, b] = [faceMatch(HOST_FIRST, [HOSTS, GUESTS]), faceMatch(HOST_FIRST, [HOSTS, twin])];
    for (const m of [a, b]) m.ask(0, 0);
    expect(a.view(0)).toEqual(b.view(0));
    expect(a.state()).toEqual(b.state());
  });
});
