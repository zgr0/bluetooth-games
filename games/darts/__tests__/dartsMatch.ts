import { fixed } from '../../../framework/fixed';
import type { PlayerIndex } from '../../../framework/gameModule';
import type { InputEvent } from '../../../framework/sim/replay';
import { xorshift32 } from '../../../framework/sim/xorshift32';
import { dartsBot } from '../bot';
import { darts } from '../darts';

/** Landing points in 1/100 mm. */
export const SPOT = {
  bull: [0, 0], s20: [0, -13500], t20: [0, -10340], d20: [0, -16600], s1: [4172, -12839], d1: [5130, -15788], s19: [-4172, 12839], t19: [-3195, 9834], miss: [0, 18900],
} as const;
export type Spot = keyof typeof SPOT;

/** The rules alone, without phones. Every input is written down. */
export function dartsMatch(seed: number) {
  const log: InputEvent[] = [];
  const inputs = new Uint16Array(2);
  let state = darts.init(seed);
  /** The tick that comes next. */
  let tick = 0;
  /** One tick with a raw input. False if nothing came of it. */
  const put = (player: PlayerIndex, input: number) => {
    inputs.fill(0);
    inputs[player] = input;
    log.push({ tick, player, input });
    const next = darts.step(state, inputs, tick++);
    const changed = next !== state;
    state = next;
    return changed;
  };
  const hit = (player: PlayerIndex, spot: Spot) => put(player, darts.encodeInput({ x: fixed(SPOT[spot][0], 100), y: fixed(SPOT[spot][1], 100) }));
  return {
    log,
    put,
    hit,
    /** Whoever's turn it is throws these, one after the other: the two take turns. */
    throws: (...spots: Spot[]) => spots.every((s) => hit(state.turn, s)),
    wait: (ticks: number) => {
      tick += ticks;
    },
    state: () => state,
    tick: () => tick,
    view: (p: PlayerIndex) => darts.render.view(state, p),
  };
}

/**
 * A round between two bots. With `noise`, both also send what the rules must
 * ignore: out of turn, and codes for places that do not exist.
 */
export function botRound(seed: number, noise: boolean) {
  const m = dartsMatch(seed);
  const bots = [dartsBot(seed), dartsBot(seed + 5000)];
  let r = seed;
  let ignored = 0;
  let busts = 0;
  while (!darts.isTerminal(m.state())) {
    r = xorshift32(r);
    m.wait((r >>> 5) % 4);
    const { turn } = m.state();
    if (noise && r % 3 === 0) {
      const other: PlayerIndex = turn === 0 ? 1 : 0;
      // Anything from the friend, and from the player on turn a place off the grid.
      if (!((r >>> 9) & 1 ? m.put(other, r >>> 16) : m.put(turn, 65026 + ((r >>> 16) % 510)))) ignored++;
      continue;
    }
    m.put(turn, darts.encodeInput(bots[turn]!(m.view(turn))));
    if (m.state().bust) busts++;
  }
  return { log: m.log, ticks: m.tick() + 5, state: m.state(), ignored, busts };
}
