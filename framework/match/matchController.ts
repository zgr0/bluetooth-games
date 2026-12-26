import type { ProtocolSession, SessionFailure } from '../../protocol/session';
import type { Unsubscribe } from '../../transport/Transport';
import { PLAYER_COUNT, type GameModule, type PlayerIndex } from '../gameModule';
import { hashState } from '../sim/hash';
import type { InputEvent } from '../sim/replay';
import { seedForRound } from '../sim/seed';
import { INITIAL_PHASE, transition, type EndReason, type LobbyEvent, type Phase } from './lobbyFsm';
import { ByeReason, MessageCodec, MsgType, type ByeReasonId } from './messages';

/** The slice of ProtocolSession the turn loop uses. */
export type MatchSession = Pick<
  ProtocolSession,
  'onEstablished' | 'onReliable' | 'onFailed' | 'sendReliable' | 'pendingReliable' | 'close' | 'role' | 'seed' | 'state' | 'failure'
>;

/** After our BYE: hang up once it is ACKed, or after this many ticks regardless. */
export const BYE_ACK_TIMEOUT_TICKS = 30;
/** After the peer's BYE: keep pumping this long so our ACK for it goes out. */
export const PEER_BYE_LINGER_TICKS = 6;

export type MatchSnapshot<V> = {
  readonly phase: Phase;
  /** 0 = host, 1 = guest; null until roles are settled. */
  readonly me: PlayerIndex | null;
  /** Rounds won, by PlayerIndex. */
  readonly score: readonly [number, number];
  /** Current board for `me`, the guest's pending prediction included. Null before the first round. */
  readonly view: V | null;
  /** Guest only: a move was sent and the host has not answered yet. */
  readonly awaitingHost: boolean;
};

/**
 * The turn loop: drives a GameModule's `step()` from the protocol layer.
 *
 * Host-authoritative over the reliable channel (docs/wire-format.md →
 * Framework messages):
 *   - the host steps every move first — its own, and the guest's MOVE_REQ —
 *     and broadcasts COMMIT(tick, player, input, hashAfter), or MOVE_NACK;
 *   - the guest predicts its own move for display, then applies every COMMIT
 *     at the commit's tick and checks the state hash. A mismatch is a desync
 *     and ends the match on the spot, at the move that caused it.
 *
 * Lifecycle (rematch, leave, link loss) lives here, not in the game: the
 * game only ever sees init/step.
 *
 * Call `update(tick)` once per TickLoop tick, before `session.pump(tick)`,
 * and make sure the pump runs even if update throws (see TickLoopConfig).
 */
export class MatchController<S, V, I> {
  private phase: Phase = INITIAL_PHASE;
  private me: PlayerIndex | null = null;
  private baseSeed = 0;
  private round = 0;
  private state: S | null = null;
  private predicted: S | null = null;
  private readonly score: [number, number] = [0, 0];
  private log: InputEvent[] = [];

  private lastTick = 0;
  private roundStartTick = 0;
  /** Round tick of the last commit; -1 before the first of the round. */
  private lastCommitTick = -1;
  /** -1: no hang-up scheduled. */
  private hangupFrom = -1;
  private hangupMin = 0;
  private hangupMax = 0;
  private closed = false;

  private readonly inputs = new Uint16Array(PLAYER_COUNT);
  private readonly scratch: Uint8Array;
  private readonly codec = new MessageCodec();
  private readonly subs: Unsubscribe[] = [];
  private readonly listeners: ((s: MatchSnapshot<V>) => void)[] = [];
  private snap: MatchSnapshot<V> | null = null;

  constructor(
    private readonly session: MatchSession,
    private readonly module: GameModule<S, V, I>
  ) {
    this.scratch = new Uint8Array(module.maxStateBytes);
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
    this.lastTick = tick;
    if (this.phase.kind === 'lobby' && this.me === 0) this.startRound(0);
    if (this.hangupFrom >= 0 && !this.closed) {
      const waited = tick - this.hangupFrom;
      if (waited >= this.hangupMin && (this.session.pendingReliable() === 0 || waited >= this.hangupMax)) {
        this.closed = true;
        this.session.close();
      }
    }
  }

