import { fixed, mulFixed } from '../../framework/fixed';
import type { GameResult, Inputs, PlayerIndex, RealtimeGameModule } from '../../framework/gameModule';
import { putU32 } from '../../framework/match/bytes';
import { rngInt, xorshift32 } from '../../framework/sim/xorshift32';

/**
 * Pong. The field is upright: the host defends the bottom (large y), the guest
 * the top. Every screen shows its own player at the bottom, so the guest's
 * phone draws the field turned by 180° and turns touches back.
 *
 * Lengths are Q16.16 field units, speeds are units per tick.
 */

export const PONG_ID = 2;

export const FIELD_W = fixed(512);
export const FIELD_H = fixed(896);
export const BALL_R = fixed(10);
/** Half the paddle's width. */
export const PADDLE_HALF = fixed(48);
/** From each end of the field to the face of its paddle. */
export const PADDLE_INSET = fixed(48);
/** Crosses the field in 0.4 s. A limit, so a wrong guess about the peer is never off by much. */
export const PADDLE_SPEED = fixed(20);

export const SERVE_SPEED = fixed(6);
/** Added on every hit. */
const SPEED_UP = fixed(1, 2);
export const MAX_BALL_SPEED = fixed(14);
/** Sideways speed per unit off the paddle's centre: 7 at the very edge. */
const SPIN = fixed(7, 58);
/** Largest sideways speed of a serve. */
const SERVE_SPREAD = fixed(3);
/** Pause before every serve: 1 s. */
export const SERVE_TICKS = 60;
export const WIN_SCORE = 7;

/** Where the ball's centre is when it touches a paddle's face. */
const PLANE0 = FIELD_H - PADDLE_INSET - BALL_R;
const PLANE1 = PADDLE_INSET + BALL_R;
/** Ball and paddle touch up to this distance between their centres. */
const REACH = PADDLE_HALF + BALL_R;

/** Index of each field in the state. */
export const PONG = {
  BALL_X: 0,
  BALL_Y: 1,
  VX: 2,
  /** Positive: toward the host. */
  VY: 3,
  /** Centre of the host's and the guest's paddle. */
  PADDLE0: 4,
  PADDLE1: 5,
  SCORE0: 6,
  SCORE1: 7,
  /** Ticks until the ball is served; 0 while it is in play. */
  SERVE_IN: 8,
  /** xorshift32 state. */
  RNG: 9,
} as const;
const FIELDS = 10;

/** One flat Int32Array: writing a number into it never allocates, and copying it is one call. */
export type PongState = Int32Array;

/** Where the finger is, in field units across (0..512); null when it is not touching. */
export type PongIntent = { readonly x: number | null };

/** Largest input code: 1 + the finest step across the field. */
const MAX_INPUT = 0xffff;

function movePaddle(x: number, input: number): number {
  if (input === 0) return x;
  // 1/128 of a unit per step, so << 9 makes it Q16.16.
  const target = Math.max(PADDLE_HALF, Math.min(FIELD_W - PADDLE_HALF, (input - 1) << 9));
  return x + Math.max(-PADDLE_SPEED, Math.min(PADDLE_SPEED, target - x));
}

function serve(out: PongState, toward: PlayerIndex): void {
  const rng = xorshift32(out[PONG.RNG]!);
  out[PONG.RNG] = rng;
  out[PONG.BALL_X] = FIELD_W >> 1;
  out[PONG.BALL_Y] = FIELD_H >> 1;
  out[PONG.VX] = rngInt(rng, 2 * SERVE_SPREAD + 1) - SERVE_SPREAD;
  out[PONG.VY] = toward === 0 ? SERVE_SPEED : -SERVE_SPEED;
  out[PONG.SERVE_IN] = SERVE_TICKS;
}

function init(seed: number, out: PongState): void {
  out.fill(0);
  out[PONG.PADDLE0] = FIELD_W >> 1;
  out[PONG.PADDLE1] = FIELD_W >> 1;
  const rng = xorshift32(seed);
  out[PONG.RNG] = rng;
  serve(out, (rng & 1) as PlayerIndex);
}

