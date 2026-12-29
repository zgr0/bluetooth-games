import type { PlayerIndex } from '../../framework/gameModule';
import type { MatchController } from '../../framework/match/matchController';
import { TICK_HZ } from '../../framework/tickLoop';
import { ticksLeft, type ChessGameState, type ChessIntent } from '../../games/chess/chess';

/**
 * A match with a chess clock, seen from one phone: what the clock shows, and the
 * end of a round whose time is up. Call `tick` once per tick.
 *
 * Only the host sends FLAG. Its ticks are the ones that count, so for it the time
 * is up exactly when the rules say so. The guest hears of it like of any move.
 */
export class ChessClock {
  /** Whole seconds left, by PlayerIndex. The same array until one of them changes. */
  seconds: readonly [number, number] = [0, 0];

  constructor(private readonly ctl: MatchController<ChessGameState, any, ChessIntent>) {}

  tick(): void {
    const { phase, me } = this.ctl.snapshot();
    const before = this.ctl.current();
    if (before === null) return;
    const tick = this.ctl.roundTick();
    // Should it not go out now, with the channel full for example, the next tick tries again.
    if (me === 0 && phase.kind === 'playing' && isUp(before, tick)) this.ctl.submit({ kind: 'flag' });
    const s = this.ctl.current()!;
    const [a, b] = [secondsOf(s, 0, tick), secondsOf(s, 1, tick)];
    if (a !== this.seconds[0] || b !== this.seconds[1]) this.seconds = [a, b];
  }
}

function isUp(s: Readonly<ChessGameState>, tick: number): boolean {
  return ticksLeft(s, 0, tick) === 0 || ticksLeft(s, 1, tick) === 0;
}

/** Rounded up, so that 0:00 means that the time is up. */
function secondsOf(s: Readonly<ChessGameState>, player: PlayerIndex, tick: number): number {
  return Math.ceil(ticksLeft(s, player, tick) / TICK_HZ);
}