  /** Local player's move. False if it is not a legal move right now (nothing is sent). */
  submit(intent: I): boolean {
    if (this.phase.kind !== 'playing' || this.state === null || this.me === null) return false;
    const input = this.module.encodeInput(intent);
    if (input === 0) return false;
    if (this.me === 0) return this.hostApply(0, input);

    if (this.predicted !== null) return false; // one move in flight at a time
    const next = this.stepWith(this.state, 1, input, this.roundTick());
    if (next === this.state) return false;
    if (!this.send(this.codec.moveReq(this.round, input))) return false;
    this.predicted = next;
    this.changed();
    return true;
  }

  requestRematch(): boolean {
    const p = this.phase;
    if (p.kind !== 'round_over' || p.localRematch) return false;
    if (!this.send(this.codec.rematchReq(p.round))) return false;
    this.go({ type: 'rematch_local' });
    if (this.me === 0) this.maybeStartRematch();
    return true;
  }

  /** Graceful leave: tell the peer, hang up once it has heard us. */
  leave(): void {
    if (this.phase.kind === 'ended') return;
    this.endWithBye(ByeReason.LEAVE, { kind: 'left' });
  }

  /** Stop listening to the session (does not hang up). */
  dispose(): void {
    for (const off of this.subs.splice(0)) off();
  }

  // --- reading -----------------------------------------------------------------

  snapshot(): MatchSnapshot<V> {
    if (this.snap) return this.snap;
    const shown = this.predicted ?? this.state;
    this.snap = {
      phase: this.phase,
      me: this.me,
      score: [this.score[0], this.score[1]],
      view: shown !== null && this.me !== null ? this.module.render.view(shown, this.me) : null,
      awaitingHost: this.predicted !== null,
    };
    return this.snap;
  }

