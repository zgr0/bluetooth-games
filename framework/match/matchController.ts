import type { Unsubscribe } from '../../transport/Transport';
import { isPrivateGame, PLAYER_COUNT, type GameModule, type PlayerIndex, type PrivateGameModule, type QaState } from '../gameModule';
import { hashState } from '../sim/hash';
import { answerInput } from '../sim/privateGame';
import type { InputEvent } from '../sim/replay';
import type { Phase } from './lobbyFsm';
import { MatchLifecycle, type LifecycleSession } from './matchLifecycle';
import { MsgType, type DecodedMsg } from './messages';
import { SecretRound, type SecretStage } from './secretRound';

export { BYE_ACK_TIMEOUT_TICKS, PEER_BYE_LINGER_TICKS } from './matchLifecycle';
export { REVEAL_TIMEOUT_TICKS } from './secretRound';

/** The slice of ProtocolSession the turn loop uses. */
export type MatchSession = LifecycleSession;

/** Of a game with secrets, during a round and until the next one. The phase is `playing` in every stage. */
export type SecretSnapshot<P> = {
  readonly stage: SecretStage;
  /** Null until `commitSecret`. */
  readonly mine: Readonly<P> | null;
  readonly peerCommitted: boolean;
  /** Null until the friend's reveal. Not to be trusted if the round ended as `cheated`. */
  readonly theirs: Readonly<P> | null;
};

