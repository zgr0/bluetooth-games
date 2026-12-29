import type { MatchController } from '../../framework/match/matchController';
import { chessBot } from '../../games/chess/bot';
import { CHESS_SECONDS, type ChessGameState, type ChessIntent, type ChessView } from '../../games/chess/chess';
import { ChessClock } from './chessClock';

/** The simulated friend at chess: thinks, then moves or answers a draw offer. Call it once per tick. */
export function chessPlayer(
  player: MatchController<ChessGameState, ChessView, ChessIntent>,
  gameId: number,
  seed: number,
  thinkTicks: number
): (tick: number) => void {
  const bot = chessBot(seed);
  const clock = CHESS_SECONDS[gameId]! > 0 ? new ChessClock(player) : null;
  /** Tick since which it could do something; -1 while it cannot. */
  let since = -1;
  return (tick) => {
    clock?.tick();
    const { phase, view, awaitingHost } = player.snapshot();
    if (phase.kind !== 'playing' || view === null || awaitingHost || (!view.isMyTurn && view.offer !== 'theirs')) {
      since = -1;
      return;
    }
    if (since < 0) since = tick;
    if (tick - since < thinkTicks) return;
    const intent = bot(view);
    if (intent !== null) player.submit(intent);
    since = -1;
  };
}
