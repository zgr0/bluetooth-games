import type { PlayerIndex } from '../../../framework/gameModule';
import { FNV_OFFSET, FNV_PRIME } from '../../../framework/sim/hash';
import { replay, type InputEvent } from '../../../framework/sim/replay';
import { pongBot } from '../bot';
import { BALL_R, FIELD_H, FIELD_W, MAX_BALL_SPEED, pong, PONG, type PongState } from '../pong';

const MAX_TICKS = 60 * 60 * 10;

/** [seed, matchHash]. The same numbers must come out of every JS engine. */
export const GOLDEN: readonly (readonly [number, number])[] = [
  [1, 2099797789],
  [2, 1827950644],
  [3, 11436351],
];

/** Two bots play a whole round with no network. The log is what they pressed. */
export function botMatch(seed: number): { log: InputEvent[]; ticks: number; final: PongState; hits: number; inBounds: boolean } {
  const bots = [pongBot(seed, 0), pongBot(seed + 1000, 1)] as const;
  const inputs = new Uint16Array(2);
  const log: InputEvent[] = [];
  let s = pong.createState();
  let next = pong.createState();
  pong.init(seed, s);
  let t = 0;
  let hits = 0;
  let inBounds = true;
  for (; t < MAX_TICKS && !pong.isTerminal(s); t++) {
    for (const player of [0, 1] as PlayerIndex[]) {
      inputs[player] = pong.encodeInput(bots[player](s));
      if (inputs[player] !== 0) log.push({ tick: t, player, input: inputs[player] });
    }
    pong.step(s, inputs, t, next);
    if (next[PONG.SERVE_IN] === 0 && s[PONG.VY]! > 0 !== next[PONG.VY]! > 0) hits++;
    [s, next] = [next, s];
    const x = s[PONG.BALL_X]!;
    const y = s[PONG.BALL_Y]!;
    if (x < BALL_R || x > FIELD_W - BALL_R || Math.abs(y - (FIELD_H >> 1)) > (FIELD_H >> 1) + BALL_R + MAX_BALL_SPEED) inBounds = false;
  }
  return { log, ticks: t, final: s, hits, inBounds };
}

/** One number for a whole match: covers the state after every tick, not just the last. */
export function matchHash(seed: number, m: { log: InputEvent[]; ticks: number }): number {
  let all = FNV_OFFSET;
  replay(pong, seed, m.log, m.ticks, (_, h) => (all = Math.imul(all ^ h, FNV_PRIME)));
  return all >>> 0;
}