export type MatchSnapshot<V, P = unknown> = {
  readonly phase: Phase;
  /** 0 = host, 1 = guest; null until roles are settled. */
  readonly me: PlayerIndex | null;
  /** Rounds won, by PlayerIndex. */
  readonly score: readonly [number, number];
  /** Current board for `me`, the guest's pending prediction included. Null before the first round. */
  readonly view: V | null;
  /** Guest only: a move was sent and the host has not answered yet. */
  readonly awaitingHost: boolean;
  /** Null for a game without secrets, and without a round. */
  readonly secret: SecretSnapshot<P> | null;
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
 * A game with secrets (PrivateGameModule) has two more steps in every round:
 * `commitSecret` before the first move, and after the last one a reveal that both
 * phones check. Questions to our player are answered here, from the secret, so
 * the UI cannot get an answer wrong. SecretRound knows the rules of all that.
 *
 * Call `update(tick)` once per TickLoop tick, before `session.pump(tick)`,
 * and make sure the pump runs even if update throws (see TickLoopConfig).
 */
export class MatchController<S, V, I, P = unknown> {
  private readonly life: MatchLifecycle;
  private state: S | null = null;
  private predicted: S | null = null;
  /** The input behind `predicted`. */
  private sentInput = 0;
  private log: InputEvent[] = [];

  private roundStartTick = 0;
  /** Round tick of the last commit; -1 before the first of the round. */
  private lastCommitTick = -1;

  /** The same module, if it has secrets. */
  private readonly priv: PrivateGameModule<S & QaState, V, I, P> | null;
  private secrets: SecretRound<P> | null = null;

  private readonly inputs = new Uint16Array(PLAYER_COUNT);
  private readonly scratch: Uint8Array;
  private readonly listeners: ((s: MatchSnapshot<V, P>) => void)[] = [];
  private snap: MatchSnapshot<V, P> | null = null;

  constructor(
    private readonly session: MatchSession,
    private readonly module: GameModule<S, V, I>,
    /** Random u32s for the nonces; needed for a game with secrets. See RoomConfig.entropy. */
    private readonly entropy?: () => number
  ) {
    this.priv = isPrivateGame(module) ? module : null;
    if (this.priv !== null && entropy === undefined) throw new RangeError(`${module.name} has secrets, so it needs entropy`);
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
    this.passDeadline();
    if (this.secrets !== null) this.updateSecrets(this.secrets);
  }

  /**
   * Fix the local player's secret for this round. False if there is no round that
   * waits for one, or the rules forbid it. There is no way back: the friend has
   * the digest.
   */
  commitSecret(secret: Readonly<P>): boolean {
    if (this.life.phase().kind !== 'playing') return false;
    const digest = this.secrets?.commit(secret) ?? null;
    if (digest === null) return false;
    if (!this.life.send(this.life.codec.commitment(this.life.round(), digest))) return false;
    this.changed();
    return true;
  }

  /** Local player's move. False if it is not a legal move right now (nothing is sent). */
  submit(intent: I): boolean {
    const me = this.life.me();
    if (this.life.phase().kind !== 'playing' || this.state === null || me === null) return false;
    const input = this.module.encodeInput(intent);
    if (input === 0 || !this.movesAllowed()) return false;
    return me === 0 ? this.hostApply(0, input) : this.guestSend(input);
  }

  /** Guest: show a move at once and ask the host for it. */
  private guestSend(input: number): boolean {
    if (this.predicted !== null) return false; // one move in flight at a time
    const tick = this.roundTick();
    const s = this.idleStep(this.state!, tick);
    const next = this.stepWith(s, 1, input, tick);
    if (next === s) return false;
    if (!this.life.send(this.life.codec.moveReq(this.life.round(), input))) return false;
    this.predicted = next;
    this.sentInput = input;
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

  snapshot(): MatchSnapshot<V, P> {
    if (this.snap) return this.snap;
    const shown = this.predicted ?? this.state;
    const me = this.life.me();
    this.snap = {
      phase: this.life.phase(),
      me,
      score: this.life.score(),
      view: shown !== null && me !== null ? this.viewOf(shown, me) : null,
      awaitingHost: this.predicted !== null,
      secret: this.secrets && {
        stage: this.secrets.stage(),
        mine: this.secrets.mine(),
        peerCommitted: this.secrets.peerCommitted(),
        theirs: this.secrets.theirs(),
      },
    };
    return this.snap;
  }

  onChange(cb: (s: MatchSnapshot<V, P>) => void): Unsubscribe {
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

  /** Ticks since the round began on this phone. The other phone's count is a little ahead or behind. */
  roundTick(): number {
    return this.life.lastTick() - this.roundStartTick;
  }

  // --- internals ---------------------------------------------------------------

  private viewOf(s: S, me: PlayerIndex): V {
    if (this.priv === null) return this.module.render.view(s, me);
    return this.priv.render.view(s as S & QaState, me, this.secrets?.mine() ?? null);
  }

  /** Always, in a game without secrets. */
  private movesAllowed(): boolean {
    return this.secrets === null || this.secrets.stage() === 'play';
  }

  private stepWith(s: S, player: PlayerIndex, input: number, tick: number): S {
    this.inputs.fill(0);
    this.inputs[player] = input;
    return this.module.step(s, this.inputs, tick);
  }

  /** `s` at `tick` if nobody moves: the same object, unless a deadline of the game has passed. */
  private idleStep(s: S, tick: number): S {
    this.inputs.fill(0);
    return this.module.step(s, this.inputs, tick);
  }

  /**
   * Let time pass in the game. Each phone does this by its own clock and sends
   * nothing: the rules make a deadline part of the state, and give the same state
   * at any tick after it (GameModule.step). So a phone that is a little early or
   * late still agrees with the other one at the next COMMIT, where it counts.
   *
   * A guest's prediction stays as it is. The COMMIT that replaces it is on its way.
   */
  private passDeadline(): void {
    if (this.state === null || this.life.phase().kind !== 'playing') return;
    const next = this.idleStep(this.state, this.roundTick());
    if (next === this.state) return;
    this.state = next;
    this.changed();
  }

  private beginRound(seed: number): void {
    this.roundStartTick = this.life.lastTick();
    this.state = this.module.init(seed);
    this.predicted = null;
    this.log = [];
    this.lastCommitTick = -1;
    this.secrets = this.priv && new SecretRound(this.priv.secret, this.life.me()!, this.entropy!);
  }

  /** Host: try a move; commit and broadcast it if `step` accepts it. */
  private hostApply(player: PlayerIndex, input: number): boolean {
    // Commit ticks must strictly increase. Two moves can land within one tick
    // (the guest's MOVE_REQ arrives, then the local player taps before the
    // next update). Committed at the same tick, the log would replay them as
    // ONE simultaneous step — a different game. Push the second to the next tick.
    const t = this.roundTick();
    const tick = t > this.lastCommitTick ? t : this.lastCommitTick + 1;
    // `tick` can be one that `update` has not seen, and a deadline that passes there is not a move.
    const s = this.idleStep(this.state!, tick);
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
      if (this.secrets === null) this.life.finishRound(this.module.result(next)!);
      else this.sendReveal(this.secrets);
    } else {
      this.changed();
    }
  }

  /** Answer an open question to us. End the round if the friend will not reveal. */
  private updateSecrets(secrets: SecretRound<P>): void {
    if (this.life.phase().kind !== 'playing') return;
    if (secrets.overdue(this.session.pendingReliable() === 0)) {
      const peer: PlayerIndex = this.life.me() === 0 ? 1 : 0;
      this.life.finishRound({ kind: 'cheated', player: peer, reason: 'withheld' });
      return;
    }
    // The guest's own question may still be on its way: first that, then the answer.
    if (secrets.stage() !== 'play' || this.predicted !== null) return;
    const { pending, log } = this.state as S & QaState;
    const me = this.life.me()!;
    if (pending === null || pending.asker === me) return;
    const input = answerInput(secrets.answer(pending.question, log));
    if (me === 0) this.hostApply(0, input);
    else this.guestSend(input);
  }

  private sendReveal(secrets: SecretRound<P>): void {
    const { nonce, bytes } = secrets.reveal();
    if (this.life.send(this.life.codec.reveal(this.life.round(), nonce, bytes))) this.changed();
  }

  private onReveal(m: Readonly<DecodedMsg>): void {
    if (this.secrets?.stage() !== 'reveal') return this.life.endBadMessage();
    const s = this.state as S & QaState;
    this.life.finishRound(this.secrets.verdict({ nonce: m.nonce, bytes: m.secret }, s.log, this.module.result(s)!));
  }

  private onRoundMessage(m: Readonly<DecodedMsg>): void {
    const host = this.life.me() === 0;
    const current = this.life.phase().kind === 'playing' && m.round === this.life.round();

    switch (m.type) {
      case MsgType.MOVE_REQ:
        if (!host) return this.life.endBadMessage();
        if (!current) return; // stale round
        if (!this.movesAllowed()) {
          // Decided while it was on its way: dropped, as after any last move.
          return this.secrets!.stage() === 'reveal' ? undefined : this.life.endBadMessage();
        }
        if (!this.hostApply(1, m.input)) this.life.send(this.life.codec.moveNack(m.round));
        return;

      case MsgType.MOVE_NACK:
        if (host) return this.life.endBadMessage();
        if (!current || this.predicted === null) return;
        this.predicted = null;
        return this.changed();

      case MsgType.COMMITMENT:
        if (this.priv === null) return this.life.endBadMessage();
        if (!current) return;
        if (!this.secrets!.onCommitment(m.digest)) return this.life.endBadMessage();
        return this.changed();

      case MsgType.REVEAL:
        if (this.priv === null) return this.life.endBadMessage();
        if (!current) return; // too late: the round has ended without it
        return this.onReveal(m);

      default: {
        // COMMIT
        if (host) return this.life.endBadMessage();
        if (!current) return;
        if (m.tick <= this.lastCommitTick || !this.movesAllowed()) return this.life.endBadMessage();
        // With secrets, an answer can prove us a cheat, so the host must not make one up.
        if (this.secrets !== null && m.player === 1 && (this.predicted === null || m.input !== this.sentInput)) {
          return this.life.endBadMessage();
        }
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
    // The match is over or the link is gone: whatever was committed is void.
    // `secrets` first: on an established session the lifecycle calls this from its
    // constructor, before we have `life`.
    if (this.secrets !== null && this.life.phase().kind === 'ended') this.secrets = null;
    if (this.listeners.length === 0) return;
    const s = this.snapshot();
    for (const cb of this.listeners) cb(s);
  }
}
