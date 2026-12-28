import type { PlayerIndex } from '../../../framework/gameModule';
import { answerInput } from '../../../framework/sim/privateGame';
import type { InputEvent } from '../../../framework/sim/replay';
import { xorshift32 } from '../../../framework/sim/xorshift32';
import { faceBot, randomFace } from '../bot';
import { findface } from '../findface';
import { faceMatch } from './faceMatch';

/** Two bots, with inputs in between that the rules must ignore, and now and then a nonsense answer. */
export function noisyLog(seed: number): { log: InputEvent[]; ticks: number } {
  const m = faceMatch(seed, [randomFace(seed), randomFace(seed + 1000)]);
  const bots = [faceBot(seed), faceBot(seed + 2)];
  let r = seed;
  while (!findface.isTerminal(m.state())) {
    r = xorshift32(r);
    const { turn, asked } = m.state().game;
    const other = (1 - turn) as PlayerIndex;
    if (r % 3 === 0) m.put(((r >>> 9) & 1) as PlayerIndex, answerInput((r >>> 12) % 5)); // to no question
    if (r % 4 === 1) m.put(other, (r >>> 12) % 130); // out of turn
    if (r % 4 === 2) m.put(turn, asked[turn].indexOf(1) + 1); // the same again, or no input
    if (r % 4 === 3) m.put(turn, 17 + ((r >>> 12) % 84)); // no such question
    m.play(turn, bots[turn]!(m.view(turn)), r % 20 === 7 ? 99 : undefined);
  }
  return { log: m.log, ticks: m.tick() + 5 };
}