  onChange(cb: (s: MatchSnapshot<V>) => void): Unsubscribe {
    this.listeners.push(cb);
    return () => {
      const i = this.listeners.indexOf(cb);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  /** Authoritative state of the current round (never the guest's prediction). */
  current(): Readonly<S> | null {
    return this.state;
  }

  stateHash(): number {
    return this.state === null ? 0 : hashState(this.module, this.state, this.scratch);
  }

  /** Seed of the current round. */
  roundSeed(): number {
    return seedForRound(this.baseSeed, this.round);
  }

  /** Committed inputs of the current round, replayable with framework/sim/replay. */
  commitLog(): readonly InputEvent[] {
    return this.log;
  }

  // --- internals ---------------------------------------------------------------

  private roundTick(): number {
    return this.lastTick - this.roundStartTick;
  }

  private stepWith(s: S, player: PlayerIndex, input: number, tick: number): S {
    this.inputs.fill(0);
    this.inputs[player] = input;
    return this.module.step(s, this.inputs, tick);
  }

  private onEstablished(): void {
    const role = this.session.role();
    if (role === null || this.phase.kind !== 'connecting') return;
    this.me = role === 'host' ? 0 : 1;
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
    if (!this.send(this.codec.matchStart(this.module.id, this.module.version, r & 0xff, seed))) return;
    this.beginRound(r, seed);
  }

  private beginRound(r: number, seed: number): void {
    this.round = r & 0xff;
    this.roundStartTick = this.lastTick;
    this.state = this.module.init(seed);
    this.predicted = null;
    this.log = [];
    this.lastCommitTick = -1;
    this.go({ type: 'round_started', round: this.round });
  }

  private maybeStartRematch(): void {
    const p = this.phase;
    if (p.kind === 'round_over' && p.localRematch && p.peerRematch) this.startRound((p.round + 1) & 0xff);
  }

  /** Host: try a move; commit and broadcast it if `step` accepts it. */
  private hostApply(player: PlayerIndex, input: number): boolean {
    const s = this.state!;
    // Commit ticks must strictly increase. Two moves can land within one tick
    // (the guest's MOVE_REQ arrives, then the local player taps before the
    // next update). Committed at the same tick, the log would replay them as
    // ONE simultaneous step — a different game. Push the second to the next tick.
    const t = this.roundTick();
    const tick = t > this.lastCommitTick ? t : this.lastCommitTick + 1;
    const next = this.stepWith(s, player, input, tick);
    if (next === s) return false;
    const hash = hashState(this.module, next, this.scratch);
    if (!this.send(this.codec.commit(this.round, tick, player, input, hash))) return false;
    this.commit(next, tick, player, input);
    return true;
  }

  private commit(next: S, tick: number, player: PlayerIndex, input: number): void {
    this.state = next;
    this.lastCommitTick = tick;
    this.log.push({ tick, player, input });
    if (this.module.isTerminal(next)) {
      // A guest move still in flight lost the race to the round's last
      // commit; the host drops it (round over), so no answer will come.
      this.predicted = null;
      const result = this.module.result(next)!;
      if (result.kind === 'win') this.score[result.player]++;
      this.go({ type: 'round_finished', result });
    } else {
      this.changed();
    }
  }

  private onMessage(bytes: Uint8Array, offset: number, length: number): void {
    if (this.phase.kind === 'ended') return;
    const c = this.codec;
    if (!c.decode(bytes, offset, length)) return this.endWith({ kind: 'bad_message' });
    const m = c.msg;
    const host = this.me === 0;
    const p = this.phase;

    switch (m.type) {
      case MsgType.BYE:
        return this.onBye(m.reason);

      case MsgType.MATCH_START: {
        if (host) return this.endWith({ kind: 'bad_message' });
        const expected = p.kind === 'lobby' ? 0 : p.kind === 'round_over' ? (p.round + 1) & 0xff : -1;
        if (m.round !== expected) return this.endWith({ kind: 'bad_message' });
        if (m.gameId !== this.module.id || m.gameVersion !== this.module.version) {
          return this.endWithBye(ByeReason.GAME_MISMATCH, { kind: 'game_mismatch' });
        }
        if (m.seed !== seedForRound(this.baseSeed, m.round)) {
          return this.endWithBye(ByeReason.DESYNC, { kind: 'desync', tick: 0 });
        }
        return this.beginRound(m.round, m.seed);
      }

      case MsgType.REMATCH_REQ:
        if (p.kind !== 'round_over' || m.round !== p.round) return; // stale
        this.go({ type: 'rematch_peer' });
        if (host) this.maybeStartRematch();
        return;

      case MsgType.MOVE_REQ:
        if (!host) return this.endWith({ kind: 'bad_message' });
        if (p.kind !== 'playing' || m.round !== this.round) return; // stale round
        if (!this.hostApply(1, m.input)) this.send(c.moveNack(m.round));
        return;

      case MsgType.MOVE_NACK:
        if (host) return this.endWith({ kind: 'bad_message' });
        if (p.kind !== 'playing' || m.round !== this.round || this.predicted === null) return;
        this.predicted = null;
        return this.changed();

      default: {
        // COMMIT
        if (host) return this.endWith({ kind: 'bad_message' });
        if (p.kind !== 'playing' || m.round !== this.round) return;
        if (m.tick <= this.lastCommitTick) return this.endWith({ kind: 'bad_message' });
        const s = this.state!;
        const next = this.stepWith(s, m.player, m.input, m.tick);
        // The host accepted this input; if our step() ignores it or lands on a
        // different state, the two sims have diverged. Stop here, at the move.
        if (next === s || hashState(this.module, next, this.scratch) !== m.hash) {
          return this.endWithBye(ByeReason.DESYNC, { kind: 'desync', tick: m.tick });
        }
        if (m.player === 1) this.predicted = null;
        return this.commit(next, m.tick, m.player, m.input);
      }
    }
  }

  private onBye(reason: ByeReasonId): void {
    const r: EndReason =
      reason === ByeReason.GAME_MISMATCH
        ? { kind: 'game_mismatch' }
        : reason === ByeReason.DESYNC
          ? { kind: 'desync', tick: this.roundTick() }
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
    this.hangupFrom = this.lastTick;
    this.hangupMin = minTicks;
    this.hangupMax = maxTicks;
  }

  private send(bytes: Uint8Array): boolean {
    const r = this.session.sendReliable(bytes);
    if (r.ok) return true;
    // not_established: the session is failing and onFailed will end the match.
    if (r.error.kind !== 'not_established') this.endWith({ kind: 'send_failed' });
    return false;
  }

  private go(e: LobbyEvent): void {
    const next = transition(this.phase, e);
    if (next === this.phase) return;
    this.phase = next;
    this.changed();
  }

  private changed(): void {
    this.snap = null;
    if (this.listeners.length === 0) return;
    const s = this.snapshot();
    for (const cb of this.listeners) cb(s);
  }
}
