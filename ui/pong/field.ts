import { FIXED_ONE } from '../../framework/fixed';
import type { PlayerIndex } from '../../framework/gameModule';
import { BALL_R, FIELD_H, FIELD_W, PADDLE_HALF, PADDLE_INSET, PADDLE_SPEED, PONG, type PongState } from '../../games/pong/pong';

/** Sizes in whole field units, for drawing. */
export const UNITS_W = FIELD_W / FIXED_ONE;
export const UNITS_H = FIELD_H / FIXED_ONE;
export const UNITS_BALL_R = BALL_R / FIXED_ONE;
export const UNITS_PADDLE_HALF = PADDLE_HALF / FIXED_ONE;
export const UNITS_PADDLE_INSET = PADDLE_INSET / FIXED_ONE;

/**
 * Fastest the other player's paddle is drawn moving, per tick: half as fast again
 * as it can really go. So normal play is drawn as it is, and a corrected guess
 * is caught up with in a few ticks instead of in one leap.
 */
export const DRAWN_PADDLE_SPEED = (1.5 * PADDLE_SPEED) / FIXED_ONE;

/** What one frame draws, in field units, the viewer's own paddle at the bottom. */
export type PongFrame = {
  ballX: number;
  ballY: number;
  /** Centres of the viewer's and the other player's paddle. */
  mine: number;
  theirs: number;
};

/**
 * Turn sim states into a frame, reusing `out`. `now` is the present; `remote`
 * a slightly older state for the other player's paddle, whose newest positions
 * are guesses (RealtimeController.remoteView).
 *
 * The guest's screen is the field turned by 180°, so both players are at the
 * bottom of their own phone.
 */
export function readFrame(now: Readonly<PongState>, remote: Readonly<PongState>, me: PlayerIndex, out: PongFrame): void {
  const host = me === 0;
  const x = (v: number) => (host ? v : FIELD_W - v) / FIXED_ONE;
  out.ballX = x(now[PONG.BALL_X]!);
  out.ballY = (host ? now[PONG.BALL_Y]! : FIELD_H - now[PONG.BALL_Y]!) / FIXED_ONE;
  out.mine = x(now[host ? PONG.PADDLE0 : PONG.PADDLE1]!);
  out.theirs = x(remote[host ? PONG.PADDLE1 : PONG.PADDLE0]!);
}

/** Where to draw a paddle last drawn at `drawn` that is really at `actual`, `ticks` ticks later. */
export function glide(drawn: number, actual: number, ticks: number): number {
  const reach = DRAWN_PADDLE_SPEED * ticks;
  return drawn + Math.max(-reach, Math.min(reach, actual - drawn));
}

/**
 * Where to draw the ball, as `glide` does for a paddle: `out` holds where it was
 * last drawn and gets where to draw it now, given its real place and speed (field
 * units per tick). At twice its speed, a correction of n ticks takes at most 2n
 * ticks to catch up with, so it is long exact again when it reaches the viewer.
 */
export function glideBall(out: PongFrame, x: number, y: number, speed: number, ticks: number): void {
  const dx = x - out.ballX;
  const dy = y - out.ballY;
  const away = Math.hypot(dx, dy);
  const reach = 2 * speed * ticks;
  const part = away <= reach ? 1 : reach / away;
  // Not `out + d * 1`: that can differ from the real place in the last digit.
  out.ballX = part === 1 ? x : out.ballX + dx * part;
  out.ballY = part === 1 ? y : out.ballY + dy * part;
}

/** A touch `px` pixels from the left of a field drawn `width` pixels wide → PongIntent.x. */
export function fingerToField(px: number, width: number, me: PlayerIndex): number {
  const x = (px * UNITS_W) / width;
  return me === 0 ? x : UNITS_W - x;
}

/** The largest field of the right shape that fits. */
export function fieldSize(maxWidth: number, maxHeight: number): { width: number; height: number } {
  const width = Math.min(maxWidth, (maxHeight * UNITS_W) / UNITS_H);
  return { width, height: (width * UNITS_H) / UNITS_W };
}

// One frame as one whole number, so it can cross threads through a single
// shared slot: no allocation per tick, and never half of one frame with half of
// the next. 13 + 14 + 13 + 13 = 53 bits, all a JS number holds exactly.
const X_STEPS = 8; // per field unit
const Y_STEPS = 16;
const X_SIZE = 8192;
const Y_SIZE = 16384;
/** The ball can be a little past either end line. */
const Y_SHIFT = 32;

/** In the shared slot before the first frame. */
export const NO_FRAME = -1;
/** In the shared slot while no finger is down. */
export const NO_FINGER = -1;

export function packFrame(f: PongFrame): number {
  const bx = slot(f.ballX * X_STEPS, X_SIZE);
  const by = slot((f.ballY + Y_SHIFT) * Y_STEPS, Y_SIZE);
  return ((bx * Y_SIZE + by) * X_SIZE + slot(f.mine * X_STEPS, X_SIZE)) * X_SIZE + slot(f.theirs * X_STEPS, X_SIZE);
}

export function unpackFrame(code: number, out: PongFrame): void {
  // Not bit operations: those stop at 32 bits.
  out.theirs = (code % X_SIZE) / X_STEPS;
  let rest = Math.floor(code / X_SIZE);
  out.mine = (rest % X_SIZE) / X_STEPS;
  rest = Math.floor(rest / X_SIZE);
  out.ballY = (rest % Y_SIZE) / Y_STEPS - Y_SHIFT;
  out.ballX = Math.floor(rest / Y_SIZE) / X_STEPS;
}

function slot(v: number, size: number): number {
  return Math.max(0, Math.min(size - 1, Math.round(v)));
}
