import type { AnyGameModule } from '../framework/gameModule';
import { pong } from './pong/pong';
import { seabattle } from './seabattle/seabattle';
import { tictactoe } from './tictactoe/tictactoe';

/**
 * Every playable game, sorted by id. The UI picks from here and hands the
 * module to the framework; the framework itself never imports games/.
 */
export const GAMES: readonly AnyGameModule[] = [tictactoe, pong, seabattle];

export function gameById(id: number): AnyGameModule | undefined {
  return GAMES.find((g) => g.id === id);
}
