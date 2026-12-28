import { describe, expect, it } from 'vitest';

import { Answer, BOXES, catRules, hide, hideAndSeek } from '../../__tests__/hideAndSeek';
import { MAX_SECRET_BYTES, type PlayerIndex } from '../../gameModule';
import { hashScratch, hashState } from '../hash';
import { answerInput, privateGame } from '../privateGame';
import { compareReplays, replay, type InputEvent } from '../replay';
import { xorshift32 } from '../xorshift32';

const game = hideAndSeek();
type S = ReturnType<typeof game.init>;

const step = (s: S, player: PlayerIndex, input: number, tick = 1) => {
  const inputs = new Uint16Array(2);
  inputs[player] = input;
  return game.step(s, inputs, tick);
};
const hash = (s: S) => hashState(game, s, hashScratch(game));

/** A whole round of honest answers, with junk inputs in between, as an input log. */
function recorded(seed: number) {
  let r = seed;
  const rnd = (n: number) => (r = xorshift32(r)) % n;
  const secrets = [hide(rnd(4), 4 + rnd(4)), hide(rnd(4), 4 + rnd(4))];
  const log: InputEvent[] = [];
  let s = game.init(seed);
  let t = 0;
  while (!game.isTerminal(s)) {
    const asked = s.pending;
    const player = (rnd(4) === 0 ? rnd(2) : asked ? 1 - asked.asker : s.game.turn) as PlayerIndex;
    const prior = s.log.filter((e) => e.asker !== player);
    const input = asked && player !== asked.asker ? answerInput(catRules.answer(secrets[player]!, asked.question, prior)) : 1 + rnd(BOXES + 2);
    log.push({ tick: t, player, input });
    s = step(s, player, input, t);
    t += 1 + rnd(5);
  }
  return { log, ticks: t + 3, final: s };
}

describe('private game: shared state', () => {
  it('replays of a recorded round agree on every tick', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { log, ticks, final } = recorded(seed);
      expect(compareReplays(game, seed, log, ticks).divergedAt).toBeNull();
      expect(replay(game, seed, log, ticks)).toBe(hash(final));
    }
  });

  it('a question waits for its answer, and only the asked player can give it', () => {
    const s0 = game.init(5);
    const asker = s0.game.turn;
    const other = (1 - asker) as PlayerIndex;
    expect(step(s0, asker, answerInput(1))).toBe(s0); // nothing to answer
    expect(step(s0, other, 1)).toBe(s0); // not their turn
    expect(step(s0, asker, 0)).toBe(s0);

    const s1 = step(s0, asker, 3);
    expect(s1.pending).toEqual({ asker, question: 3 });
    expect(step(s1, asker, 4)).toBe(s1);
    expect(step(s1, asker, answerInput(1))).toBe(s1); // not one's own question
    expect(step(s1, other, 4)).toBe(s1); // a question that crossed ours is no answer

    const s2 = step(s1, other, answerInput(Answer.NO), 77);
    expect(s2.pending).toBeNull();
    expect(s2.log).toEqual([{ tick: 77, asker, question: 3, answer: 0 }]);
  });

  it('the log is immutable: entries, the list, and the older state', () => {
    let s = game.init(5);
    s = step(s, s.game.turn, 3);
    s = step(s, (1 - s.pending!.asker) as PlayerIndex, answerInput(0));
    const before = s;
    expect(() => (s.log as unknown[]).push(1)).toThrow(TypeError);
    expect(() => ((s.log[0] as { answer: number }).answer = 1)).toThrow(TypeError);
    s = step(s, s.game.turn, 4);
    s = step(s, (1 - s.pending!.asker) as PlayerIndex, answerInput(0));
    expect(before.log.length).toBe(1);
    expect(s.log.length).toBe(2);
    expect(s.log[0]).toBe(before.log[0]);
  });

  it('the hash sees the open question and every field of every answer', () => {
    const s0 = game.init(5);
    const asker = s0.game.turn;
    const other = (1 - asker) as PlayerIndex;
    const seen = [hash(s0)];
    for (const q of [3, 4]) {
      const s1 = step(s0, asker, q);
      seen.push(hash(s1));
      for (const a of [0, 1]) for (const t of [8, 9]) seen.push(hash(step(s1, other, answerInput(a), t)));
    }
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('accepts no question after maxQuestions, and never outgrows maxStateBytes', () => {
    const endless = privateGame<number, null, number, number>({
      id: 1, version: 1, name: 'endless', maxGameBytes: 1, maxQuestions: 3,
      init: () => 0,
      canAsk: () => true,
      answered: (g) => g + 1,
      isTerminal: () => false,
      result: () => null,
      serialize: (g, out) => ((out[0] = g), 1),
      encodeQuestion: (i) => i,
      view: () => null,
      secret: { maxBytes: 1, isLegal: () => true, encode: () => 1, decode: () => 0, answer: () => 0 },
    });
    let s = endless.init(1);
    for (let i = 0; i < 3; i++) s = endless.step(endless.step(s, Uint16Array.of(1, 0), i), Uint16Array.of(0, answerInput(0x7fff)), i);
    expect(s.log.length).toBe(3);
    expect(endless.step(s, Uint16Array.of(1, 1), 9)).toBe(s);
    expect(endless.serialize(s, new Uint8Array(200))).toBe(endless.maxStateBytes);
    expect([endless.encodeInput(0x7fff), endless.encodeInput(0x8000), endless.encodeInput(-1)]).toEqual([0x7fff, 0, 0]);
  });

  it('notices game state that would go unhashed', () => {
    const small = hideAndSeek({ maxGameBytes: 7 });
    expect(() => hashState(small, small.init(1), hashScratch(small))).toThrow(RangeError);
  });

  it('refuses secrets that would not fit a reveal', () => {
    expect(() => hideAndSeek({ secret: { maxBytes: MAX_SECRET_BYTES + 1 } })).toThrow(RangeError);
    expect(() => hideAndSeek({ secret: { maxBytes: 0 } })).toThrow(RangeError);
  });
});
