import type { PlayerIndex } from '../../../framework/gameModule';
import type { InputEvent } from '../../../framework/sim/replay';
import { answerInput } from '../../../framework/sim/privateGame';
import type { Fleet } from '../fleet';
import { seabattle } from '../seabattle';

export type SeaState = ReturnType<typeof seabattle.init>;

/** The rules alone, without phones: shots in, true answers from the two fleets, and everything written down. */
export function seaMatch(seed: number, fleets: readonly [Fleet, Fleet]) {
  const log: InputEvent[] = [];
  let state = seabattle.init(seed);
  let tick = 0;
  /** False if the rules ignore it. */
  const put = (player: PlayerIndex, input: number) => {
    const inputs = new Uint16Array(2);
    inputs[player] = input;
    const next = seabattle.step(state, inputs, ++tick);
    log.push({ tick, player, input });
    if (next === state) return false;
    state = next;
    return true;
  };
  /** `lie` replaces the answer. */
  const shoot = (player: PlayerIndex, cell: number, lie?: number) => {
    if (!put(player, seabattle.encodeInput({ cell }))) return null;
    const owner = (1 - player) as PlayerIndex;
    const prior = state.log.filter((e) => e.asker === player);
    const answer = lie ?? seabattle.secret.answer(fleets[owner], cell + 1, prior);
    put(owner, answerInput(answer));
    return answer;
  };
  return {
    log,
    put,
    shoot,
    state: () => state,
    tick: () => tick,
    view: (viewer: PlayerIndex) => seabattle.render.view(state, viewer, fleets[viewer]),
  };
}
