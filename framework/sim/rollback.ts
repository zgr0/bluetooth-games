import { PLAYER_COUNT, type PlayerIndex, type RealtimeGameModule } from '../gameModule';

/** Ring size, a power of two. Must cover the oldest tick a rollback can reach plus INPUT_WINDOW ahead. */
const RING = 64;
const AT = RING - 1;

/** Remote inputs may arrive at most this many ticks ahead of us; also the largest maxPrediction. */
export const INPUT_WINDOW = 32;

const NONE_WRONG = Number.MAX_SAFE_INTEGER;

export type RollbackStats = {
  /** Corrections made: one per `reconcile` that had to re-simulate. Cumulative. */
  rollbacks: number;
  /** Ticks re-simulated by the latest correction, and by the longest one. */
  lastRollback: number;
  maxRollback: number;
  /** Times `step` refused because of maxPrediction. */
  waits: number;
};

/**
 * One side of a two-player realtime round, GGPO style. Pure simulation: no
 * network, no clock.
 *
 * `present` ticks have been simulated. Ticks whose remote input has not
 * arrived were simulated with a guess — the last input that did arrive, since
 * players hold a direction far longer than a tick. When the real input turns
 * out different, `reconcile` restores the state before that tick and
 * simulates forward again.
 *
 * Two numbers cover every mode, through the same code:
 *   - maxPrediction: guessed ticks allowed at once. 0 = never guess (lockstep).
 *   - delay (per `captureLocal` call): how far ahead a local press is scheduled.
 *
 * Call order each frame: `receiveRemote`*, `reconcile`, `captureLocal`, `step`.
 *
 * All states are created up front and reused in a ring, so nothing is allocated
 * after construction. A state read with `stateAt` is overwritten RING ticks
 * later: use it at once or copy it.
 */
export class RollbackEngine<S> {
  /** states[t & AT] = state BEFORE tick t, i.e. after t ticks. */
  private readonly states: S[];
  private readonly local = new Uint16Array(RING);
  private readonly remote = new Uint16Array(RING);
  /** Remote input each tick was last simulated with, real or guessed. */
  private readonly used = new Uint16Array(RING);
  private readonly inputs = new Uint16Array(PLAYER_COUNT);
  private readonly remotePlayer: PlayerIndex;

  private present_ = 0;
  private newestLocal_ = -1;
  private lastRemote_ = -1;
  /** Earliest simulated tick known to have used a wrong guess. */
  private firstWrong = NONE_WRONG;

  readonly stats: RollbackStats = { rollbacks: 0, lastRollback: 0, maxRollback: 0, waits: 0 };

  constructor(
    private readonly module: Pick<RealtimeGameModule<S, unknown>, 'createState' | 'init' | 'step'>,
    private readonly localPlayer: PlayerIndex,
    seed: number,
    private readonly maxPrediction: number
  ) {
    if (!Number.isInteger(maxPrediction) || maxPrediction < 0 || maxPrediction > INPUT_WINDOW) {
      throw new RangeError(`maxPrediction must be an integer in 0..${INPUT_WINDOW}`);
    }
    this.remotePlayer = (1 - localPlayer) as PlayerIndex;
    this.states = Array.from({ length: RING }, () => module.createState());
    module.init(seed, this.states[0]!);
  }

  // --- each frame, in this order -------------------------------------------------

  /**
   * The peer's real input for `tick`. Ticks must arrive in order; one already
   * known is ignored. False if it leaves a gap or is too far ahead to store —
   * a peer following the protocol does neither.
   */
  receiveRemote(tick: number, input: number): boolean {
    if (tick <= this.lastRemote_) return true;
    if (tick !== this.lastRemote_ + 1 || tick - this.present_ >= INPUT_WINDOW) return false;
    this.remote[tick & AT] = input;
    this.lastRemote_ = tick;
    if (tick < this.present_ && tick < this.firstWrong && this.used[tick & AT] !== this.remote[tick & AT]) this.firstWrong = tick;
    return true;
  }

  /** Re-simulate from the earliest wrong guess, if any. At most one pass however many guesses were wrong. */
  reconcile(): void {
    const from = this.firstWrong;
    if (from === NONE_WRONG) return;
    this.firstWrong = NONE_WRONG;
    for (let t = from; t < this.present_; t++) this.simulate(t);
    const n = this.present_ - from;
    this.stats.rollbacks++;
    this.stats.lastRollback = n;
    if (n > this.stats.maxRollback) this.stats.maxRollback = n;
  }

  /**
   * Schedule the input held right now, `delay` ticks ahead. A scheduled input
   * is final — the peer may already have it — so raising the delay fills the
   * new gap with the held input, and lowering it schedules nothing until the
   * present catches up.
   */
  captureLocal(held: number, delay: number): void {
    const upTo = this.present_ + delay;
    while (this.newestLocal_ < upTo) this.local[++this.newestLocal_ & AT] = held;
  }

  /** Simulate one tick; false (nothing happens) if that would guess too far ahead. */
  step(): boolean {
    if (this.present_ - this.lastRemote_ > this.maxPrediction) {
      this.stats.waits++;
      return false;
    }
    this.simulate(this.present_);
    this.present_++;
    return true;
  }

  // --- reading -------------------------------------------------------------------

  /** Ticks simulated so far; also the number of the next tick. */
  present(): number {
    return this.present_;
  }

  /** Simulated ticks that rest on a guess. */
  depth(): number {
    return Math.max(0, this.present_ - 1 - this.lastRemote_);
  }

  /** Ticks simulated with both real inputs: these can never change again. */
  confirmedTicks(): number {
    return Math.min(this.present_, this.lastRemote_ + 1, this.firstWrong);
  }

  /** Newest tick with a scheduled local input. */
  newestLocal(): number {
    return this.newestLocal_;
  }

  /** Newest tick whose remote input arrived; -1 before the first. */
  lastRemote(): number {
    return this.lastRemote_;
  }

  /** Scheduled local input for a recent tick. */
  localInput(tick: number): number {
    return this.local[tick & AT]!;
  }

  /** State after `ticks` ticks, for a recent `ticks` ≤ present. */
  stateAt(ticks: number): Readonly<S> {
    return this.states[ticks & AT]!;
  }

  private simulate(t: number): void {
    const r = this.lastRemote_ < 0 ? 0 : this.remote[Math.min(t, this.lastRemote_) & AT]!;
    this.used[t & AT] = r;
    this.inputs[this.localPlayer] = this.local[t & AT]!;
    this.inputs[this.remotePlayer] = r;
    this.module.step(this.states[t & AT]!, this.inputs, t, this.states[(t + 1) & AT]!);
  }
}
