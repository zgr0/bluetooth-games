import type { Hit } from './board';

export const START_SCORE = 501;

export type DartOutcome = {
  readonly outcome: 'score' | 'bust' | 'win';
  /** What is left to score. After a bust the same as before the dart. */
  readonly remaining: number;
};

/**
 * One dart for a player with `remaining` left (WDF rules 2.02 to 2.05). The round
 * is won on exactly zero, with a double. A dart that goes below zero, leaves one
 * (no double can finish that) or gets to zero without a double does not count.
 */
export function applyDart(remaining: number, hit: Pick<Hit, 'points' | 'isDouble'>): DartOutcome {
  const rest = remaining - hit.points;
  if (rest === 0 && hit.isDouble) return { outcome: 'win', remaining: 0 };
  if (rest < 2) return { outcome: 'bust', remaining };
  return { outcome: 'score', remaining: rest };
}
