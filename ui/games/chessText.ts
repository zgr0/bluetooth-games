import { WHITE } from '../../games/chess/board';
import { CHESS_SECONDS, type ChessView } from '../../games/chess/chess';
import { pgnOf } from '../../games/chess/notation';
import type { Strings } from '../i18n/strings';

/** '9:05'. Never hours: no clock here has as many. */
export function clockText(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Why the round is over. Who has won, SeriesPanel says. */
export function endText({ reason, outcome }: NonNullable<ChessView['end']>, s: Strings): string {
  const { ends } = s.chess;
  if (reason === 'time') return outcome === 'draw' ? ends.timeDraw : ends.time[outcome];
  if (reason === 'resign') return ends.resign[outcome === 'won' ? 'won' : 'lost'];
  return ends[reason];
}

/** The game as other chess programs read it. `day` is the player's own date. */
export function pgnFor(v: ChessView, gameId: number, me: string, friend: string, day: Date): string {
  const white = v.myColor === WHITE;
  const wonByWhite = (v.end?.outcome === 'won') === white;
  const two = (n: number) => String(n).padStart(2, '0');
  return pgnOf({
    white: white ? me : friend,
    black: white ? friend : me,
    date: `${day.getFullYear()}.${two(day.getMonth() + 1)}.${two(day.getDate())}`,
    sans: v.sans,
    result: v.end === null ? '*' : v.end.outcome === 'draw' ? '1/2-1/2' : wonByWhite ? '1-0' : '0-1',
    seconds: CHESS_SECONDS[gameId] ?? 0,
  });
}
