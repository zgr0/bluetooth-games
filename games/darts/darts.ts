import type { GameModule, GameResult, Inputs, PlayerIndex } from '../../framework/gameModule';
import { putU16, putU32 } from '../../framework/match/bytes';
import { xorshift32 } from '../../framework/sim/xorshift32';
import { encodeLanding, landingPoint, scoreAt, type Hit, type Point } from './board';
import { applyDart, START_SCORE } from './rules501';

/**
 * Darts, 501 with a double to finish. The players throw one dart each, in turn.
 *
 * Aiming happens on the thrower's phone alone (aim.ts). What goes over the wire is
 * where the dart landed, as the input code. From that, both phones work out the
 * score (board.ts, rules501.ts) and the flight (flight.ts).
 *
 * So a modified app could always hit. That is accepted, as in Card Match.
 *
 * There is no waiting in the rules, not even for the flight: the turn passes with
 * the dart, and the friend may throw on the next tick.
 */

export const DARTS_ID = 6;

export type DartsState = {
  readonly over: boolean;
  /** Who throws next; the winner once it is over. */
  readonly turn: PlayerIndex;
  /** Left to score, by PlayerIndex. */
  readonly remaining: readonly [number, number];
  /** Landing code of the last dart of each, 0 before the first. They stay in the board until the next one. */
  readonly landed: readonly [number, number];
  /** The latest dart did not count. */
  readonly bust: boolean;
  /** Darts of both together. */
  readonly thrown: number;
  /** xorshift32 state. Moves with every dart: it is where the crosshair starts. */
  readonly rng: number;
};

/** Q16.16 mm on the board, as board.ts has them. */
export type DartsIntent = Point;

export type DartSeen = {
  /** For `flightAt` and `landingPoint`. */
  readonly landing: number;
  readonly hit: Hit;
};

export type DartsView = {
  readonly isMyTurn: boolean;
  readonly remaining: number;
  readonly friendRemaining: number;
  /** The last dart of each, null before the first. */
  readonly mine: DartSeen | null;
  readonly theirs: DartSeen | null;
  /** Whose is the latest. */
  readonly last: '' | 'mine' | 'theirs';
  readonly bust: boolean;
  /** Goes up by one with every dart, also when it lands where the last one did. */
  readonly thrown: number;
  /** For `crosshairAt`. */
  readonly aimSeed: number;
};

const STATE_BYTES = 19;

function init(seed: number): DartsState {
  const rng = xorshift32(seed);
  return { over: false, turn: (rng & 1) as PlayerIndex, remaining: [START_SCORE, START_SCORE], landed: [0, 0], bust: false, thrown: 0, rng };
}

/** Input code: where the dart landed (encodeLanding). */
function step(s: Readonly<DartsState>, inputs: Readonly<Inputs>): DartsState {
  if (s.over) return s;
  const landing = inputs[s.turn]!;
  // First, because this runs on every tick on which nobody throws.
  if (landing === 0) return s;
  const point = landingPoint(landing);
  if (point === null) return s;

  const { outcome, remaining } = applyDart(s.remaining[s.turn], scoreAt(point.x, point.y));
  const host = s.turn === 0;
  const over = outcome === 'win';
  return {
    over,
    turn: over ? s.turn : host ? 1 : 0,
    remaining: host ? [remaining, s.remaining[1]] : [s.remaining[0], remaining],
    landed: host ? [landing, s.landed[1]] : [s.landed[0], landing],
    bust: outcome === 'bust',
    thrown: s.thrown + 1,
    rng: xorshift32(s.rng),
  };
}

function result(s: Readonly<DartsState>): GameResult | null {
  return s.over ? { kind: 'win', player: s.turn } : null;
}

function serialize(s: Readonly<DartsState>, out: Uint8Array): number {
  out[0] = s.over ? 1 : 0;
  out[1] = s.turn;
  out[2] = s.bust ? 1 : 0;
  putU16(out, 3, s.remaining[0]);
  putU16(out, 5, s.remaining[1]);
  putU16(out, 7, s.landed[0]);
  putU16(out, 9, s.landed[1]);
  putU32(out, 11, s.thrown);
  putU32(out, 15, s.rng);
  return STATE_BYTES;
}

function seen(landing: number): DartSeen | null {
  const p = landingPoint(landing);
  return p && { landing, hit: scoreAt(p.x, p.y) };
}

function view(s: Readonly<DartsState>, viewer: PlayerIndex): DartsView {
  const friend = viewer === 0 ? 1 : 0;
  // The turn stays with whoever has won.
  const mineIsLast = s.over === (s.turn === viewer);
  return {
    isMyTurn: !s.over && s.turn === viewer,
    remaining: s.remaining[viewer],
    friendRemaining: s.remaining[friend],
    mine: seen(s.landed[viewer]),
    theirs: seen(s.landed[friend]),
    last: s.thrown === 0 ? '' : mineIsLast ? 'mine' : 'theirs',
    bust: s.bust,
    thrown: s.thrown,
    aimSeed: s.rng,
  };
}

export const darts: GameModule<DartsState, DartsView, DartsIntent> = {
  id: DARTS_ID,
  version: 1,
  name: 'Darts 501',
  maxStateBytes: STATE_BYTES,
  init,
  step,
  isTerminal: (s) => s.over,
  result,
  serialize,
  encodeInput: ({ x, y }) => encodeLanding(x, y),
  render: { view },
};
