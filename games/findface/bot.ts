import { rngInt, xorshift32 } from '../../framework/sim/xorshift32';
import { candidates, CAST, QUESTIONS } from './cast';
import type { FaceIntent, FaceView } from './findface';

/**
 * What the player whose view this is does next, from what that player can see: a
 * question that rules somebody out whatever the answer, not always the best one,
 * and the guess once only one character is left.
 */
export function faceMove({ asked }: FaceView, random: number): FaceIntent {
  const left = candidates(asked);
  // Nobody fits only if the friend lies. Then any guess will do, the reveal decides.
  if (left.length <= 1) return { kind: 'guess', character: left[0] ?? rngInt(random >>> 8, CAST.characters.length) };
  const useful = QUESTIONS.flatMap((_, question) => {
    const yes = candidates([...asked, { question, yes: true }]).length;
    return yes > 0 && yes < left.length ? [question] : [];
  });
  return { kind: 'ask', question: useful[rngInt(random >>> 8, useful.length)]! };
}

/** One player's moves, a function of the seed and of what it sees. */
export function faceBot(seed: number): (view: FaceView) => FaceIntent {
  let r = xorshift32(seed);
  return (view) => {
    r = xorshift32(r);
    return faceMove(view, r);
  };
}

/** A character to hide behind. */
export function randomFace(seed: number): number {
  return rngInt(xorshift32(xorshift32(seed)) >>> 8, CAST.characters.length);
}
