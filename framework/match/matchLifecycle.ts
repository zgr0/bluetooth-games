import type { ProtocolSession, SessionFailure } from '../../protocol/session';
import type { Unsubscribe } from '../../transport/Transport';
import { roundWinner, type GameResult, type PlayerIndex } from '../gameModule';
import { seedForRound } from '../sim/seed';
import { INITIAL_PHASE, transition, type EndReason, type LobbyEvent, type Phase } from './lobbyFsm';
import { ByeReason, MessageCodec, MsgType, type ByeReasonId, type DecodedMsg } from './messages';

/** The slice of ProtocolSession the lifecycle uses. */
export type LifecycleSession = Pick<
  ProtocolSession,
  'onEstablished' | 'onReliable' | 'onFailed' | 'sendReliable' | 'pendingReliable' | 'close' | 'role' | 'seed' | 'state' | 'failure'
>;

/** After our BYE: hang up once it is ACKed, or after this many ticks regardless. */
export const BYE_ACK_TIMEOUT_TICKS = 30;
/** After the peer's BYE: keep pumping this long so our ACK for it goes out. */
export const PEER_BYE_LINGER_TICKS = 6;

/** What a controller plugs into the lifecycle: everything that happens INSIDE a round. */
export type RoundDriver = {
  /** Host only: when the round about to be announced should begin, on the host's clock (u32 ms). 0 if the game has no use for it. */
  chooseStartAt(): number;
  /** Set up round state. Runs before the phase becomes `playing`. */
  beginRound(seed: number, startAt: number): void;
  /** An in-match message the lifecycle does not own (`m` is reused; valid only during the call). */
  onRoundMessage(m: Readonly<DecodedMsg>): void;
  /** Tick within the current round, reported when the peer declares a desync. */
  roundTick(): number;
  /** Phase or score changed. */
  changed(): void;
};

/**
 * Everything around a round, shared by every kind of game: starting rounds,
 * score, rematch, graceful leave, desync/mismatch endings, hanging up. How a
 * round is played (turn by turn, or realtime with rollback) is the driver's
 * business.
 *
 * The host owns it: only the host starts rounds.
 */
export class MatchLifecycle {
  private phase_: Phase = INITIAL_PHASE;
  private me_: PlayerIndex | null = null;
  private baseSeed = 0;
  private round_ = 0;
  private readonly score_: [number, number] = [0, 0];
  /** The peer finished this round before us and already asked for a rematch. */
  private earlyRematch = false;

  private lastTick_ = 0;
  /** -1: no hang-up scheduled. */
  private hangupFrom = -1;
  private hangupMin = 0;
  private hangupMax = 0;
  private closed = false;

  readonly codec = new MessageCodec();
  private readonly subs: Unsubscribe[] = [];

  constructor(
    private readonly session: LifecycleSession,
    private readonly game: { readonly id: number; readonly version: number },
    private readonly driver: RoundDriver
  ) {
    this.subs.push(
      session.onEstablished(() => this.onEstablished()),
      session.onFailed((f) => this.onSessionFailed(f)),
      session.onReliable((b, off, len) => this.onMessage(b, off, len))
    );
    if (session.state() === 'established') this.onEstablished();
    const f = session.failure();
    if (f) this.onSessionFailed(f);
  }

  // --- driving -----------------------------------------------------------------

  /** Once per tick, before `session.pump(tick)`. */
  update(tick: number): void {
    this.lastTick_ = tick;
    if (this.phase_.kind === 'lobby' && this.me_ === 0) this.startRound(0);
    if (this.hangupFrom >= 0 && !this.closed) {
      const waited = tick - this.hangupFrom;
      if (waited >= this.hangupMin && (this.session.pendingReliable() === 0 || waited >= this.hangupMax)) {
        this.closed = true;
        this.session.close();
      }
    }
  }

  requestRematch(): boolean {
    const p = this.phase_;
    if (p.kind !== 'round_over' || p.localRematch) return false;
    if (!this.send(this.codec.rematchReq(p.round))) return false;
    this.go({ type: 'rematch_local' });
    if (this.me_ === 0) this.maybeStartRematch();
    return true;
  }

  /** Graceful leave: tell the peer, hang up once it has heard us. */
  leave(): void {
    if (this.phase_.kind === 'ended') return;
    this.endWithBye(ByeReason.LEAVE, { kind: 'left' });
  }

  /** The driver's round reached a terminal state. */
  finishRound(result: GameResult): void {
    const winner = roundWinner(result);
    if (winner !== null) this.score_[winner]++;
    this.go({ type: 'round_finished', result });
    if (this.earlyRematch) this.go({ type: 'rematch_peer' });
  }

  /** Our sim and the peer's disagree: tell the peer and end. */
  endDesync(tick: number): void {
    this.endWithBye(ByeReason.DESYNC, { kind: 'desync', tick });
  }

  /** The peer sent something that makes no sense: end without a BYE. */
  endBadMessage(): void {
    this.endWith({ kind: 'bad_message' });
  }

  /** Send a reliable message; a refusal ends the match. */
  send(bytes: Uint8Array): boolean {
    const r = this.session.sendReliable(bytes);
    if (r.ok) return true;
    // not_established: the session is failing and onFailed will end the match.
    if (r.error.kind !== 'not_established') this.endWith({ kind: 'send_failed' });
    return false;
  }

