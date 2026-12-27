import type { Unsubscribe } from '../../transport/Transport';
import { PLAYER_COUNT, type GameModule, type PlayerIndex } from '../gameModule';
import { hashState } from '../sim/hash';
import type { InputEvent } from '../sim/replay';
import type { Phase } from './lobbyFsm';
import { MatchLifecycle, type LifecycleSession } from './matchLifecycle';
import { MsgType, type DecodedMsg } from './messages';

export { BYE_ACK_TIMEOUT_TICKS, PEER_BYE_LINGER_TICKS } from './matchLifecycle';

/** The slice of ProtocolSession the turn loop uses. */
export type MatchSession = LifecycleSession;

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
 * Lifecycle (rounds, rematch, leave, link loss) lives in MatchLifecycle, not
 * in the game: the game only ever sees init/step.
 *
 * Call `update(tick)` once per TickLoop tick, before `session.pump(tick)`,
 * and make sure the pump runs even if update throws (see TickLoopConfig).
 */
export class MatchController<S, V, I> {
  private readonly life: MatchLifecycle;
  private state: S | null = null;
  private predicted: S | null = null;
  private log: InputEvent[] = [];

  private roundStartTick = 0;
  /** Round tick of the last commit; -1 before the first of the round. */
  private lastCommitTick = -1;

  private readonly inputs = new Uint16Array(PLAYER_COUNT);
  private readonly scratch: Uint8Array;
  private readonly listeners: ((s: MatchSnapshot<V>) => void)[] = [];
  private snap: MatchSnapshot<V> | null = null;

  constructor(
    session: MatchSession,
    private readonly module: GameModule<S, V, I>
  ) {
    this.scratch = new Uint8Array(module.maxStateBytes);
    this.life = new MatchLifecycle(session, module, {
      chooseStartAt: () => 0,
      beginRound: (seed) => this.beginRound(seed),
      onRoundMessage: (m) => this.onRoundMessage(m),
      roundTick: () => this.roundTick(),
      changed: () => this.changed(),
    });
  }

  // --- driving -----------------------------------------------------------------

  /** Once per tick, before `session.pump(tick)`. */
  update(tick: number): void {
    this.life.update(tick);
  }

  /** Local player's move. False if it is not a legal move right now (nothing is sent). */
  submit(intent: I): boolean {
    const me = this.life.me();
    if (this.life.phase().kind !== 'playing' || this.state === null || me === null) return false;
    const input = this.module.encodeInput(intent);
    if (input === 0) return false;
    if (me === 0) return this.hostApply(0, input);

    if (this.predicted !== null) return false; // one move in flight at a time
    const next = this.stepWith(this.state, 1, input, this.roundTick());
    if (next === this.state) return false;
    if (!this.life.send(this.life.codec.moveReq(this.life.round(), input))) return false;
    this.predicted = next;
    this.changed();
    return true;
  }

  requestRematch(): boolean {
    return this.life.requestRematch();
  }

  /** Graceful leave: tell the peer, hang up once it has heard us. */
  leave(): void {
    this.life.leave();
  }

  /** Stop listening to the session (does not hang up). */
  dispose(): void {
    this.life.dispose();
  }

  // --- reading -----------------------------------------------------------------

  snapshot(): MatchSnapshot<V> {
    if (this.snap) return this.snap;
    const shown = this.predicted ?? this.state;
    const me = this.life.me();
    this.snap = {
      phase: this.life.phase(),
      me,
      score: this.life.score(),
      view: shown !== null && me !== null ? this.module.render.view(shown, me) : null,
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
    return this.life.roundSeed();
  }

  /** Committed inputs of the current round, replayable with framework/sim/replay. */
  commitLog(): readonly InputEvent[] {
    return this.log;
  }

  // --- internals ---------------------------------------------------------------

  private roundTick(): number {
    return this.life.lastTick() - this.roundStartTick;
  }

  private stepWith(s: S, player: PlayerIndex, input: number, tick: number): S {
    this.inputs.fill(0);
    this.inputs[player] = input;
    return this.module.step(s, this.inputs, tick);
  }

  private beginRound(seed: number): void {
    this.roundStartTick = this.life.lastTick();
    this.state = this.module.init(seed);
    this.predicted = null;
    this.log = [];
    this.lastCommitTick = -1;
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
    if (!this.life.send(this.life.codec.commit(this.life.round(), tick, player, input, hash))) return false;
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
      this.life.finishRound(this.module.result(next)!);
    } else {
      this.changed();
    }
  }

  private onRoundMessage(m: Readonly<DecodedMsg>): void {
    const host = this.life.me() === 0;
    const current = this.life.phase().kind === 'playing' && m.round === this.life.round();

    switch (m.type) {
      case MsgType.MOVE_REQ:
        if (!host) return this.life.endBadMessage();
        if (!current) return; // stale round
        if (!this.hostApply(1, m.input)) this.life.send(this.life.codec.moveNack(m.round));
        return;

      case MsgType.MOVE_NACK:
        if (host) return this.life.endBadMessage();
        if (!current || this.predicted === null) return;
        this.predicted = null;
        return this.changed();

      default: {
        // COMMIT
        if (host) return this.life.endBadMessage();
        if (!current) return;
        if (m.tick <= this.lastCommitTick) return this.life.endBadMessage();
        const s = this.state!;
        const next = this.stepWith(s, m.player, m.input, m.tick);
        // The host accepted this input; if our step() ignores it or lands on a
        // different state, the two sims have diverged. Stop here, at the move.
        if (next === s || hashState(this.module, next, this.scratch) !== m.hash) return this.life.endDesync(m.tick);
        if (m.player === 1) this.predicted = null;
        return this.commit(next, m.tick, m.player, m.input);
      }
    }
  }

  private changed(): void {
    this.snap = null;
    if (this.listeners.length === 0) return;
    const s = this.snapshot();
    for (const cb of this.listeners) cb(s);
  }
}
