import type { MatchController } from '../../framework/match/matchController';
import { faceBot, randomFace } from '../../games/findface/bot';
import type { FaceIntent, FaceView } from '../../games/findface/findface';
import { deriveSeed } from '../../transport/fake/prng';
import { secretPlayer } from './secretPlayer';

/** The simulated friend at Find the Face: picks a random character in every round, then asks until it knows. Call it once per tick. */
export function facePlayer(
  player: MatchController<any, FaceView, FaceIntent, number>,
  seed: number,
  pickTicks: number,
  thinkTicks: number
): (tick: number) => void {
  return secretPlayer(player, {
    hide: (round) => randomFace(deriveSeed(seed, round)),
    move: faceBot(seed),
    isOpen: (view) => view.open,
    hideTicks: pickTicks,
    thinkTicks,
  });
}
