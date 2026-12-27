import type { ProtocolSession } from '../../protocol/session';
import { u32, u32Diff, unwrapTick } from '../../protocol/wrap';
import type { Clock, Unsubscribe } from '../../transport/Transport';
import type { PlayerIndex, RealtimeGameModule } from '../gameModule';
import { hashState } from '../sim/hash';
import { RollbackEngine } from '../sim/rollback';
import { InputPacketCodec, MAX_INPUTS } from './inputPacket';
import type { Phase } from './lobbyFsm';
import { MatchLifecycle, type LifecycleSession } from './matchLifecycle';

/** The slice of ProtocolSession the realtime loop uses. */
export type RealtimeSession = LifecycleSession & Pick<ProtocolSession, 'onGame' | 'setGamePayload' | 'clockSync'>;

/**
 * rollback: local input acts immediately; the peer's is guessed and corrected.
 * delay:    local input acts 3 ticks (50 ms) later; nothing is ever guessed.
 *
 * Same engine, two numbers. Each phone picks its own and the sims still agree,
 * but comparing how they FEEL needs both phones on the same one: my delay is
 * what spares the peer from waiting.
 */
export type RealtimeMode = 'rollback' | 'delay';

/** Input delay in `delay` mode, and in `rollback` mode while the link is too slow. */
export const DELAY_TICKS = 3;
/**
 * Updates between one-tick changes of the delay. All 3 at once would hold the
 * local player still for 3 ticks, or rush it through 3 ticks of input, which
 * looks like the game skipping. One at a time cannot be seen.
 */
const DELAY_RAMP = 6;
/** Most ticks simulated on a guess, hence the deepest possible rollback. */
export const MAX_PREDICTION = 8;

const MODES: Readonly<Record<RealtimeMode, { readonly maxPrediction: number; readonly delay: number }>> = {
  rollback: { maxPrediction: MAX_PREDICTION, delay: 0 },
  delay: { maxPrediction: 0, delay: DELAY_TICKS },
};

/** Lead time between announcing a round and its tick 0; covers a resend or two of MATCH_START. */
export const START_LEAD_MS = 1000;
/** Confirmed ticks between desync checks. Must exceed the largest confirmation lag between phones (~13). */
export const HASH_INTERVAL = 30;
/** Ticks over which the lead on the peer is measured before correcting it by one tick. */
const ALIGN_WINDOW = 32;
/** Stop asking for delay after this many ticks in a row with depth to spare for losing it. */
const CALM_TICKS = 300;
const CALM_DEPTH = MAX_PREDICTION - DELAY_TICKS - 1;
/** How far behind `view()` remote entities are drawn. 1 or 2. */
export const REMOTE_VIEW_DELAY = 2;

export type RealtimeSnapshot = {
  readonly phase: Phase;
  /** 0 = host, 1 = guest; null until roles are settled. */
  readonly me: PlayerIndex | null;
  /** Rounds won, by PlayerIndex. */
  readonly score: readonly [number, number];
};

/** One reused object; copy fields out to keep them. Counters are cumulative over the match. */
export type RealtimeStats = {
  /** Next tick to simulate in this round. */
  tick: number;
  /** Ticks of this round that can no longer change. */
  confirmed: number;
  rollbacks: number;
  /** Longest rollback, in ticks. */
  maxRollback: number;
  /** Ticks currently resting on a guess. */
  depth: number;
  /** Updates that could not simulate because the prediction limit was reached. */
  waits: number;
  /** Updates that did not simulate in order to let the peer catch up. */
  skips: number;
  /** Input delay in force, in ticks. */
  delay: number;
  /** Own inputs the peer has not acknowledged. */
  unacked: number;
};

/**
 * Runs a realtime game: both phones simulate every tick from the same two
 * input streams (docs/wire-format.md → Realtime inputs).
 *
 * No side is authoritative over the other's state here — there is nothing to
 * be authoritative about when both compute the same thing. The host still owns
 * rounds and rematches (MatchLifecycle), and results are read only from ticks
 * both players' real inputs have reached, so a guessed win never counts.
 *
 * Call `update(tick)` once per TickLoop tick, before `session.pump(tick)`, and
 * pump even if update throws. The sim may wait for the peer; the pump never does.
 */
