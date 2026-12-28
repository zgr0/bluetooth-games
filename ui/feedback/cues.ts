import type { LinkStage } from '../../framework/room/linkStage';
import type { ShellView } from '../shell/shellTypes';

/** A moment worth a sound and a tap. The names are also those of the files in assets/sounds. */
export type Cue = 'connected' | 'your_turn' | 'point' | 'win' | 'lose' | 'link_trouble' | 'link_back';

/**
 * What the player should hear and feel when `after` replaces `before`: at most
 * one cue, the most important one, because two sounds at once are just noise.
 */
export function cuesFor(before: ShellView, after: ShellView): readonly Cue[] {
  if (after.room === null) return [];
  // Null until the friend is there, and it stays through every reconnect.
  if (before.room === null) return ['connected'];

  const wasLost = lost(before.room.link);
  if (!wasLost && lost(after.room.link)) return ['link_trouble'];
  if (wasLost && after.room.link === 'ok') return ['link_back'];

  const result = roundResult(before, after);
  if (result !== null) return [result];
  if (scored(before, after)) return ['point'];
  if (!isMyTurn(before) && isMyTurn(after)) return ['your_turn'];
  return [];
}

/** `hold_on` is not enough: most short gaps end by themselves. */
function lost(link: LinkStage): boolean {
  return link === 'reconnecting' || link === 'gave_up';
}

/**
 * Both the phase and the score have to say so. The score alone also changes
 * when the host, after a reconnect, tells us of a round we did not see end.
 */
function roundResult(before: ShellView, after: ShellView): 'win' | 'lose' | null {
  if (!roundEnded(before, after)) return null;
  const { me, series } = after.room!;
  const winner = series.wins.findIndex((n, player) => n > before.room!.series.wins[player]!);
  if (winner < 0) return null; // a draw, or the round was broken off
  return winner === me ? 'win' : 'lose';
}

/** If the session dies in the tick that ends the round, the phase goes straight to `ended`. */
function roundEnded(before: ShellView, after: ShellView): boolean {
  const phase = after.game?.phase.kind;
  return phase === 'round_over' || (phase === 'ended' && before.game?.phase.kind === 'playing');
}

/** What cues need of a turn-based game's view. Realtime games have no board. */
type AnyBoard = {
  readonly isMyTurn?: boolean;
  /** Our shots that hit, in a game that has such a thing. */
  readonly hits?: number;
  /** Our pairs, in Card Match. */
  readonly pairs?: number;
} | null | undefined;

const boardOf = (v: ShellView) => v.game?.board as AnyBoard;

/** What we have got so far in this round, in a game that counts it in its view. */
function gained(v: ShellView): number {
  const board = boardOf(v);
  return board?.hits ?? board?.pairs ?? 0;
}

/** A point, a hit or a pair. Without points a game stays at 0 : 0, and a new round goes back to it. */
function scored(before: ShellView, after: ShellView): boolean {
  if (before.game === null || after.game?.phase.kind !== 'playing') return false;
  const [a, b] = [before.game.points, after.game.points];
  return b[0] + b[1] > a[0] + a[1] || gained(after) > gained(before);
}

/** Every turn-based game says `isMyTurn` in its view. While secrets are still being chosen, it is nobody's. */
function isMyTurn(v: ShellView): boolean {
  if (v.game?.phase.kind !== 'playing' || v.game.secret?.stage === 'commit') return false;
  return boardOf(v)?.isMyTurn === true;
}