  /** Stop listening to the session (does not hang up). */
  dispose(): void {
    for (const off of this.subs.splice(0)) off();
  }

  // --- reading -----------------------------------------------------------------

  phase(): Phase {
    return this.phase_;
  }

  /** 0 = host, 1 = guest; null until roles are settled. */
  me(): PlayerIndex | null {
    return this.me_;
  }

  /** Current round, u8 (wraps). */
  round(): number {
    return this.round_;
  }

  /** Rounds won, by PlayerIndex. A copy. */
  score(): readonly [number, number] {
    return [this.score_[0], this.score_[1]];
  }

  /** Seed of the current round. */
  roundSeed(): number {
    return seedForRound(this.baseSeed, this.round_);
  }

  /** Last tick passed to `update`. */
  lastTick(): number {
    return this.lastTick_;
  }

  // --- internals ---------------------------------------------------------------

  private onEstablished(): void {
    const role = this.session.role();
    if (role === null || this.phase_.kind !== 'connecting') return;
    this.me_ = role === 'host' ? 0 : 1;
    this.baseSeed = this.session.seed();
    this.go({ type: 'established' });
  }

  private onSessionFailed(f: SessionFailure): void {
    // After our own BYE or the peer's, the link going down is expected.
    this.closed = true;
    this.go({ type: 'end', reason: { kind: 'session', failure: f } });
  }

  /** Host: begin round `r`. */
  private startRound(r: number): void {
    const seed = seedForRound(this.baseSeed, r);
    const startAt = this.driver.chooseStartAt();
    if (!this.send(this.codec.matchStart(this.game.id, this.game.version, r & 0xff, seed, startAt))) return;
    this.beginRound(r, seed, startAt);
  }

  private beginRound(r: number, seed: number, startAt: number): void {
    this.round_ = r & 0xff;
    this.earlyRematch = false;
    this.driver.beginRound(seed, startAt);
    this.go({ type: 'round_started', round: this.round_ });
  }

  private maybeStartRematch(): void {
    const p = this.phase_;
    if (p.kind === 'round_over' && p.localRematch && p.peerRematch) this.startRound((p.round + 1) & 0xff);
  }

  private onMessage(bytes: Uint8Array, offset: number, length: number): void {
    if (this.phase_.kind === 'ended') return;
    if (!this.codec.decode(bytes, offset, length)) return this.endBadMessage();
    const m = this.codec.msg;
    const host = this.me_ === 0;
    const p = this.phase_;

    switch (m.type) {
      case MsgType.BYE:
        return this.onBye(m.reason);

      case MsgType.MATCH_START: {
        if (host) return this.endBadMessage();
        const expected = p.kind === 'lobby' ? 0 : p.kind === 'round_over' ? (p.round + 1) & 0xff : -1;
        if (m.round !== expected) return this.endBadMessage();
        if (m.gameId !== this.game.id || m.gameVersion !== this.game.version) {
          return this.endWithBye(ByeReason.GAME_MISMATCH, { kind: 'game_mismatch' });
        }
        if (m.seed !== seedForRound(this.baseSeed, m.round)) return this.endDesync(0);
        return this.beginRound(m.round, m.seed, m.startAt);
      }

      case MsgType.REMATCH_REQ:
        if (p.kind === 'playing' && m.round === p.round) {
          // Realtime phones confirm the last tick at different moments. This
          // message is ACKed and never resent, so dropping it would leave
          // the peer waiting for a rematch that can no longer start.
          this.earlyRematch = true;
          return;
        }
        if (p.kind !== 'round_over' || m.round !== p.round) return; // stale
        this.go({ type: 'rematch_peer' });
        if (host) this.maybeStartRematch();
        return;

      default:
        return this.driver.onRoundMessage(m);
    }
  }

  private onBye(reason: ByeReasonId): void {
    const r: EndReason =
      reason === ByeReason.GAME_MISMATCH
        ? { kind: 'game_mismatch' }
        : reason === ByeReason.DESYNC
          ? { kind: 'desync', tick: this.driver.roundTick() }
          : { kind: 'peer_left' };
    this.go({ type: 'end', reason: r });
    this.scheduleHangup(PEER_BYE_LINGER_TICKS, PEER_BYE_LINGER_TICKS);
  }

  private endWithBye(reason: ByeReasonId, end: EndReason): void {
    // Not via send(): a BYE the channel refuses must not replace the real
    // reason (desync, mismatch) with send_failed. Without it we just hang up.
    const sent = this.session.sendReliable(this.codec.bye(reason)).ok;
    this.go({ type: 'end', reason: end });
    if (sent) {
      this.scheduleHangup(0, BYE_ACK_TIMEOUT_TICKS);
    } else {
      this.closed = true;
      this.session.close();
    }
  }

  /** End without a BYE (the peer misbehaved): hang up now. */
  private endWith(reason: EndReason): void {
    this.go({ type: 'end', reason });
    this.closed = true;
    this.session.close();
  }

  private scheduleHangup(minTicks: number, maxTicks: number): void {
    if (this.hangupFrom >= 0) return;
    this.hangupFrom = this.lastTick_;
    this.hangupMin = minTicks;
    this.hangupMax = maxTicks;
  }

  private go(e: LobbyEvent): void {
    const next = transition(this.phase_, e);
    if (next === this.phase_) return;
    this.phase_ = next;
    this.driver.changed();
  }
}
