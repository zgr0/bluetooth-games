import type { SessionFailure } from '../../protocol/session';
import type { GameResult } from '../gameModule';

/** Why a match is over for good. Everything the UI may have to explain. */
export type EndReason =
  /** We left (BYE sent). */
  | { readonly kind: 'left' }
  /** The peer left on purpose (BYE received). */
  | { readonly kind: 'peer_left' }
  /** Peers run different games or rule versions. */
  | { readonly kind: 'game_mismatch' }
  /** Simulations diverged; `tick` is the round tick of the commit that showed it. */
  | { readonly kind: 'desync'; readonly tick: number }
  /** Peer sent a framework message we could not decode or that made no sense now. */
  | { readonly kind: 'bad_message' }
  /** The reliable channel refused a message (window full). */
  | { readonly kind: 'send_failed' }
  /** The link or handshake failed underneath us. */
  | { readonly kind: 'session'; readonly failure: SessionFailure };

export type Phase =
  | { readonly kind: 'connecting' }
  /** Established; the host is about to send MATCH_START, the guest waits for it. */
  | { readonly kind: 'lobby' }
  | { readonly kind: 'playing'; readonly round: number }
  | {
      readonly kind: 'round_over';
      readonly round: number;
      readonly result: GameResult;
      readonly localRematch: boolean;
      readonly peerRematch: boolean;
    }
  | { readonly kind: 'ended'; readonly reason: EndReason };

export type LobbyEvent =
  | { readonly type: 'established' }
  | { readonly type: 'round_started'; readonly round: number }
  | { readonly type: 'round_finished'; readonly result: GameResult }
  | { readonly type: 'rematch_local' }
  | { readonly type: 'rematch_peer' }
  | { readonly type: 'end'; readonly reason: EndReason };

export const INITIAL_PHASE: Phase = Object.freeze({ kind: 'connecting' });

/**
 * Pure lobby/match lifecycle:
 *
 *   connecting ─established→ lobby ─round_started→ playing ─round_finished→ round_over
 *                                                     ↑                         │
 *                                                     └──── round_started ──────┘
 *   any ─end→ ended   (sticky: nothing leaves `ended`)
 *
 * An event that is not valid in the current phase returns the SAME object, so
 * callers can tell "ignored" from "moved" with `next === phase`.
 */
export function transition(phase: Phase, e: LobbyEvent): Phase {
  if (phase.kind === 'ended') return phase;
  if (e.type === 'end') return { kind: 'ended', reason: e.reason };
  switch (phase.kind) {
    case 'connecting':
      return e.type === 'established' ? { kind: 'lobby' } : phase;
    case 'lobby':
      return e.type === 'round_started' ? { kind: 'playing', round: e.round } : phase;
    case 'playing':
      return e.type === 'round_finished'
        ? { kind: 'round_over', round: phase.round, result: e.result, localRematch: false, peerRematch: false }
        : phase;
    case 'round_over':
      switch (e.type) {
        case 'round_started':
          return { kind: 'playing', round: e.round };
        case 'rematch_local':
          return phase.localRematch ? phase : { ...phase, localRematch: true };
        case 'rematch_peer':
          return phase.peerRematch ? phase : { ...phase, peerRematch: true };
        default:
          return phase;
      }
  }
}
