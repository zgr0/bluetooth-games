import type { MatchController } from '../../framework/match/matchController';
import { seaBot } from '../../games/seabattle/bot';
import { randomFleet, type Fleet } from '../../games/seabattle/fleet';
import type { SeaIntent, SeaView } from '../../games/seabattle/seabattle';
import { deriveSeed } from '../../transport/fake/prng';

/** The simulated friend at Sea Battle: places a random fleet in every round, then shoots. Call it once per tick. */
export function seaPlayer(
  player: MatchController<any, SeaView, SeaIntent, Fleet>,
  seed: number,
  placeTicks: number,
  thinkTicks: number
): (tick: number) => void {
  const bot = seaBot(seed);
  let fleets = 0;
  let wants: 'place' | 'shoot' | null = null;
  let since = 0;
  return (tick) => {
    const { phase, secret, view, awaitingHost } = player.snapshot();
    let now: typeof wants = null;
    if (phase.kind === 'playing' && secret !== null && view !== null) {
      if (secret.mine === null) now = 'place';
      else if (secret.stage === 'play' && view.isMyTurn && view.open < 0 && !awaitingHost) now = 'shoot';
    }
    if (now !== wants) {
      wants = now;
      since = tick;
    }
    if (wants === null || tick - since < (wants === 'place' ? placeTicks : thinkTicks)) return;
    if (wants === 'place') player.commitSecret(randomFleet(deriveSeed(seed, ++fleets)));
    else player.submit({ cell: bot(view!) });
    // As long again before the next shot, also after a hit that is confirmed at once.
    wants = null;
  };
}
