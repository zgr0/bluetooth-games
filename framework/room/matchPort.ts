import type { ClockSync } from '../../protocol/clockSync';
import type { Role } from '../../protocol/handshake';
import type { ProtocolSession, SendError, SessionFailure, SessionState } from '../../protocol/session';
import { err, OK_VOID, type Result } from '../../transport/result';
import type { Unsubscribe } from '../../transport/Transport';
import { MsgType } from '../match/messages';
import type { RealtimeSession } from '../match/realtimeController';
import { seedForRound } from '../sim/seed';

type ReliableListener = Parameters<ProtocolSession['onReliable']>[0];
type GameListener = Parameters<ProtocolSession['onGame']>[0];

/** Sent when a match ends, and never handed to a match. See `close()`. */
const NO_PAYLOAD = new Uint8Array(0);
const E_CLOSED = err<SendError>({ kind: 'not_established' });

/** Seed of match `matchNo` (u8). Mixed first, so a match does not repeat the round seeds of the bare session. */
export function matchSeed(sessionSeed: number, matchNo: number): number {
  return seedForRound(sessionSeed ^ 0x5bd1e995, matchNo);
}

/**
 * What a match gets instead of the session, so that ending the match does not
 * hang up on the friend. To the controllers it looks like a session that is
 * already established; `close()` ends only this view of it.
 *
 * Create it while the session is established. The Room drops the controller
 * once `closed()` is true.
 *
 * Rules for the caller:
 * - Close the old port before MATCH_READY or MATCH_START goes out, and before
 *   creating the next port. The GAME gate only works in that order.
 * - Subscribe to the session, onFailed above all, before creating the first
 *   port. Disposing a port inside a session callback makes the session skip the
 *   listener after it.
 * - A match can end without a BYE (`byePassed()` is false). The link stays up,
 *   so the friend cannot see that end: the caller must tell it, or hang up.
 */
export class MatchPort implements RealtimeSession {
  readonly clockSync: ClockSync;
  private readonly seed_: number;
  private closed_ = false;
  /** A MATCH_START has passed, so GAME frames now belong to this match. */
  private started = false;
  private sentPayload = false;
  private byePassed_ = false;
  private readonly reliableListeners: ReliableListener[] = [];
  private readonly subs: Unsubscribe[] = [];

  constructor(
    private readonly session: ProtocolSession,
    matchNo: number
  ) {
    this.clockSync = session.clockSync;
    this.seed_ = matchSeed(session.seed(), matchNo);
  }

  // --- the Room's side -----------------------------------------------------------

  /** The room hands over every reliable message that is not a lobby message. */
  deliver(bytes: Uint8Array, offset: number, length: number): void {
    if (this.closed_) return;
    if (length > 0) this.note(bytes[offset]!);
    for (const cb of this.reliableListeners) {
      cb(bytes, offset, length);
      // The listener may have ended the match.
      if (this.closed_) return;
    }
  }

  closed(): boolean {
    return this.closed_;
  }

  /** A BYE went out or came in, so both phones know that this match is over. */
  byePassed(): boolean {
    return this.byePassed_;
  }

  /** Close, and stop listening to the session. */
  dispose(): void {
    this.close();
    this.reliableListeners.length = 0;
    for (const off of this.subs.splice(0)) off();
  }

  // --- the match's side ----------------------------------------------------------

  /**
   * The session may still hold our last GAME payload: ACKs, PINGs and reliable
   * messages go first. It could then leave after the message that opens the next
   * match, get past the friend's gate and end that match as a bad message. So
   * put an empty one in its place.
   */
  close(): void {
    if (this.closed_) return;
    this.closed_ = true;
    if (this.sentPayload) this.session.setGamePayload(NO_PAYLOAD);
  }

  state(): SessionState {
    return this.closed_ ? 'closed' : this.session.state();
  }

  failure(): SessionFailure | null {
    return this.session.failure();
  }

  role(): Role | null {
    return this.session.role();
  }

  seed(): number {
    return this.seed_;
  }

  /** Never fires: the session was established before the port existed, and MatchLifecycle checks `state()`. */
  onEstablished(_cb: (role: Role, seed: number) => void): Unsubscribe {
    return () => {};
  }

  onReliable(cb: ReliableListener): Unsubscribe {
    this.reliableListeners.push(cb);
    return () => {
      const i = this.reliableListeners.indexOf(cb);
      if (i >= 0) this.reliableListeners.splice(i, 1);
    };
  }

  onFailed(cb: (f: SessionFailure) => void): Unsubscribe {
    return this.track(
      this.session.onFailed((f) => {
        if (!this.closed_) cb(f);
      })
    );
  }

  /** Until MATCH_START the frames may be the previous match's. Dropping them is safe: each repeats all unacknowledged inputs. */
  onGame(cb: GameListener): Unsubscribe {
    return this.track(
      this.session.onGame((bytes, offset, length, seq, tick) => {
        if (this.started && !this.closed_ && length > 0) cb(bytes, offset, length, seq, tick);
      })
    );
  }

  /** Once closed, the bytes are discarded: they would reach the next match. */
  setGamePayload(bytes: Uint8Array): Result<void, { readonly kind: 'too_large' }> {
    if (this.closed_) return OK_VOID;
    this.sentPayload = true;
    return this.session.setGamePayload(bytes);
  }

  sendReliable(bytes: Uint8Array): Result<number, SendError> {
    if (this.closed_) return E_CLOSED;
    const r = this.session.sendReliable(bytes);
    if (r.ok) this.note(bytes[0]!);
    return r;
  }

  pendingReliable(): number {
    return this.session.pendingReliable();
  }

  /** A match message of this type has passed, in either direction. */
  private note(type: number): void {
    if (type === MsgType.MATCH_START) this.started = true;
    else if (type === MsgType.BYE) this.byePassed_ = true;
  }

  private track(off: Unsubscribe): Unsubscribe {
    this.subs.push(off);
    return off;
  }
}
