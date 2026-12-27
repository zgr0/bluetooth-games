/**
 * The contracts games implement: GameModule for turn-based games,
 * RealtimeGameModule for games that move on every tick. Either way a game is a
 * deterministic simulation plus a few pure accessors; it never sees the
 * network, the clock or the UI.
 *
 * Determinism (CLAUDE.md → Hard invariants), enforced by the determinism suite:
 * - integer / fixed-point math only, no floats;
 * - no Math.random — randomness is a xorshift32 state carried inside S
 *   (framework/sim/xorshift32.ts), seeded by `init(seed)`;
 * - no wall clock — the sim advances by tick number only;
 * - no order-dependent iteration over Object.keys / Set / Map.
 */

/** 0 = host, 1 = guest. */
export type PlayerIndex = 0 | 1;

/**
 * One tick's inputs, indexed by PlayerIndex. 0 means "no input". The
 * framework reuses one buffer for every tick, so a game must never keep a
 * reference to it.
 */
export type Inputs = Uint16Array;

export const PLAYER_COUNT = 2;

export type GameResult = { readonly kind: 'win'; readonly player: PlayerIndex } | { readonly kind: 'draw' };

/** What both kinds of game have in common. */
interface GameBase<S, I> {
  /** u8, sent in MATCH_START so both phones agree on what they are playing. */
  readonly id: number;
  /** u8. Bump on any rules change: peers on different rules refuse each other. */
  readonly version: number;
  readonly name: string;
  /** Upper bound of `serialize` output; the framework sizes its scratch buffer from it. */
  readonly maxStateBytes: number;

  isTerminal(state: Readonly<S>): boolean;

  /** Outcome of a terminal state, null while the round is still running. */
  result(state: Readonly<S>): GameResult | null;

  /**
   * Canonical bytes of the WHOLE state into `out`; returns bytes written.
   * Hashed per tick to detect desync, so a field left out here is a field
   * whose divergence goes unnoticed.
   */
  serialize(state: Readonly<S>, out: Uint8Array): number;

  /**
   * Map a UI intent (e.g. "tapped cell 4") to a u16 input code; 0 if the intent is not a valid input.
   *
   * Realtime games: encode what is HELD ("stick left, fire down"), not events
   * ("fired"). The code repeats every tick until it changes, and rollback guesses
   * the peer's next input as "same as the last one" — an event would be guessed
   * to happen again on every tick.
   */
  encodeInput(intent: I): number;
}

/** A turn-based game, run by MatchController. */
export interface GameModule<S, V, I> extends GameBase<S, I> {
  readonly realtime?: undefined;

  /** Initial state for a round. `seed` is never 0. */
  init(seed: number): S;

  /**
   * Advance one tick. Pure: must not mutate `state` or `inputs`.
   *
   * Returns the IDENTICAL object when the inputs change nothing (no input,
   * illegal move, terminal state). The framework relies on `next !== state`
   * to mean "this input was accepted", and it keeps idle ticks allocation-free.
   */
  step(state: Readonly<S>, inputs: Readonly<Inputs>, tick: number): S;

  /** Render hooks. Pure snapshots for the UI; never feed back into the sim. */
  readonly render: {
    view(state: Readonly<S>, viewer: PlayerIndex): V;
  };
}

/**
 * A realtime game, run by RealtimeController.
 *
 * Its state changes on every tick, so returning a new one from `step` would
 * allocate 60 times a second and more during a rollback. Instead the framework
 * creates a fixed set of states once and the game writes into them.
 *
 * There is no `render` hook for the same reason: the UI reads the state itself.
 */
export interface RealtimeGameModule<S, I> extends GameBase<S, I> {
  readonly realtime: true;

  /** A blank state to write into. The framework calls this before a round, never during one. */
  createState(): S;

  /** Write the initial state for a round into `out`. `seed` is never 0. */
  init(seed: number, out: S): void;

  /**
   * Advance one tick: read `state`, write the result into `out`.
   *
   * - `out` is never `state`, and `state` and `inputs` must not be modified:
   *   rollback goes back to old states.
   * - `out` still holds some older tick, so write EVERY field, also when nothing
   *   changed. A field left out desyncs the phones after the first rollback.
   * - Once terminal, `out` becomes a copy of `state`, whatever the inputs.
   * - Must not allocate.
   */
  step(state: Readonly<S>, inputs: Readonly<Inputs>, tick: number, out: S): void;
}

/** Erased form for registries and the framework, which never look inside S/V/I. */
export type AnyGameModule = GameModule<any, any, any> | RealtimeGameModule<any, any>;
