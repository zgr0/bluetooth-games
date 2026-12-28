import { describe, expect, it } from 'vitest';

import { faceBot, faceMove, randomFace } from '../bot';
import { candidates, CAST, QUESTIONS, traitAnswer, type Asked } from '../cast';
import { findface, type FaceView } from '../findface';
import { faceMatch } from './faceMatch';

const seen = (asked: readonly Asked[]): FaceView => ({ isMyTurn: true, open: false, own: 0, asked, friendAsked: [], guess: null });
const about = (character: number): Asked[] => QUESTIONS.map((_, question) => ({ question, yes: traitAnswer(character, question) }));

describe('the bot', () => {
  it('asks only what rules somebody out, whatever the answer', () => {
    const asked = about(4).slice(0, 5);
    const left = candidates(asked);
    expect(left.length).toBeGreaterThan(1);
    for (let r = 0; r < 100; r++) {
      const move = faceMove(seen(asked), r << 8);
      if (move.kind !== 'ask') throw new Error('it still has a choice');
      expect(new Set(left.map((c) => traitAnswer(c, move.question))).size).toBe(2);
    }
  });

  it('guesses the only one left, and somebody if the friend’s answers fit nobody', () => {
    CAST.characters.forEach((_, c) => expect(faceMove(seen(about(c)), 5)).toEqual({ kind: 'guess', character: c }));
    const nobody = QUESTIONS.map((_, question) => ({ question, yes: true }));
    expect(candidates(nobody)).toEqual([]);
    expect(findface.encodeInput(faceMove(seen(nobody), 0xffffffff))).toBeGreaterThan(100);
  });

  it('hides behind everybody at some time', () => {
    const chosen = new Set(Array.from({ length: 500 }, (_, i) => randomFace(i + 1)));
    expect(chosen.size).toBe(CAST.characters.length);
  });

  it('always finds the friend’s character, in a sensible number of questions, and both players win often', () => {
    const wins = [0, 0];
    let questions = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const m = faceMatch(seed, [randomFace(seed), randomFace(seed + 1000)]);
      const bots = [faceBot(seed), faceBot(seed + 5000)];
      while (!findface.isTerminal(m.state())) {
        const p = m.state().game.turn;
        expect(m.play(p, bots[p]!(m.view(p))), `seed ${seed}`).not.toBeNull();
      }
      const { guess } = m.view(0);
      expect(guess!.right).toBe(true);
      wins[guess!.mine ? 0 : 1]!++;
      questions += m.state().log.length;
    }
    expect(questions / 200).toBeLessThan(16);
    expect(Math.min(...wins)).toBeGreaterThan(50);
  });
});