export class RealtimeController<S, I> {
  private readonly life: MatchLifecycle;
  private readonly maxPrediction: number;
  private readonly baseDelay: number;
  private readonly packet = new InputPacketCodec();
  private readonly scratch: Uint8Array;
  private readonly offGame: Unsubscribe;
  private readonly listeners: ((s: RealtimeSnapshot) => void)[] = [];
  private snap: RealtimeSnapshot | null = null;

  /** Input held right now. Survives a round change: the finger is still down. */
  private held = 0;

  // --- per round ---
  private engine: RollbackEngine<S> | null = null;
  private startAt = 0;
  private started = false;
  /** Confirmed ticks already looked at for the end of the round and for hashing. */
  private scanned = 0;
  /** Our newest checkpoint; -1 before the first. */
  private hashTick = -1;
  private hash = 0;
  /** The peer's newest checkpoint and the newest one compared. */
  private peerHashTick = -1;
  private peerHash = 0;
  private comparedTick = -1;
  /** First of our ticks the peer lacks. */
  private peerNeeds = 0;
  /** Newest tick we know the peer reached; -1 until it is heard from. */
  private peerTick = -1;
  private peerAdvantage = 0;
  private leadSum = 0;
  private leadCount = 0;
  private wantsDelay = false;
  private peerWantsDelay = false;
  private calm = 0;
  /** Input delay in force; moves towards targetDelay() one tick per DELAY_RAMP updates. */
  private delay = 0;
  private rampWait = 0;

  /** Totals of finished rounds; the live engine's are added on read. */
  private pastRollbacks = 0;
  private pastWaits = 0;
  private pastMaxRollback = 0;
  private skips = 0;
  private readonly stats_: RealtimeStats = {
    tick: 0,
    confirmed: 0,
    rollbacks: 0,
    maxRollback: 0,
    depth: 0,
    waits: 0,
    skips: 0,
    delay: 0,
    unacked: 0,
  };

  constructor(
    private readonly session: RealtimeSession,
    private readonly module: RealtimeGameModule<S, I>,
    /** The clock the session runs on. */
    private readonly clock: Clock,
    cfg: { readonly mode: RealtimeMode }
  ) {
    this.maxPrediction = MODES[cfg.mode].maxPrediction;
    this.baseDelay = MODES[cfg.mode].delay;
    this.scratch = new Uint8Array(module.maxStateBytes);
    this.offGame = session.onGame((b, off, len) => this.onGame(b, off, len));
    this.life = new MatchLifecycle(session, module, {
      chooseStartAt: () => u32(this.clock.now() + START_LEAD_MS),
      beginRound: (seed, startAt) => this.beginRound(seed, startAt),
      // Turn-based messages have no meaning in a realtime round.
      onRoundMessage: () => this.life.endBadMessage(),
      roundTick: () => this.engine?.present() ?? 0,
      changed: () => this.changed(),
    });
  }

  // --- driving -----------------------------------------------------------------

  /** The local player's input from now on, until changed. Held state, not an event. */
  setInput(intent: I): void {
    this.held = this.module.encodeInput(intent);
  }

  /** Once per tick, before `session.pump(tick)`. */
  update(tick: number): void {
    this.life.update(tick);
    const e = this.engine;
    if (e === null) return;
    if (this.playing()) this.advance(e);
    // Also between rounds: the peer may still need our last inputs or acks to
    // finish the same round. This frame would be a keepalive otherwise.
    if (this.started && this.life.phase().kind !== 'ended') this.sendInputs(e);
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
    this.offGame();
    this.life.dispose();
  }

  // --- reading -----------------------------------------------------------------

  snapshot(): RealtimeSnapshot {
    this.snap ??= { phase: this.life.phase(), me: this.life.me(), score: this.life.score() };
    return this.snap;
  }

