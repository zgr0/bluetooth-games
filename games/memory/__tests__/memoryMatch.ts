import type { GameModule, PlayerIndex } from '../../../framework/gameModule';
import type { InputEvent } from '../../../framework/sim/replay';
import type { MemoryIntent, MemoryState, MemoryView } from '../memory';

/** The rules alone, without phones: every tick is stepped, and every input written down. */
export function memoryMatch(game: GameModule<MemoryState, MemoryView, MemoryIntent>, seed: number) {
  const log: InputEvent[] = [];
  const inputs = new Uint16Array(2);
  let state = game.init(seed);
  /** The tick that comes next. */
  let tick = 0;
  const step = () => {
    const next = game.step(state, inputs, tick++);
    const changed = next !== state;
    state = next;
    return changed;
  };
  const wait = (ticks: number) => {
    inputs.fill(0);
    for (let i = 0; i < ticks; i++) step();
  };
  /** One tick with a raw input. False if nothing came of it. */
  const put = (player: PlayerIndex, input: number) => {
    inputs.fill(0);
    inputs[player] = input;
    log.push({ tick, player, input });
    return step();
  };
  const flip = (player: PlayerIndex, cell: number) => put(player, game.encodeInput({ cell }));
  /** Cells of two cards that match, and of one that does not match them, all still on the table. */
  const cards = () => {
    const { deck, owner } = state;
    const a = owner.indexOf(0);
    const free = (c: number) => c !== a && owner[c] === 0;
    return { a, twin: deck.findIndex((f, c) => free(c) && f === deck[a]), other: deck.findIndex((f, c) => free(c) && f !== deck[a]) };
  };
  return { log, wait, put, flip, cards, state: () => state, tick: () => tick, view: (p: PlayerIndex) => game.render.view(state, p) };
}
