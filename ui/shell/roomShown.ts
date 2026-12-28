import type { GameResult } from '../../framework/gameModule';
import type { LinkStage } from '../../framework/room/linkStage';
import { INTERMISSION_TICKS, same, type RoomView } from '../../framework/room/room';
import { TICK_HZ } from '../../framework/tickLoop';
import type { Strings } from '../i18n/strings';
import type { ShellView } from './shellTypes';

/*
 * What a room looks like on screen. Plain functions, because the screens draw by
 * them, the store acts by them and PressGuard has to know of every change.
 *
 * While the link is down `game.phase` belongs to a match that is already dead, so
 * nothing here goes by it alone.
 */

export type OverlayButton = 'retry' | 'leave';
export type Overlay = { readonly title: string; readonly body: string; readonly buttons: readonly OverlayButton[] };

const BUTTONS: Record<LinkStage, readonly OverlayButton[]> = {
  ok: [],
  hold_on: [],
  reconnecting: ['leave'],
  gave_up: ['retry', 'leave'],
};

/** Whether the overlay lies over everything else and has the only buttons. In `hold_on` it only says something. */
export function isCovered(link: LinkStage): boolean {
  return BUTTONS[link].length > 0;
}

/**
 * Whether the friend cannot be told anything, or has gone quiet, so that the only
 * way out is to leave the room. It takes both: `reachable` knows of a dropped
 * socket 2 s before `link` does, and `link` of a friend whose socket still stands
 * but who does not answer.
 */
export function friendGone({ room }: ShellView): boolean {
  return room !== null && (!room.reachable || room.link !== 'ok');
}

/**
 * Whether the friend could be told something at least once in this room. For a
 * moment at the very start a guest cannot: it waits for the host's first word.
 */
export function metAfter(met: boolean, { room }: ShellView): boolean {
  return room !== null && (met || room.reachable);
}

/** Whether the lobby says that the friend is there. The very start, see `metAfter`, must not look like trouble. */
export function friendHere(v: ShellView, met: boolean): boolean {
  return v.room !== null && (met ? !friendGone(v) : v.room.link === 'ok');
}

/** What to say while nothing is heard from the friend. `roundOver`: no round was broken off. */
export function overlayFor(v: RoomView, s: Strings, roundOver = false): Overlay | null {
  const buttons = BUTTONS[v.link];
  switch (v.link) {
    case 'ok':
      return null;
    case 'hold_on':
      return { title: s.holdOn, body: s.holdOnBody, buttons };
    case 'reconnecting':
      return { title: s.reconnecting, body: reconnectingBody(v, s, roundOver), buttons };
    case 'gave_up':
      return { title: s.gaveUp, body: s.gaveUpBody, buttons };
  }
}

function reconnectingBody(v: RoomView, s: Strings, roundOver: boolean): string {
  if (v.stage === 'lobby') return s.reconnectingLobbyBody;
  return roundOver || v.stage === 'series_over' ? s.reconnectingBetweenBody : s.reconnectingBody;
}

/**
 * A guest whose app has restarted has to find the host's phone again, and cannot
 * if nobody can see it. Earlier there is no point: ShellHost ignores the command.
 */
export function offersVisible(v: ShellView): boolean {
  return v.room !== null && isCovered(v.room.link) && v.ticket !== null && v.visible === 'no';
}

/**
 * The result of the round on screen, null while it runs. Kept here because the
 * phase forgets it as soon as the session dies, and the player is still looking at it.
 * The same object for the whole round, although every view brings a copy.
 */
export function resultAfter(kept: GameResult | null, before: ShellView, after: ShellView): GameResult | null {
  const phase = after.game?.phase;
  if (phase?.kind === 'round_over') return same(kept, phase.result) ? kept : phase.result;
  if (phase?.kind !== 'ended') return null;
  if (before.game?.phase.kind !== 'playing') return kept;
  // The session died in the very tick that ended the round: only the score tells.
  const wins = before.room?.series.wins;
  const now = after.room?.series.wins;
  if (wins === undefined || now === undefined) return null;
  if (now[0] > wins[0]) return { kind: 'win', player: 0 };
  if (now[1] > wins[1]) return { kind: 'win', player: 1 };
  return null;
}

/** Whether the player may have a finger on the board: from the start of a round to its result, short gaps included. */
export function roundRuns(v: ShellView, result: GameResult | null): boolean {
  return v.room?.stage === 'match' && result === null && !isCovered(v.room.link);
}

/** What lies over the bottom of the board: the way to the next round, or the end of the match. */
export function panelFor(v: ShellView, result: GameResult | null): 'next' | 'decided' | null {
  if (v.room === null || isCovered(v.room.link)) return null;
  if (v.room.stage === 'series_over') return 'decided';
  return v.room.stage === 'match' && result !== null ? 'next' : null;
}

const INTERMISSION_S = INTERMISSION_TICKS / TICK_HZ;

/** What the countdown shows this long after the round's end came on screen. The round begins when the room says so, so it waits at 1. */
export function secondsLeft(elapsedMs: number): number {
  return Math.max(1, Math.min(INTERMISSION_S, INTERMISSION_S - Math.floor(elapsedMs / 1000)));
}