  /** Phase or score changed. NOT called per tick: read `view()` when drawing. */
  onChange(cb: (s: RealtimeSnapshot) => void): Unsubscribe {
    this.listeners.push(cb);
    return () => {
      const i = this.listeners.indexOf(cb);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  /**
   * The present: draw the local player and its own objects from this. Null
   * before the first round. This is the sim's own state, reused later: draw
   * from it at once, never keep or modify it.
   */
  view(): Readonly<S> | null {
    return this.viewBehind(0);
  }

  /**
   * REMOTE_VIEW_DELAY ticks ago: draw the remote player from this. Those ticks
   * have had time to be corrected, so most wrong guesses never reach the
   * screen. On a slow link corrections reach further back and still show.
   * Same rule as `view()`: do not keep it.
   */
  remoteView(): Readonly<S> | null {
    return this.viewBehind(REMOTE_VIEW_DELAY);
  }

  /**
   * The newest state that can no longer change: read scores from this. A point
   * in `view()` may rest on a guess and be taken back. Same rule: do not keep it.
   */
  confirmedView(): Readonly<S> | null {
    const e = this.engine;
    return e === null ? null : e.stateAt(e.confirmedTicks());
  }

  /** Seed of the current round. */
  roundSeed(): number {
    return this.life.roundSeed();
  }

  stats(): Readonly<RealtimeStats> {
    const s = this.stats_;
    const e = this.engine;
    s.tick = e?.present() ?? 0;
    s.confirmed = e?.confirmedTicks() ?? 0;
    s.rollbacks = this.pastRollbacks + (e?.stats.rollbacks ?? 0);
    s.maxRollback = Math.max(this.pastMaxRollback, e?.stats.maxRollback ?? 0);
    s.waits = this.pastWaits + (e?.stats.waits ?? 0);
    s.depth = e?.depth() ?? 0;
    s.skips = this.skips;
    s.delay = this.delay;
    s.unacked = e === null ? 0 : e.newestLocal() + 1 - this.peerNeeds;
    return s;
  }

  // --- each tick ---------------------------------------------------------------

  private advance(e: RollbackEngine<S>): void {
    if (!this.started && !this.startDue()) return;
    this.started = true;

    e.reconcile();
    this.scanConfirmed(e);
    if (!this.playing()) return;

    this.rampDelay();
    e.captureLocal(this.held, this.delay);
    if (this.shouldSkip(e)) {
      this.skips++;
      return;
    }
    if (!e.step()) {
      this.wantsDelay = true;
      this.calm = 0;
      return;
    }
    this.calm = e.depth() <= CALM_DEPTH ? this.calm + 1 : 0;
    if (this.calm >= CALM_TICKS) this.wantsDelay = false;
    // The step itself can confirm a tick, when the peer's input was here first.
    this.scanConfirmed(e);
  }

  private startDue(): boolean {
    const now = this.clock.now();
    if (this.life.me() === 0) return u32Diff(u32(now), this.startAt) >= 0;
    return this.session.clockSync.synced() && this.session.clockSync.tickAt(now, this.startAt) >= 0;
  }

  private targetDelay(): number {
    return this.wantsDelay || this.peerWantsDelay ? DELAY_TICKS : this.baseDelay;
  }

  private rampDelay(): void {
    if (this.rampWait > 0) this.rampWait--;
    const target = this.targetDelay();
    if (this.delay === target || this.rampWait > 0) return;
    this.delay += target > this.delay ? 1 : -1;
    this.rampWait = DELAY_RAMP;
  }

  /**
   * Is it time to let the peer catch up by one tick?
   *
   * Each phone measures "my tick − the newest tick I have seen from you". That
   * is the true lead plus latency. Latency is in both phones' numbers, so half
   * the difference is the lead alone. Phones get out of step through clock
   * drift, a blocked JS thread, or a late start; the one ahead gives way, one
   * tick per window, which nobody can see. Left alone, all rollback work would
   * pile up on the phone that is ahead.
   */
  private shouldSkip(e: RollbackEngine<S>): boolean {
    if (this.peerTick < 0) return false;
    this.leadSum += e.present() - this.peerTick - this.peerAdvantage;
    if (++this.leadCount < ALIGN_WINDOW) return false;
    const lead2 = this.leadSum; // window × 2 × lead
    this.leadSum = 0;
    this.leadCount = 0;
    return lead2 >= 2 * ALIGN_WINDOW;
  }

  /** Look at every newly confirmed tick once, in order: hash checkpoints and the end of the round. */
  private scanConfirmed(e: RollbackEngine<S>): void {
    const upTo = e.confirmedTicks();
    while (this.scanned < upTo) {
      const n = ++this.scanned;
      const s = e.stateAt(n);
      const over = this.module.isTerminal(s);
      if (over || n % HASH_INTERVAL === 0) {
        this.hashTick = n;
        this.hash = hashState(this.module, s, this.scratch);
      }
      if (n === this.peerHashTick && !this.compareHashes(e)) return;
      if (over) return this.life.finishRound(this.module.result(s)!);
    }
  }

  /**
   * Compare the peer's checkpoint with our state at that same tick, taken from
   * the engine rather than from our own checkpoints: if the round ended for the
   * peer at a tick where it did not end for us, only this notices.
   */
  private compareHashes(e: RollbackEngine<S>): boolean {
    this.comparedTick = this.peerHashTick;
    if (hashState(this.module, e.stateAt(this.peerHashTick), this.scratch) === this.peerHash) return true;
    this.life.endDesync(this.peerHashTick);
    return false;
  }

  // --- network -----------------------------------------------------------------

  private sendInputs(e: RollbackEngine<S>): void {
    const p = this.packet.out;
    p.round = this.life.round();
    p.wantsDelay = this.wantsDelay;
    p.simTick = e.present() & 0xffff;
    p.advantage = this.peerTick < 0 ? 0 : e.present() - this.peerTick;
    p.need = (e.lastRemote() + 1) & 0xffff;
    p.first = this.peerNeeds & 0xffff;
    p.count = Math.min(e.newestLocal() + 1 - this.peerNeeds, MAX_INPUTS);
    p.hasHash = this.hashTick >= 0;
    p.hashTick = p.hasHash ? this.hashTick & 0xffff : 0;
    p.hash = this.hash;
    for (let i = 0; i < p.count; i++) p.inputs[i] = e.localInput(this.peerNeeds + i);
    this.session.setGamePayload(this.packet.encode());
  }

  private onGame(bytes: Uint8Array, offset: number, length: number): void {
    const e = this.engine;
    if (e === null || this.life.phase().kind === 'ended') return;
    if (!this.packet.decode(bytes, offset, length)) return this.life.endBadMessage();
    const p = this.packet.in;
    if (p.round !== this.life.round()) return;

    const need = unwrapTick(p.need, this.peerNeeds);
    if (need > e.newestLocal() + 1) return this.life.endBadMessage();
    if (need > this.peerNeeds) this.peerNeeds = need;

    const first = unwrapTick(p.first, e.lastRemote() + 1);
    for (let i = 0; i < p.count; i++) {
      if (!e.receiveRemote(first + i, p.inputs[i]!)) return this.life.endBadMessage();
    }

    this.peerTick = Math.max(this.peerTick, unwrapTick(p.simTick, e.present()));
    this.peerAdvantage = p.advantage;
    this.peerWantsDelay = p.wantsDelay;

    if (!p.hasHash) return;
    const tick = unwrapTick(p.hashTick, e.present());
    if (tick <= this.comparedTick) return;
    this.peerHashTick = tick;
    this.peerHash = p.hash;
    // Not there yet: scanConfirmed compares when it is.
    if (tick <= this.scanned) this.compareHashes(e);
  }

  // --- internals ---------------------------------------------------------------

  private playing(): boolean {
    return this.life.phase().kind === 'playing';
  }

  private beginRound(seed: number, startAt: number): void {
    if (this.engine !== null) {
      this.pastRollbacks += this.engine.stats.rollbacks;
      this.pastWaits += this.engine.stats.waits;
      this.pastMaxRollback = Math.max(this.pastMaxRollback, this.engine.stats.maxRollback);
    }
    this.engine = new RollbackEngine(this.module, this.life.me()!, seed, this.maxPrediction);
    this.startAt = startAt;
    this.started = false;
    this.scanned = 0;
    this.hashTick = -1;
    this.hash = 0;
    this.peerHashTick = -1;
    this.peerHash = 0;
    this.comparedTick = -1;
    this.peerNeeds = 0;
    this.peerTick = -1;
    this.peerAdvantage = 0;
    this.leadSum = 0;
    this.leadCount = 0;
    this.wantsDelay = false;
    this.peerWantsDelay = false;
    this.calm = 0;
    this.delay = this.baseDelay;
    this.rampWait = 0;
  }

  private viewBehind(ticks: number): Readonly<S> | null {
    const e = this.engine;
    if (e === null) return null;
    // Once play stops nothing moves any more: both views settle on the last board.
    const at = this.playing() ? Math.max(0, e.present() - ticks) : e.present();
    return e.stateAt(at);
  }

  private changed(): void {
    this.snap = null;
    if (this.listeners.length === 0) return;
    const s = this.snapshot();
    for (const cb of this.listeners) cb(s);
  }
}
