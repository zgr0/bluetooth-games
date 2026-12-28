import type { MatchController } from '../../framework/match/matchController';
import { seaBot } from '../../games/seabattle/bot';
import { randomFleet, type Fleet } from '../../games/seabattle/fleet';
import type { SeaIntent, SeaView } from '../../games/seabattle/seabattle';
import { deriveSeed } from '../../transport/fake/prng';
import { secretPlayer } from './secretPlayer';

/** The simulated friend at Sea Battle: places a random fleet in every round, then shoots. Call it once per tick. */
export function seaPlayer(
  player: MatchController<any, SeaView, SeaIntent, Fleet>,
  seed: number,
  placeTicks: number,
  thinkTicks: number
): (tick: number) => void {
  const bot = seaBot(seed);
  return secretPlayer(player, {
    hide: (round) => randomFleet(deriveSeed(seed, round)),
    move: (view) => ({ cell: bot(view) }),
    isOpen: (view) => view.open >= 0,
    hideTicks: placeTicks,
    thinkTicks,
  });
}
