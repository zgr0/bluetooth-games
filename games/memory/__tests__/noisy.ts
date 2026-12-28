import type { GameModule, PlayerIndex } from '../../../framework/gameModule';
import { xorshift32 } from '../../../framework/sim/xorshift32';
import { memoryBot } from '../bot';
import type { MemoryIntent, MemoryState, MemoryView } from '../memory';
import { memoryMatch } from './memoryMatch';

/**
 * A round between two bots who take their time. With `noise`, both also send what
 * the rules must ignore: out of turn, the same card twice, a card that is gone, no
 * such card, and above all anything while a miss is showing.
 */
export function botRound(game: GameModule<MemoryState, MemoryView, MemoryIntent>, seed: number, noise: boolean) {
  const m = memoryMatch(game, seed);
  const bots = [memoryBot(seed), memoryBot(seed + 5000)];
  let r = seed;
  let ignored = 0;
  while (!game.isTerminal(m.state())) {
    for (const p of [0, 1] as const) bots[p]!.watch(m.view(p));
    r = xorshift32(r);
    const { turn, phase } = m.state();
    if (noise && r % 3 === 0) {
      // A legal card by accident is fine too: then the bots go on from there.
      if (!m.put(((r >>> 9) & 1) as PlayerIndex, (r >>> 12) % 50)) ignored++;
    } else if (phase === 'showing' || r % 7 < 5) m.wait(1 + ((r >>> 5) % 20));
    else m.flip(turn, bots[turn]!.choose(m.view(turn)));
  }
  return { log: m.log, ticks: m.tick() + 5, state: m.state(), ignored };
}