const isTerminal = (s: Readonly<PongState>): boolean => s[PONG.SCORE0]! >= WIN_SCORE || s[PONG.SCORE1]! >= WIN_SCORE;

function step(s: Readonly<PongState>, inputs: Readonly<Inputs>, _tick: number, out: PongState): void {
  out.set(s);
  if (isTerminal(s)) return;

  const paddle0 = movePaddle(s[PONG.PADDLE0]!, inputs[0]!);
  const paddle1 = movePaddle(s[PONG.PADDLE1]!, inputs[1]!);
  out[PONG.PADDLE0] = paddle0;
  out[PONG.PADDLE1] = paddle1;

  if (s[PONG.SERVE_IN]! > 0) {
    out[PONG.SERVE_IN] = s[PONG.SERVE_IN]! - 1;
    return;
  }

  let vx = s[PONG.VX]!;
  let vy = s[PONG.VY]!;
  const fromY = s[PONG.BALL_Y]!;
  let x = s[PONG.BALL_X]! + vx;
  let y = fromY + vy;

  if (x < BALL_R) {
    x = 2 * BALL_R - x;
    vx = 0 - vx;
  } else if (x > FIELD_W - BALL_R) {
    x = 2 * (FIELD_W - BALL_R) - x;
    vx = 0 - vx;
  }

  // Compare where the ball was with where it is: a fast ball can jump over the
  // paddle's face within one tick, but it cannot cross it unnoticed.
  if (fromY < PLANE0 && y >= PLANE0 && Math.abs(x - paddle0) <= REACH) {
    y = 2 * PLANE0 - y;
    vx = mulFixed(x - paddle0, SPIN);
    vy = 0 - Math.min(vy + SPEED_UP, MAX_BALL_SPEED);
  } else if (fromY > PLANE1 && y <= PLANE1 && Math.abs(x - paddle1) <= REACH) {
    y = 2 * PLANE1 - y;
    vx = mulFixed(x - paddle1, SPIN);
    vy = Math.min(SPEED_UP - vy, MAX_BALL_SPEED);
  }

  out[PONG.BALL_X] = x;
  out[PONG.BALL_Y] = y;
  out[PONG.VX] = vx;
  out[PONG.VY] = vy;

  // Out of the field behind a paddle. The scorer receives the next serve, so
  // whoever just missed gets a moment to breathe.
  if (y > FIELD_H + BALL_R) {
    out[PONG.SCORE1] = s[PONG.SCORE1]! + 1;
    serve(out, 1);
  } else if (y < -BALL_R) {
    out[PONG.SCORE0] = s[PONG.SCORE0]! + 1;
    serve(out, 0);
  }
}

const HOST_WINS: GameResult = { kind: 'win', player: 0 };
const GUEST_WINS: GameResult = { kind: 'win', player: 1 };

function result(s: Readonly<PongState>): GameResult | null {
  if (!isTerminal(s)) return null;
  return s[PONG.SCORE0]! > s[PONG.SCORE1]! ? HOST_WINS : GUEST_WINS;
}

function serialize(s: Readonly<PongState>, out: Uint8Array): number {
  // Field by field, big-endian: viewing the array's own bytes would depend on the CPU.
  for (let i = 0; i < FIELDS; i++) putU32(out, 4 * i, s[i]!);
  return 4 * FIELDS;
}

function encodeInput(intent: PongIntent): number {
  const x = intent.x;
  if (x === null || Number.isNaN(x)) return 0;
  return 1 + Math.max(0, Math.min(MAX_INPUT - 1, Math.floor(x * 128)));
}

export const pong: RealtimeGameModule<PongState, PongIntent> = {
  realtime: true,
  id: PONG_ID,
  version: 1,
  name: 'Pong',
  maxStateBytes: 4 * FIELDS,
  createState: () => new Int32Array(FIELDS),
  init,
  step,
  isTerminal,
  result,
  serialize,
  encodeInput,
};
