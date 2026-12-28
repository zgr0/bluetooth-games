import type { PlayerIndex, QaEntry } from '../../framework/gameModule';
import { privateGame, type PrivateState } from '../../framework/sim/privateGame';
import { xorshift32 } from '../../framework/sim/xorshift32';
import { CAST, QUESTIONS, traitAnswer, type Asked } from './cast';

/**
 * Find the Face. Each player secretly picks a character, and they take turns to
 * ask about its traits. The friend's phone answers by itself, from the character
 * it has committed to. A guess takes the place of a question and ends the round:
 * right wins, wrong loses.
 */

export const FINDFACE_ID = 7;

const FACES = CAST.characters.length;
const ASKABLE = QUESTIONS.length;

/** Question codes: 1.. for QUESTIONS, and from here on "is it this character?". */
const FIRST_GUESS = 101;

/** Anything else counts as a no. The reveal finds out whoever sends that. */
const YES = 1;

export type FaceGame = {
  readonly turn: PlayerIndex;
  /** 0 = running, 1 = host won, 2 = guest won. */
  readonly winner: 0 | 1 | 2;
  /** For each player, 1 for every question they have asked. */
  readonly asked: readonly [readonly number[], readonly number[]];
  /** xorshift32 state. Carried (and hashed) even though only init draws from it. */
  readonly rng: number;
};

/** Positions in QUESTIONS and in CAST.characters. */
export type FaceIntent =
  | { readonly kind: 'ask'; readonly question: number }
  | { readonly kind: 'guess'; readonly character: number };

export type FaceView = {
  /** Stays true while the answer to one's own question is on its way. */
  readonly isMyTurn: boolean;
  /** Whether it is on its way. */
  readonly open: boolean;
  /** One's own character, or -1 until it is committed. */
  readonly own: number;
  /** One's own questions with the friend's answers, oldest first. */
  readonly asked: readonly Asked[];
  readonly friendAsked: readonly Asked[];
  /** The guess that has ended the round. */
  readonly guess: { readonly mine: boolean; readonly character: number; readonly right: boolean } | null;
};

const NONE_ASKED: readonly number[] = Object.freeze(Array.from({ length: ASKABLE }, () => 0));

const isGuess = (question: number) => question >= FIRST_GUESS;
const isFace = (character: unknown): character is number =>
  Number.isInteger(character) && (character as number) >= 0 && (character as number) < FACES;

function answered(g: Readonly<FaceGame>, { asker, question, answer }: QaEntry): FaceGame {
  const other: PlayerIndex = asker === 0 ? 1 : 0;
  if (isGuess(question)) {
    const winner = answer === YES ? asker : other;
    return { ...g, turn: other, winner: winner === 0 ? 1 : 2 };
  }
  const mine = g.asked[asker].slice();
  mine[question - 1] = 1;
  return { ...g, turn: other, asked: asker === 0 ? [mine, g.asked[1]] : [g.asked[0], mine] };
}

function serialize(g: Readonly<FaceGame>, out: Uint8Array): number {
  out.set([g.turn, g.winner, g.rng >>> 24, (g.rng >>> 16) & 0xff, (g.rng >>> 8) & 0xff, g.rng & 0xff]);
  out.set(g.asked[0], 6);
  out.set(g.asked[1], 6 + ASKABLE);
  return 6 + 2 * ASKABLE;
}

function view({ game, pending, log }: Readonly<PrivateState<FaceGame>>, viewer: PlayerIndex, own: number | null): FaceView {
  const askedBy = (mine: boolean) =>
    log
      .filter((e) => (e.asker === viewer) === mine && !isGuess(e.question))
      .map((e): Asked => ({ question: e.question - 1, yes: e.answer === YES }));
  const last = log.at(-1);
  return {
    isMyTurn: game.winner === 0 && game.turn === viewer,
    open: pending?.asker === viewer,
    own: own ?? -1,
    asked: askedBy(true),
    friendAsked: askedBy(false),
    guess:
      last !== undefined && isGuess(last.question)
        ? { mine: last.asker === viewer, character: last.question - FIRST_GUESS, right: last.answer === YES }
        : null,
  };
}

export const findface = privateGame<FaceGame, FaceView, FaceIntent, number>({
  id: FINDFACE_ID,
  // Also for a change in somebody's traits: see __tests__/cast.test.ts.
  version: 1,
  name: 'Find the Face',
  maxGameBytes: 6 + 2 * ASKABLE,
  // Both have asked everything, and then there is only the guess.
  maxQuestions: 2 * ASKABLE + 1,
  init: (seed) => {
    const rng = xorshift32(seed);
    return { turn: (rng & 1) as PlayerIndex, winner: 0, asked: [NONE_ASKED, NONE_ASKED], rng };
  },
  canAsk: (g, player, question) =>
    player === g.turn && (isGuess(question) ? isFace(question - FIRST_GUESS) : g.asked[player][question - 1] === 0),
  answered,
  isTerminal: (g) => g.winner !== 0,
  result: (g) => (g.winner === 0 ? null : { kind: 'win', player: g.winner === 1 ? 0 : 1 }),
  serialize,
  encodeQuestion: (intent) => {
    if (intent.kind === 'guess') return isFace(intent.character) ? FIRST_GUESS + intent.character : 0;
    return intent.kind === 'ask' && QUESTIONS[intent.question] !== undefined ? intent.question + 1 : 0;
  },
  view,
  secret: {
    maxBytes: 1,
    isLegal: isFace,
    encode: (character, out) => {
      out[0] = character;
      return 1;
    },
    decode: (bytes) => (bytes.length === 1 && isFace(bytes[0]) ? bytes[0] : null),
    answer: (character, question) => {
      if (isGuess(question)) return question - FIRST_GUESS === character ? YES : 0;
      return QUESTIONS[question - 1] !== undefined && traitAnswer(character, question - 1) ? YES : 0;
    },
  },
});
