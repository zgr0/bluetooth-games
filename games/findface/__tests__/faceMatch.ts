import type { PlayerIndex } from '../../../framework/gameModule';
import { answerInput } from '../../../framework/sim/privateGame';
import type { InputEvent } from '../../../framework/sim/replay';
import { findface, type FaceIntent } from '../findface';

export type FaceState = ReturnType<typeof findface.init>;

/** The rules alone, without phones: questions in, true answers from the two characters, and everything written down. */
export function faceMatch(seed: number, characters: readonly [number, number]) {
  const log: InputEvent[] = [];
  let state = findface.init(seed);
  let tick = 0;
  /** False if the rules ignore it. */
  const put = (player: PlayerIndex, input: number) => {
    const inputs = new Uint16Array(2);
    inputs[player] = input;
    const next = findface.step(state, inputs, ++tick);
    log.push({ tick, player, input });
    if (next === state) return false;
    state = next;
    return true;
  };
  /** The answer, or null if the rules ignore the question. `lie` replaces the answer. */
  const play = (player: PlayerIndex, intent: FaceIntent, lie?: number) => {
    const code = findface.encodeInput(intent);
    if (!put(player, code)) return null;
    const owner = (1 - player) as PlayerIndex;
    const answer = lie ?? findface.secret.answer(characters[owner], code, []);
    put(owner, answerInput(answer));
    return answer;
  };
  return {
    log,
    put,
    play,
    ask: (player: PlayerIndex, question: number, lie?: number) => play(player, { kind: 'ask', question }, lie),
    guess: (player: PlayerIndex, character: number, lie?: number) => play(player, { kind: 'guess', character }, lie),
    state: () => state,
    tick: () => tick,
    view: (viewer: PlayerIndex) => findface.render.view(state, viewer, characters[viewer]),
  };
}
