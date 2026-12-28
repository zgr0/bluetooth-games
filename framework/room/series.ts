import { roundWinner, type GameResult, type PlayerIndex } from '../gameModule';

/**
 * The best-of-N score. It is kept apart from any match or session, so it is
 * still there after the link drops and comes back.
 */

export type BestOf = 1 | 3 | 5;

export type Series = {
  readonly bestOf: BestOf;
  /** Indexed by PlayerIndex. */
  readonly wins: readonly [number, number];
  readonly winner: PlayerIndex | null;
};

/** The series ends at the first side to reach a majority. */
export function winsNeeded(bestOf: BestOf): number {
  return (bestOf + 1) >> 1;
}

/** `wins` may already be decided: a score sent by the host is shown as it is. */
export function newSeries(bestOf: BestOf, wins: readonly [number, number] = [0, 0]): Series {
  const need = winsNeeded(bestOf);
  const winner = wins[0] >= need ? 0 : wins[1] >= need ? 1 : null;
  return { bestOf, wins: [wins[0], wins[1]], winner };
}

/** A draw counts for nobody, a cheat for the friend, and nothing counts once the series is decided. */
export function applyResult(s: Series, r: GameResult): Series {
  const player = roundWinner(r);
  if (player === null || s.winner !== null) return s;
  const wins: [number, number] = [s.wins[0], s.wins[1]];
  wins[player]++;
  return newSeries(s.bestOf, wins);
}
