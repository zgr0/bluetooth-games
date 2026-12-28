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

/** What the reveal of a private round proved. See PrivateGameModule. */
export type CheatReason =
  /** The revealed secret is not the one committed to. */
  | 'commitment'
  /** It is, but the rules do not allow such a secret, or it cannot be read. */
  | 'illegal'
  /** An answer given during the round does not fit the secret. */
  | 'answer'
  /** No reveal came, although the link was fine. */
  | 'withheld';

/** `cheated` comes only from the framework, never from a game's own `result()`. */
export type GameResult =
  | { readonly kind: 'win'; readonly player: PlayerIndex }
  | { readonly kind: 'draw' }
  | { readonly kind: 'cheated'; readonly player: PlayerIndex | 'both'; readonly reason: CheatReason };

/** Who gets the point: the winner, or whoever was cheated. Null if nobody does. */
export function roundWinner(r: GameResult): PlayerIndex | null {
  if (r.kind === 'win') return r.player;
  if (r.kind === 'cheated' && r.player !== 'both') return r.player === 0 ? 1 : 0;
  return null;
}

/** What both kinds of game have in common. */
interface GameBase<S, I> {
  /** 1..255, sent in MATCH_START so both phones agree on what they are playing. In the lobby messages 0 means no game. */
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
   *
   * One exception: a deadline, that is a tick kept in the state, at which
   * something happens without a move (e.g. two cards turn back). MatchController
   * calls `step` without input on every tick for it. Nothing is sent when a
   * deadline passes, and the phones get there at different moments, so:
   * - `tick` may jump. The deadline has passed at any tick >= the stored one, and
   *   the state after it must not depend on which tick that was.
   * - With an input at such a tick, the deadline passes first:
   *   step(s, inputs, t) equals step(step(s, none, t), inputs, t).
   * - It must not end the round. Only a move can.
   */
  step(state: Readonly<S>, inputs: Readonly<Inputs>, tick: number): S;

  /** Render hooks. Pure snapshots for the UI; never feed back into the sim. */
  readonly render: {
    view(state: Readonly<S>, viewer: PlayerIndex): V;
  };
}

/** One question and its answer. Never changes once it is in the log. */
export type QaEntry = {
  /** Round tick of the answer. */
  readonly tick: number;
  readonly asker: PlayerIndex;
  /** 1..0x7fff */
  readonly question: number;
  /** 0..0x7fff */
  readonly answer: number;
};

/** The part of a private game's shared state that the framework reads. */
export type QaState = {
  /** Asked and not answered yet. Nothing else can happen until it is. */
  readonly pending: { readonly asker: PlayerIndex; readonly question: number } | null;
  /** Every answer so far, oldest first. */
  readonly log: readonly QaEntry[];
};

/** Largest encoded secret: with its nonce it must fit one RELIABLE message. */
export const MAX_SECRET_BYTES = 73;

/**
 * What the framework must know about a player's secret (P). All pure, and none
 * may throw: at the reveal they are run on whatever the friend has sent.
 */
export interface SecretRules<P> {
  /** Upper bound of `encode` output, 1..MAX_SECRET_BYTES. */
  readonly maxBytes: number;

  /** Whether the rules allow this secret, e.g. a fleet without overlaps. */
  isLegal(secret: Readonly<P>): boolean;

  /** Canonical bytes into `out`; returns bytes written, at least 1. These are what the commitment covers. */
  encode(secret: Readonly<P>, out: Uint8Array): number;

  /** Null if no `encode` could have written this. Must not keep `bytes`. */
  decode(bytes: Uint8Array): P | null;

  /**
   * The true answer (0..0x7fff) to `question`. `prior` are the questions this
   * secret's owner has answered before, for answers like "hit and sunk".
   * Runs during the round, and again at the reveal to check every answer.
   */
  answer(secret: Readonly<P>, question: number, prior: readonly QaEntry[]): number;
}

/**
 * A turn-based game in which each player holds a secret. Build it with
 * `privateGame` (framework/sim/privateGame.ts), which does the bookkeeping.
 *
 * S is what both phones know, and is simulated and hashed as in any other game.
 * The secret is not in it: `step` and `serialize` never get to see one, so no game
 * can leak it through them. It leaves the phone once, after the round is decided.
 *
 *   commit:  each phone sends SHA-256(secret bytes ‖ nonce)
 *   play:    a player asks, the friend's phone answers by itself
 *   reveal:  both send secret and nonce, and each checks the other's commitment
 *            and answers. What does not fit ends the round as `cheated`.
 */
export interface PrivateGameModule<S extends QaState, V, I, P> extends GameModule<S, V, I> {
  readonly secret: SecretRules<P>;

  readonly render: {
    /** `own` is the viewer's secret, null until it is committed. */
    view(state: Readonly<S>, viewer: PlayerIndex, own?: Readonly<P> | null): V;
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

/** Whether this game has secrets. The registry has erased what kind. */
export function isPrivateGame(m: AnyGameModule): m is PrivateGameModule<any, any, any, any> {
  return 'secret' in m;
}
