import type { PlayerIndex } from '../../framework/gameModule';
import { rngInt, xorshift32 } from '../../framework/sim/xorshift32';
import { PONG, type PongIntent, type PongState } from './pong';

/** Furthest the bot aims off the ball, in field units. Beyond 58 it misses. */
const MAX_ERROR = 80;
const CENTRE = 256;

/**
 * A beatable opponent: follows the ball while it approaches, aiming off by a
 * random amount that changes a few times per second. Otherwise it drifts back
 * to the centre or, like a person, lifts its finger. It is a player, not part
 * of the sim: it only produces inputs. Returns one reused object.
 */
export function pongBot(seed: number, me: PlayerIndex): (s: Readonly<PongState> | null) => PongIntent {
  const intent: { x: number | null } = { x: null };
  let rng = seed;
  let error = 0;
  let hold = 0;
  return (s) => {
    if (s === null) {
      intent.x = null;
      return intent;
    }
    if (hold-- <= 0) {
      rng = xorshift32(rng);
      error = rngInt(rng, 2 * MAX_ERROR + 1) - MAX_ERROR;
      hold = 10 + ((rng >>> 16) & 31);
    }
    const approaching = me === 0 ? s[PONG.VY]! > 0 : s[PONG.VY]! < 0;
    if (approaching) intent.x = (s[PONG.BALL_X]! >> 16) + error;
    else intent.x = (rng >>> 8) & 1 ? null : CENTRE + error;
    return intent;
  };
}
