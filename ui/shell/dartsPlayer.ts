import type { MatchController } from '../../framework/match/matchController';
import { dartsBot } from '../../games/darts/bot';
import type { DartsIntent, DartsView } from '../../games/darts/darts';

/** The simulated friend at darts: takes a moment to aim, then throws. Call it once per tick. */
export function dartsPlayer(player: MatchController<any, DartsView, DartsIntent>, seed: number, thinkTicks: number): (tick: number) => void {
  const bot = dartsBot(seed);
  /** Tick since which it could throw; -1 while it cannot. */
  let since = -1;
  return (tick) => {
    const { phase, view, awaitingHost } = player.snapshot();
    if (phase.kind !== 'playing' || !view?.isMyTurn || awaitingHost) {
      since = -1;
      return;
    }
    if (since < 0) since = tick;
    if (tick - since < thinkTicks) return;
    player.submit(bot(view));
    since = -1;
  };
}
