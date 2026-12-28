import type { MatchController } from '../../framework/match/matchController';
import { memoryBot } from '../../games/memory/bot';
import type { MemoryIntent, MemoryView } from '../../games/memory/memory';

/** The simulated friend at Card Match: looks at every card that is turned, and thinks before it turns one. Call it once per tick. */
export function memoryPlayer(player: MatchController<any, MemoryView, MemoryIntent>, seed: number, thinkTicks: number): (tick: number) => void {
  const bot = memoryBot(seed);
  let round = -1;
  /** Tick since which it could turn a card; -1 while it cannot. */
  let since = -1;
  let last: MemoryView | null = null;
  return (tick) => {
    const { phase, view, awaitingHost } = player.snapshot();
    if (phase.kind !== 'playing' || view === null) {
      since = -1;
      return;
    }
    if (phase.round !== round) {
      round = phase.round;
      bot.forget();
    }
    // The same object until something changes, which is seldom: this runs 60 times a second.
    if (view !== last) bot.watch(view);
    last = view;
    if (!view.isMyTurn || awaitingHost) since = -1;
    else if (since < 0) since = tick;
    if (since < 0 || tick - since < thinkTicks) return;
    player.submit({ cell: bot.choose(view) });
    // As long again before the second card, also as the host, whose cards turn at once.
    since = -1;
  };
}
